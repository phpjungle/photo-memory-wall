#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
拾光 · 3D 照片回忆墙 —— 资源构建脚本

扫描照片目录，为每张照片生成：
  - assets/thumbs/NNN.webp    方形裁切缩略图（默认 384px，用于 3D 贴图 / 周期表单元）
  - assets/preview/NNN.webp   预览图（默认最长边 1600，用于聚焦查看）
  - data/photos.js            照片清单 window.PHOTO_LIBRARY = {...}

只读取源目录，不会修改任何原始照片。

照片目录的三种指定方式（优先级从高到低）：
  1. 命令行位置参数 DIR [DIR ...]
  2. 配置文件 tools/config.json 的 "sources"（相对路径按项目根目录解析）
  3. 默认占位目录 <项目>/photos

相册（album）默认按子目录自动生成，不依赖任何固定目录名；若配置文件中
提供 "albums"，则按其对 "prefixes" 的前缀匹配归入自定义标题的相册。
配置模板见 tools/config.example.json。

用法:
  python3 tools/build_library.py                      # 使用 photos/ 或配置文件里的 sources
  python3 tools/build_library.py DIR [DIR ...]        # 一个或多个照片目录
  python3 tools/build_library.py DIR --maxdepth 2     # 限制递归层数
  python3 tools/build_library.py --config my.json     # 指定配置文件
  python3 tools/build_library.py -h                   # 查看全部选项
"""
import os
import re
import json
import time
import shutil
import hashlib
import tempfile
import argparse
import subprocess
import datetime
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageOps

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# 通用占位目录：默认读取 <项目>/photos，可用 DIR 参数或配置文件的 sources 覆盖
DEFAULT_SRC = os.path.join(ROOT, "photos")
CONFIG_FILE = os.path.join(ROOT, "tools", "config.json")
# 本机私有配置（不在项目目录内，避免个人目录名/相册名进入版本库）
CONFIG_USER = os.path.join(os.path.expanduser("~"), ".config", "shiguang", "config.json")
CONFIG_EXAMPLE = os.path.join(ROOT, "tools", "config.example.json")
THUMB_DIR = os.path.join(ROOT, "assets", "thumbs")
PREVIEW_DIR = os.path.join(ROOT, "assets", "preview")
DATA_FILE = os.path.join(ROOT, "data", "photos.js")

IMG_EXT = (".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp")
THUMB_SIZE = 384
PREVIEW_MAX = 1600
THUMB_Q = 78
PREVIEW_Q = 72

# ---------------------------------------------------------------------------
# 相册模型
#
# 代码里不内置任何具体目录名。相册来源有两种：
#   A. 配置文件（tools/config.json 的 "albums"）：按 "prefixes" 前缀匹配目录，
#      用于把目录归入自定义标题的相册。最长前缀优先，因此 "a/b" 会先于 "a" 命中。
#   B. 无配置时自动模式：每个子目录各自成为一个相册，标题取目录名，
#      根目录下的散图归入 "未分组"。完全不依赖 ALBUMS 之类的固定结构。
# ---------------------------------------------------------------------------
ALBUMS = []                # [(id, 前缀列表, 标题, 简称, 时间标签)]，配置模式由 configure_albums 填充
ALBUM_META = {}            # id -> {title, short, period}，自动模式按需生成
ALBUM_ORDER = []           # 配置模式下的原始声明顺序（用于相册排序）
ALBUM_PRIMARY = ""         # 需要置顶展示的相册 id（默认配置里第一个）
AUTO_ALBUMS = True         # True = 按目录自动生成相册
MONTH_FALLBACK = {}        # 相册 id -> 无 EXIF 时的回退日期，可选
FALLBACK_ALBUM = ""        # 配置模式下未匹配任何前缀时的兜底相册 id

EXCLUDE_DIR_NAMES = {".git", "__MACOSX", "@eaDir", "node_modules", "assets", "vendor"}

_DATE_SUFFIX_RE = re.compile(r"[. _-]?\d{6,8}$")


def _expand_source(raw, base=ROOT):
    """把配置里的相对路径按项目根目录解析；~ 仍按当前用户展开。"""
    p = os.path.expanduser(str(raw).strip())
    return p if os.path.isabs(p) else os.path.normpath(os.path.join(base, p))


def display_path(path):
    """控制台展示用路径：项目内用相对路径，家目录内用 ~/…，其余只保留末级名称。

    这样日志里不会出现完整的本机绝对路径（用户名、挂载点等），便于分享截图。
    """
    p = os.path.abspath(os.path.expanduser(str(path)))
    for base, prefix in ((ROOT, ""), (os.path.expanduser("~"), "~/")):
        try:
            rel = os.path.relpath(p, base)
        except ValueError:
            continue
        if not rel.startswith(".."):
            return (prefix + rel).replace(os.sep, "/")
    return os.path.basename(p) or p


EXTERNAL_LABEL = "<本地相册>"   # 项目外目录在清单中的统一占位（不写目录名，避免泄露本机结构）


def source_label(path):
    """写入 data/photos.js 的源标签：项目内用相对路径，项目外只写占位符。"""
    p = os.path.abspath(os.path.expanduser(str(path)))
    try:
        rel = os.path.relpath(p, ROOT)
    except ValueError:
        rel = ""
    if rel and not rel.startswith(".."):
        return rel.replace(os.sep, "/")
    return EXTERNAL_LABEL


def _slug(text):
    return re.sub(r"[^0-9a-zA-Z]+", "-", text).strip("-").lower()


def auto_album_id(norm_dir):
    """目录路径 -> 稳定的相册 id（纯 ASCII 目录用可读 slug，其余用短哈希）。"""
    if not norm_dir:
        return "root"
    slug = _slug(norm_dir)
    if slug:
        return slug[:48]
    return "dir-" + hashlib.sha1(norm_dir.encode("utf-8")).hexdigest()[:8]


def auto_album_meta(norm_dir):
    """自动模式：目录路径 -> 标题 / 简称。去掉常见日期后缀，必要时截断。"""
    if not norm_dir:
        return {"title": "未分组 · 散片", "short": "散片", "period": ""}
    leaf = norm_dir.split("/")[-1]
    leaf = _DATE_SUFFIX_RE.sub("", leaf) or leaf
    title = norm_dir.replace("/", " · ")
    title = _DATE_SUFFIX_RE.sub("", title) or title
    short = leaf[:4] if len(leaf) > 4 else leaf
    return {"title": title, "short": short, "period": ""}


def configure_albums(parser, cfg):
    """把配置文件中的相册定义装入模块状态；缺省则进入自动模式。"""
    global ALBUMS, ALBUM_META, ALBUM_ORDER, ALBUM_PRIMARY, AUTO_ALBUMS
    global MONTH_FALLBACK, FALLBACK_ALBUM

    raw = cfg.get("albums") or []
    if isinstance(raw, dict):
        parser.error("配置项 albums 必须是数组，而不是对象")
    if not isinstance(raw, list):
        parser.error("配置项 albums 必须是数组")

    ALBUMS, ALBUM_META, ALBUM_ORDER, MONTH_FALLBACK = [], {}, [], {}
    seen = []
    for i, a in enumerate(raw):
        if not isinstance(a, dict):
            parser.error(f"albums[{i}] 必须是对象")
        aid = str(a.get("id") or "").strip()
        if not aid:
            parser.error(f"albums[{i}] 缺少 id")
        if aid in seen:
            parser.error(f"albums 中 id 重复：{aid}")
        prefixes = a.get("prefixes", a.get("dirs", []))
        if isinstance(prefixes, str):
            prefixes = [prefixes]
        if not isinstance(prefixes, list):
            parser.error(f"albums[{i}].prefixes 必须是字符串或字符串数组")
        prefixes = [str(x).replace("\\", "/").strip("/") for x in prefixes]
        title = str(a.get("title") or aid)
        short = str(a.get("short") or title)[:4] or title[:4]
        period = str(a.get("period") or "")
        seen.append(aid)
        ALBUMS.append((aid, prefixes, title, short, period))
        ALBUM_META[aid] = {"title": title, "short": short, "period": period}

    AUTO_ALBUMS = not ALBUMS
    if AUTO_ALBUMS:
        ALBUM_ORDER, ALBUM_PRIMARY, FALLBACK_ALBUM = [], "", ""
        return

    ALBUM_ORDER = list(seen)
    # 最长前缀优先匹配，保证 "a/b" 先于 "a"
    ALBUMS.sort(key=lambda a: -max([len(p) for p in a[1]] or [0]))
    ALBUM_PRIMARY = str(cfg.get("primaryAlbum") or seen[0])
    if ALBUM_PRIMARY not in seen:
        ALBUM_PRIMARY = seen[0]
    FALLBACK_ALBUM = str(cfg.get("fallbackAlbum") or ALBUM_PRIMARY)
    if FALLBACK_ALBUM not in seen:
        FALLBACK_ALBUM = ALBUM_PRIMARY

    mf = cfg.get("monthFallback") or {}
    if not isinstance(mf, dict):
        parser.error("配置项 monthFallback 必须是 {相册 id: YYYY-MM-DD} 形式的对象")
    for k, v in mf.items():
        if str(k) in seen and str(v).strip():
            MONTH_FALLBACK[str(k)] = str(v).strip()


def hue_to_display(h):
    """返回适合暗色 UI 的高亮色 (hex)"""
    s, l = 0.62, 0.62
    c = (1 - abs(2 * l - 1)) * s
    x = c * (1 - abs((h / 60.0) % 2 - 1))
    m = l - c / 2
    if h < 60:
        r, g, b = c, x, 0
    elif h < 120:
        r, g, b = x, c, 0
    elif h < 180:
        r, g, b = 0, c, x
    elif h < 240:
        r, g, b = 0, x, c
    elif h < 300:
        r, g, b = x, 0, c
    else:
        r, g, b = c, 0, x
    return "#%02x%02x%02x" % (int((r + m) * 255), int((g + m) * 255), int((b + m) * 255))


def match_album(rel_dir):
    """rel_dir: 相对源目录的目录路径（根目录为 ''），返回 album id"""
    norm = rel_dir.replace("\\", "/").strip("/")

    # 自动模式：目录本身就是相册，不做任何固定映射
    if AUTO_ALBUMS:
        aid = auto_album_id(norm)
        if aid not in ALBUM_META:
            ALBUM_META[aid] = auto_album_meta(norm)
        return aid

    # 配置模式：按最长目录前缀匹配（处理 parent/child 这类子目录）
    best = None
    for a in ALBUMS:
        aid, prefixes = a[0], a[1]
        for p in prefixes:
            if p == "":
                continue
            # 目录名常带 ".250816" 之类的日期后缀，故使用前缀匹配，最长前缀优先
            if norm == p or norm.startswith(p + "/") or norm.startswith(p):
                if best is None or len(p) > len(best[1]):
                    best = (aid, p)
    if best:
        # 子目录若已单独定义则命中更长的前缀，否则仍归父级相册
        return best[0]
    return FALLBACK_ALBUM


def parse_exif_dt(im):
    try:
        ex = im.getexif()
        if not ex:
            return None
        v = ex.get(306)
        if not v:
            sub = ex.get_ifd(0x8769)
            v = sub.get(36867) or sub.get(36868)
        if not v:
            return None
        v = str(v).strip()
        for fmt in ("%Y:%m:%d %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y:%m:%d", "%Y-%m-%d"):
            try:
                return datetime.datetime.strptime(v[:19], fmt)
            except ValueError:
                continue
    except Exception:
        pass
    return None


def heic_to_pil(path):
    """用 macOS 自带 sips 将 HEIC 转为临时 JPEG 再读取"""
    tmp = tempfile.mkdtemp(prefix="sg_heic_")
    out = os.path.join(tmp, "x.jpg")
    try:
        subprocess.run(["sips", "-s", "format", "jpeg", "-Z", "1800", path, "--out", out],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60)
        im = Image.open(out)
        im.load()
        return im.copy(), tmp
    except Exception:
        shutil.rmtree(tmp, ignore_errors=True)
        return None, None


def load_image(path):
    """返回 (PIL RGB 图, 方向已校正, 清理函数)"""
    ext = os.path.splitext(path)[1].lower()
    cleanup = None
    if ext in (".heic", ".heif"):
        im, tmp = heic_to_pil(path)
        if im is None:
            return None, None
        cleanup = lambda: shutil.rmtree(tmp, ignore_errors=True)
        im = ImageOps.exif_transpose(im)
    else:
        im = Image.open(path)
        im.draft("RGB", (2200, 2200))  # JPEG 快速降采样解码
        im = ImageOps.exif_transpose(im)
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        bg = Image.new("RGB", im.size, (12, 13, 18))
        bg.paste(im, mask=im.split()[-1])
        im = bg
    elif im.mode != "RGB":
        im = im.convert("RGB")
    return im, cleanup


def process_one(item):
    idx, path, src_dir, rel_dir, album_id, album_title = item
    name = os.path.splitext(os.path.basename(path))[0]
    rec = {
        "ok": False, "idx": idx, "src": path, "name": name,
        "album": album_id, "dir": rel_dir,
    }
    try:
        im, cleanup = load_image(path)
        if im is None:
            return rec
        w, h = im.size
        try:
            exif_dt = parse_exif_dt(Image.open(path) if not path.lower().endswith((".heic", ".heif")) else im)
        except Exception:
            exif_dt = None

        stem = "%03d" % idx
        # --- thumb: 方形裁切，中心略偏上 ---
        th = ImageOps.fit(im, (THUMB_SIZE, THUMB_SIZE), method=Image.LANCZOS, centering=(0.5, 0.46))
        th.save(os.path.join(THUMB_DIR, stem + ".webp"), "WEBP", quality=THUMB_Q, method=4)
        # --- 平均色 ---
        avg = th.resize((1, 1), Image.BOX).getpixel((0, 0))
        # --- preview ---
        pv = im.copy()
        pv.thumbnail((PREVIEW_MAX, PREVIEW_MAX), Image.LANCZOS)
        pv.save(os.path.join(PREVIEW_DIR, stem + ".webp"), "WEBP", quality=PREVIEW_Q, method=4)

        mtime = datetime.datetime.fromtimestamp(os.path.getmtime(path))
        rec.update({
            "ok": True, "w": w, "h": h,
            "exif": exif_dt.strftime("%Y-%m-%d %H:%M") if exif_dt else None,
            "mtime": mtime.strftime("%Y-%m-%d"),
            "avg": "#%02x%02x%02x" % avg,
        })
        if cleanup:
            cleanup()
        return rec
    except Exception as e:
        rec["err"] = str(e)
        return rec


def build_parser():
    parser = argparse.ArgumentParser(
        prog="build_library.py",
        description=(
            "拾光 · 3D 照片回忆墙 —— 资源构建脚本。\n"
            "扫描一个或多个照片目录，为每张照片生成缩略图与预览图，并写出 data/photos.js。\n"
            "只读取源目录，不会修改任何原始照片。"
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "示例:\n"
            "  python3 tools/build_library.py                        # 用 photos/ 或配置里的 sources\n"
            "  python3 tools/build_library.py /path/to/photos\n"
            "  python3 tools/build_library.py ../photos ./phone --maxdepth 2\n"
            "  python3 tools/build_library.py /path/to/photos -j 4 --thumb-size 320\n"
            "  python3 tools/build_library.py --config tools/config.json --dry-run\n"
            "\n说明:\n"
            "  照片目录优先级：位置参数 DIR > 配置 sources > 默认占位目录 <项目>/photos。\n"
            "  不配置 albums 时按子目录自动生成相册；配置模板见 tools/config.example.json。\n"
            "  --maxdepth 控制递归层数：0 = 只扫描目录内的照片，1 = 含一级子目录，依此类推。\n"
            "  多个目录之间会按真实路径去重，重叠目录不会重复收录同一张照片。"
        ),
    )
    parser.add_argument(
        "dirs", nargs="*", metavar="DIR",
        help="要扫描的照片目录，可传 1 到多个；不传则依次使用配置 sources / 默认 photos/",
    )
    parser.add_argument(
        "-c", "--config", metavar="PATH", default=None,
        help=("配置文件路径；默认依次查找 tools/config.json、"
              "~/.config/shiguang/config.json（存在者生效）"),
    )
    parser.add_argument(
        "-d", "--maxdepth", type=int, metavar="N", default=None,
        help="最大递归深度（0 = 仅当前目录，1 = 含一级子目录，…）；默认不限",
    )
    parser.add_argument(
        "-j", "--jobs", type=int, metavar="N", default=8,
        help="并行处理的线程数（默认 8）",
    )
    parser.add_argument(
        "--thumb-size", type=int, metavar="PX", default=THUMB_SIZE,
        help=f"缩略图边长，方形裁切（默认 {THUMB_SIZE}）",
    )
    parser.add_argument(
        "--preview-max", type=int, metavar="PX", default=PREVIEW_MAX,
        help=f"预览图最长边（默认 {PREVIEW_MAX}）",
    )
    parser.add_argument(
        "--thumb-quality", type=int, metavar="Q", default=THUMB_Q,
        help=f"缩略图 WebP 质量 1-100（默认 {THUMB_Q}）",
    )
    parser.add_argument(
        "--preview-quality", type=int, metavar="Q", default=PREVIEW_Q,
        help=f"预览图 WebP 质量 1-100（默认 {PREVIEW_Q}）",
    )
    parser.add_argument(
        "--ext", metavar="LIST", default=None,
        help='追加可识别的照片扩展名，逗号分隔，例如 ".dng,.tif"',
    )
    parser.add_argument(
        "--dry-run", action="store_true",
        help="只扫描并输出统计，不生成任何文件（用于确认目录 / 层数 / 扩展名）",
    )
    parser.add_argument(
        "--version", action="version", version="拾光 build_library 1.1",
    )
    return parser


def _fail(parser, msg):
    parser.error(msg)  # 打印用法 + 错误信息，并以退出码 2 结束


def resolve_dirs(parser, raw_dirs):
    """校验并规范化目录参数，返回绝对路径列表（保序去重）。"""
    dirs, seen = [], set()
    for raw in raw_dirs:
        path = os.path.abspath(os.path.expanduser(raw))
        if not os.path.exists(path):
            _fail(parser, f"目录不存在：{display_path(path)}")
        if not os.path.isdir(path):
            _fail(parser, f"不是目录：{display_path(path)}")
        if not os.access(path, os.R_OK):
            _fail(parser, f"目录不可读，请检查权限：{display_path(path)}")
        key = os.path.realpath(path)
        if key in seen:
            print(f"  [提示] 目录重复，已忽略：{display_path(path)}")
            continue
        seen.add(key)
        dirs.append(path)
    return dirs


def validate_args(parser, args):
    """范围校验；错误直接通过 argparse 报出并退出。"""
    if args.maxdepth is not None and args.maxdepth < 0:
        _fail(parser, f"--maxdepth 不能为负数（收到 {args.maxdepth}）")
    if not (1 <= args.jobs <= 64):
        _fail(parser, f"--jobs 需在 1-64 之间（收到 {args.jobs}）")
    if not (16 <= args.thumb_size <= 2048):
        _fail(parser, f"--thumb-size 需在 16-2048 之间（收到 {args.thumb_size}）")
    if not (256 <= args.preview_max <= 8192):
        _fail(parser, f"--preview-max 需在 256-8192 之间（收到 {args.preview_max}）")
    for name, val in (("--thumb-quality", args.thumb_quality), ("--preview-quality", args.preview_quality)):
        if not (1 <= val <= 100):
            _fail(parser, f"{name} 需在 1-100 之间（收到 {val}）")

    exts = list(IMG_EXT)
    if args.ext:
        for piece in args.ext.split(","):
            piece = piece.strip().lower()
            if not piece:
                continue
            if not piece.startswith("."):
                piece = "." + piece
            if len(piece) < 2 or "/" in piece or "\\" in piece:
                _fail(parser, f"--ext 中的扩展名不合法：{piece!r}")
            if piece not in exts:
                exts.append(piece)
    return tuple(exts)


def scan_sources(dirs, maxdepth, exts):
    """按 maxdepth 扫描所有目录，跨目录按 realpath 去重。"""
    files, seen = [], set()
    per_dir = []
    for src in dirs:
        before = len(files)
        for d, subdirs, fs in os.walk(src):
            rel_dir = os.path.relpath(d, src)
            rel_dir = "" if rel_dir == "." else rel_dir
            depth = 0 if rel_dir == "" else rel_dir.count(os.sep) + 1
            subdirs[:] = sorted([x for x in subdirs if x not in EXCLUDE_DIR_NAMES and not x.startswith(".")])
            if maxdepth is not None and depth >= maxdepth:
                subdirs[:] = []
            for f in sorted(fs):
                if f.startswith(".") or f.lower() == ".ds_store":
                    continue
                if not f.lower().endswith(exts):
                    continue
                path = os.path.join(d, f)
                real = os.path.realpath(path)
                if real in seen:          # 多目录重叠 / 硬链接时避免重复收录
                    continue
                seen.add(real)
                files.append((path, rel_dir))
        per_dir.append((src, len(files) - before))
    return files, per_dir


def load_config(parser, path):
    """读取并校验 JSON 配置；path 为 None 时返回空配置。"""
    if not path:
        return {}
    if not os.path.isfile(path):
        _fail(parser, f"配置文件不存在：{display_path(path)}")
    try:
        with open(path, "r", encoding="utf-8") as f:
            cfg = json.load(f)
    except json.JSONDecodeError as e:
        _fail(parser, f"配置文件不是合法 JSON：{display_path(path)}（第 {e.lineno} 行 {e.msg}）")
    except OSError as e:
        _fail(parser, f"无法读取配置文件 {display_path(path)}：{e.strerror}")
    if not isinstance(cfg, dict):
        _fail(parser, "配置文件顶层必须是 JSON 对象 {}")
    return cfg


def _parse_date(text):
    if not text:
        return None
    try:
        return datetime.datetime.strptime(str(text)[:10], "%Y-%m-%d")
    except ValueError:
        return None


def period_label(first, last):
    """两张日期 -> 展示用时间标签，例如 2024.03—2024.07。"""
    a, b = first[:7].replace("-", "."), last[:7].replace("-", ".")
    return a if a == b else f"{a}—{b}"


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)

    global THUMB_SIZE, PREVIEW_MAX, THUMB_Q, PREVIEW_Q
    THUMB_SIZE = args.thumb_size
    PREVIEW_MAX = args.preview_max
    THUMB_Q = args.thumb_quality
    PREVIEW_Q = args.preview_quality

    # ---- 配置：--config 优先，其次 tools/config.json，再次 ~/.config/shiguang/config.json ----
    cfg_path = args.config
    if not cfg_path:
        for cand in (CONFIG_FILE, CONFIG_USER):
            if os.path.isfile(cand):
                cfg_path = cand
                break
    cfg = load_config(parser, cfg_path)
    configure_albums(parser, cfg)
    if cfg_path:
        print(f"配置: {display_path(cfg_path)}")

    cfg_sources = cfg.get("sources") or cfg.get("dirs") or []
    if isinstance(cfg_sources, str):
        cfg_sources = [cfg_sources]
    if not isinstance(cfg_sources, list):
        _fail(parser, "配置项 sources 必须是字符串或字符串数组")
    if args.maxdepth is None and isinstance(cfg.get("maxdepth"), int):
        args.maxdepth = cfg["maxdepth"]
    if not args.ext and cfg.get("ext"):
        cfg_ext = cfg["ext"]
        args.ext = ",".join(str(x) for x in cfg_ext) if isinstance(cfg_ext, list) else str(cfg_ext)

    exts = validate_args(parser, args)

    # ---- 目录优先级：位置参数 > 配置 sources > 默认占位目录 <项目>/photos ----
    using_default = False
    if args.dirs:
        raw_dirs = args.dirs
    elif cfg_sources:
        raw_dirs = [_expand_source(s) for s in cfg_sources]
    else:
        raw_dirs = [DEFAULT_SRC]
        using_default = True
    if using_default and not os.path.isdir(DEFAULT_SRC):
        _fail(parser, (
            f"默认照片目录 {display_path(DEFAULT_SRC)}/ 不存在。请任选一种方式指定照片：\n"
            f"    · 把照片放进 {display_path(DEFAULT_SRC)}/ 目录\n"
            "    · 传入目录：python3 tools/build_library.py /path/to/photos\n"
            f"    · 复制 {display_path(CONFIG_EXAMPLE)} 为 {display_path(CONFIG_FILE)} 并填写 sources"
        ))

    dirs = resolve_dirs(parser, raw_dirs)
    labels = [display_path(d) for d in dirs]        # 控制台展示
    # 写入清单的源标签：项目内的相对路径 + 项目外的统一占位符（去重）
    src_labels = list(dict.fromkeys(source_label(d) for d in dirs))

    # ---- 扫描（先扫描，便于 --dry-run 不改动任何文件） ----
    files, per_dir = scan_sources(dirs, args.maxdepth, exts)
    print(f"发现 {len(files)} 张照片，源目录: {'、'.join(labels)}")
    if len(dirs) > 1:
        for src, count in per_dir:
            print(f"  · {display_path(src)}  {count} 张")
    if AUTO_ALBUMS:
        print("  相册模式: 按子目录自动生成（未在配置中定义 albums）")

    if not files:
        if args.dry_run:
            print("  [dry-run] 未找到任何照片，未写入任何文件。")
            return
        _fail(parser, "未找到任何照片，已中止（未修改任何文件）。请检查目录、--maxdepth 或 --ext 设置")

    if args.dry_run:
        tally = {}
        for p, rd in files:
            aid = match_album(rd)
            tally[aid] = tally.get(aid, 0) + 1
        if AUTO_ALBUMS:
            order = sorted(tally, key=lambda k: (-tally[k], k))
        else:
            known = []
            for k in ALBUM_ORDER + [a[0] for a in ALBUMS]:
                if k not in known:
                    known.append(k)
            order = [k for k in known if tally.get(k)]
            order += [k for k in tally if k not in known]
        print("  [dry-run] 未写入任何文件。按相册预估：")
        for aid in order:
            meta = ALBUM_META.get(aid) or {"title": aid}
            print(f"    {meta['title']:<18s} {tally[aid]:>4d} 张")
        print(f"  [dry-run] 合计 {len(files)} 张，将输出到 {display_path(DATA_FILE)}")
        return

    # 默认构建前清空派生目录，避免旧编号文件残留
    for d in (THUMB_DIR, PREVIEW_DIR):
        os.makedirs(d, exist_ok=True)
        for f in os.listdir(d):
            os.remove(os.path.join(d, f))

    # ---- 排序 & 处理 ----
    def sort_key(t):
        p, rd = t
        aid = match_album(rd)
        if AUTO_ALBUMS:
            order = 0
        else:
            ids = [a[0] for a in ALBUMS]
            order = ids.index(aid) if aid in ids else len(ids)
        # 多目录同名文件时用完整路径兜底，保证编号稳定
        return (order, os.path.basename(p).lower(), p)

    files.sort(key=sort_key)

    items = []
    for i, (p, rd) in enumerate(files, start=1):
        aid = match_album(rd)
        items.append((i, p, dirs[0], rd, aid, (ALBUM_META.get(aid) or {}).get("title", "")))

    t0 = time.time()
    results = []
    done = 0
    with ThreadPoolExecutor(max_workers=args.jobs) as ex:
        for rec in ex.map(process_one, items):
            results.append(rec)
            done += 1
            if done % 40 == 0 or done == len(items):
                print(f"  处理 {done}/{len(items)}  ({time.time()-t0:.1f}s)")

    ok = [r for r in results if r.get("ok")]
    bad = [r for r in results if not r.get("ok")]
    for b in bad:
        print("  [跳过]", display_path(b.get("src", "")), b.get("err", "无法读取"))

    # ---- 组装清单 ----
    album_records = {}
    for aid, meta in ALBUM_META.items():
        album_records[aid] = {"id": aid, "title": meta["title"], "short": meta["short"],
                              "period": meta["period"], "files": []}

    photos = []
    for r in ok:
        aid = r["album"]
        al = album_records.setdefault(aid, {"id": aid, "title": aid, "short": aid[:4],
                                            "period": "", "files": []})
        # 无 EXIF 时的回退：配置里的相册时间 -> 文件修改时间
        cfg_fb = _parse_date(MONTH_FALLBACK.get(aid))
        base = cfg_fb or _parse_date(r.get("mtime")) or datetime.datetime(1970, 1, 1)
        dt = _parse_date(r.get("exif"))
        if dt is None:
            dt = base
        elif cfg_fb and abs((dt - cfg_fb).days) > 210:
            # EXIF 与相册时间相差过大（多为扫描件或被改过的时间），回退到相册时间
            dt = cfg_fb
        rec = {
            "id": "%03d" % r["idx"],
            "album": aid,
            "name": r["name"],
            "date": dt.strftime("%Y-%m-%d"),
            "ym": dt.strftime("%Y.%m"),
            "ts": int(dt.timestamp()),
            "w": r["w"], "h": r["h"],
            "avg": r["avg"],
            "thumb": "assets/thumbs/%03d.webp" % r["idx"],
            "preview": "assets/preview/%03d.webp" % r["idx"],
        }
        photos.append(rec)
        al["files"].append(rec["id"])

    for aid, al in album_records.items():
        ds = sorted([p["date"] for p in photos if p["album"] == aid])
        al["count"] = len(ds)
        if ds:
            al["first"], al["last"] = ds[0], ds[-1]
            if not al["period"]:
                al["period"] = period_label(ds[0], ds[-1])

    rest = [al for al in album_records.values() if al["count"] > 0]
    rest.sort(key=lambda al: al.get("first") or "9999")
    ordered = []
    primary = album_records.get(ALBUM_PRIMARY)
    if not AUTO_ALBUMS and primary and primary["count"] > 0:
        ordered.append(primary)   # 主相册置顶
    ordered.extend([al for al in rest if al["id"] not in {x["id"] for x in ordered}])

    for i, al in enumerate(ordered):
        al["hue"] = int((i * 137.508 + 28) % 360)
        al["color"] = hue_to_display(al["hue"])
        al["order"] = i

    album_order = {al["id"]: al["order"] for al in ordered}
    photos.sort(key=lambda p: (p["date"], album_order.get(p["album"], 99), p["name"]))
    for i, p in enumerate(photos, start=1):
        p["no"] = i

    years = sorted(set(p["date"][:4] for p in photos))

    lib = {
        "name": "拾光 · 3D 照片回忆墙",
        # 只写目录名（项目内为相对路径），不写入本机绝对路径，避免清单泄露个人目录结构
        "source": src_labels[0] if len(src_labels) == 1 else " · ".join(src_labels),
        "sources": src_labels,
        "sourceCount": len(dirs),        "generatedAt": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "total": len(photos),
        "years": years,
        "albums": [{"id": al["id"], "title": al["title"], "short": al["short"], "period": al["period"],
                    "count": al["count"], "first": al.get("first"), "last": al.get("last"),
                    "color": al["color"], "hue": al["hue"], "order": al["order"]} for al in ordered],
        "photos": photos,
    }
    os.makedirs(os.path.dirname(DATA_FILE), exist_ok=True)
    with open(DATA_FILE, "w", encoding="utf-8") as f:
        f.write("/* 由 tools/build_library.py 自动生成，请勿手工编辑 */\n")
        f.write("window.PHOTO_LIBRARY = ")
        json.dump(lib, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    def derived_ok(p):
        return (os.path.exists(os.path.join(ROOT, p["thumb"]))
                and os.path.exists(os.path.join(ROOT, p["preview"])))

    missing = [p["id"] for p in photos if not derived_ok(p)]
    if missing:
        print("  [警告] 缺少派生文件，尝试重新生成:", missing)
        for r in ok:
            if "%03d" % r["idx"] in missing:
                again = process_one((r["idx"], r["src"], dirs[0], r["dir"], r["album"], ""))
                if not again.get("ok"):
                    print("  [失败] 无法重新生成:", display_path(r["src"]), again.get("err"))
        missing = [p["id"] for p in photos if not derived_ok(p)]
    print("  完整性校验:", "全部 %d 张派生文件齐全" % len(photos) if not missing else "仍缺失 %s" % missing)

    total_thumb = sum(os.path.getsize(os.path.join(THUMB_DIR, f)) for f in os.listdir(THUMB_DIR))
    total_prev = sum(os.path.getsize(os.path.join(PREVIEW_DIR, f)) for f in os.listdir(PREVIEW_DIR))
    print(f"完成：{len(photos)} 张照片，{len(ordered)} 个相册，年份 {years}")
    print(f"  thumbs  {total_thumb/1024/1024:.1f} MB / previews {total_prev/1024/1024:.1f} MB")
    for al in ordered:
        print(f"  {al['order']:2d} {al['title']:<18s} {al['short']}  x{al['count']:<3d} "
              f"{al.get('first')} ~ {al.get('last')}  {al['color']}")
    print("数据已写入", display_path(DATA_FILE))


if __name__ == "__main__":
    main()
