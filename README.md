# 拾光 · 3D 照片回忆墙

把本地照片目录变成一个可以在浏览器里漫游的 3D 回忆空间：照片以 **球体、螺旋、元素周期表、多层网格、曲面** 五种形态排列，支持自动巡播、点选聚焦、环境音与「网格层数 / 缩放」实时调节。

纯静态站点，无打包步骤：Three.js 通过 `importmap` 直接加载本地 `vendor/three.module.js`，照片清单是一个普通 JS 文件。

---

## 目录结构

```
photo-memory-wall/
├── index.html              入口页（importmap、DOM 骨架）
├── css/style.css           全部样式（暗色玻璃拟态、响应式、聚焦态）
├── js/
│   ├── main.js             启动、状态机、布局切换、巡播、键盘、UI 绑定
│   ├── layouts.js          五种布局的坐标计算 + 相机取景参数
│   ├── tileField.js        照片瓦片实例池（几何 + 自定义 shader + 补间）
│   ├── cameraRig.js        相机轨道 / 平移 / 聚焦、缩放与视口适配
│   ├── ui.js               左侧面板、年份筛选、相册列表、卡片与提示
│   └── audio.js            WebAudio 合成环境音（和声垫 + 风铃），无音频文件
├── data/photos.js          生成产物：window.PHOTO_LIBRARY = {...}
├── assets/
│   ├── thumbs/             生成产物：方形缩略图（3D 贴图 / 周期表单元）
│   └── preview/            生成产物：预览图（聚焦大图）
├── photos/                 默认照片目录（占位，放自己的照片即可，已被 git 忽略）
├── tools/
│   ├── build_library.py    资源构建脚本（扫描目录 → 缩略图 / 预览图 / 清单）
│   ├── config.example.json 相册配置模板（通用示例）
│   └── config.json         可选的本机配置（已被 git 忽略）
└── vendor/three.module.js  Three.js r160 本地副本
```

## 主要模块

| 模块 | 职责 |
| --- | --- |
| `js/main.js` | 读取 `window.PHOTO_LIBRARY`，初始化渲染器与 `TileField`；维护 `state`（当前布局、选中照片、巡播、网格层数）；布局切换、自动巡播（4.8s/张）、键盘快捷键；暴露 `window.__SG` 调试钩子 |
| `js/layouts.js` | 导出 `LAYOUTS` 与各布局构造函数：`buildSphere`（斐波那契球）、`buildHelix`（螺旋）、`buildPeriodic`（118 格周期表）、`buildGrid`（多层网格沿纵深叠加，层数 1–6）、`buildSurface`（正弦波面）。每个布局返回瓦片目标姿态、过渡参数与相机取景参数（`fitDist` 由屏幕宽高比反解机位） |
| `js/tileField.js` | 每张照片 = 一个 `PlaneGeometry` + `ShaderMaterial`（圆角 SDF、暗角、悬停提亮、相册色描边、透明度与压暗）；按秒计时的逐瓦片补间（ease: `cubic` / `expo`），无逐帧分配 |
| `js/cameraRig.js` | 相机轨道（yaw/pitch/dist）、桌面右移避让面板、滚轮 / 捏合缩放（`applyZoom`）、聚焦时的机位过渡 |
| `js/ui.js` | 顶栏、左侧面板、年份 chips、相册列表、信息卡片、Toast、加载进度 |
| `js/audio.js` | 纯合成环境音，可开关（不依赖媒体文件） |
| `tools/build_library.py` | 扫描照片、读 EXIF、生成缩略图与预览图、按目录 / 配置归并相册、写出 `data/photos.js` |

## 环境要求

- Python 3.8+ 与 Pillow（`python3 -m pip install pillow`）
- 任意静态文件服务器（示例用 `python3 -m http.server`；直接双击 `index.html` 会因 CORS 加载不到 `data/photos.js`）
- 现代浏览器（支持 WebGL2 的 Chrome / Edge / Safari / Firefox）

## 快速开始

```bash
# 1. 安装依赖
python3 -m pip install pillow

# 2. 放照片：项目内 photos/ 目录，或用参数 / 配置指向任意目录
mkdir -p photos

# 3. 生成缩略图、预览图与照片清单
python3 tools/build_library.py

# 4. 启动本地服务并打开
python3 -m http.server 8765 --bind 127.0.0.1
# 浏览器访问 http://127.0.0.1:8765/index.html
```

首次运行前可用 `--dry-run` 只看统计、不写任何文件：

```bash
python3 tools/build_library.py --dry-run
```

## 照片目录与相册

照片目录按以下优先级确定，代码里不含任何硬编码目录：

1. 命令行位置参数 `DIR [DIR ...]`
2. 配置文件中的 `sources`（相对路径按**项目根目录**解析，支持 `~`）
3. 默认占位目录 `<项目>/photos`

配置文件查找顺序：`--config` 指定 → `tools/config.json` → `~/.config/shiguang/config.json`（找到即用）。三个都不存在时进入**自动模式**：每个子目录各自成为一个相册，标题取目录名，根目录散图归入「未分组」，完全不需要额外配置。

配置模板见 `tools/config.example.json`：

```json
{
  "sources": ["photos"],
  "maxdepth": null,
  "ext": [],
  "albums": [
    { "id": "featured", "prefixes": [""], "title": "精选 · 散片", "short": "精选" },
    { "id": "travel", "prefixes": ["旅行", "trip"], "title": "旅行记录", "short": "旅行" }
  ],
  "primaryAlbum": "featured",
  "fallbackAlbum": "featured",
  "monthFallback": {}
}
```

| 字段 | 说明 |
| --- | --- |
| `sources` | 照片目录数组；字符串或数组均可，相对路径基于项目根目录 |
| `maxdepth` | 递归层数默认值，`null` / 省略表示不限 |
| `ext` | 追加的可识别扩展名，如 `[".dng", ".tif"]` |
| `albums[]` | 相册定义。`prefixes` 是**目录前缀**列表（可含 `/`），最长前缀优先，故 `a/b` 先于 `a` 命中；`prefixes: [""]` 表示根目录散图；`title` / `short` 为展示名与 2–4 字简称，`period` 可省（按实际拍摄日期自动生成） |
| `primaryAlbum` | 置顶展示的相册 id |
| `fallbackAlbum` | 未匹配任何前缀时归入的相册 id |
| `monthFallback` | `{相册 id: "YYYY-MM-DD"}`，无 EXIF 时的回退日期；缺省则用文件修改时间 |

## 构建脚本 `tools/build_library.py`

```
usage: build_library.py [-h] [-c PATH] [-d N] [-j N] [--thumb-size PX]
                        [--preview-max PX] [--thumb-quality Q]
                        [--preview-quality Q] [--ext LIST] [--dry-run]
                        [--version] [DIR ...]
```

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `DIR ...` | 配置 `sources` → `photos/` | 要扫描的照片目录，可传 1 到多个；跨目录按真实路径去重 |
| `-c, --config PATH` | 自动查找 | 指定配置文件 |
| `-d, --maxdepth N` | 不限 | `0` = 只看当前目录，`1` = 含一级子目录，依此类推 |
| `-j, --jobs N` | `8` | 并行处理线程数（1–64） |
| `--thumb-size PX` | `384` | 缩略图边长，方形裁切（16–2048） |
| `--preview-max PX` | `1600` | 预览图最长边（256–8192） |
| `--thumb-quality Q` | `78` | 缩略图 WebP 质量（1–100） |
| `--preview-quality Q` | `72` | 预览图 WebP 质量（1–100） |
| `--ext LIST` | — | 追加扩展名，逗号分隔，如 `".dng,.tif"`（不带点会自动补） |
| `--dry-run` | — | 只扫描并按相册打印统计，不写任何文件 |
| `--version` | — | 打印版本号 |

示例：

```bash
# 使用配置里的 sources（或默认 photos/）
python3 tools/build_library.py

# 指定单个目录
python3 tools/build_library.py /path/to/photos

# 多个目录、限制两层、4 线程
python3 tools/build_library.py ../photos ./phone --maxdepth 2 -j 4

# 先确认目录 / 层数 / 扩展名对不对，再真正构建
python3 tools/build_library.py /path/to/photos --dry-run

# 小尺寸、低质量，节省体积
python3 tools/build_library.py /path/to/photos --thumb-size 320 --preview-quality 65

# 指定配置文件
python3 tools/build_library.py --config tools/config.example.json
```

行为要点：

- 只读取源目录，绝不修改原始照片；重复运行会**先清空** `assets/thumbs` 与 `assets/preview` 再重建，避免旧编号残留。
- 照片编号按「相册 → 文件名 → 完整路径」稳定排序，多目录同名文件不会互相覆盖。
- 日期优先取 EXIF，缺失时回退到 `monthFallback` / 文件修改时间；若 EXIF 与相册时间相差超过 210 天（多为扫描件或改过的时间）也回退。
- 无法读取的文件会打印 `[跳过]` 并在清单中剔除；结束后做一次派生文件完整性校验，缺失项会重试生成。
- HEIC / HEIF 依赖 macOS 自带的 `sips` 转码，非 macOS 环境请先自行转成 JPEG。

## 交互

| 操作 | 效果 |
| --- | --- |
| 拖拽 / 单指滑动 | 旋转视角 |
| 滚轮 / 双指捏合 | 缩放（网格布局下同时作用于该形态的取景） |
| 点击照片 | 聚焦查看（大图、前后切换、进度条） |
| `1`–`5` | 切换 球体 / 螺旋 / 周期表 / 网格 / 曲面 |
| `空格` | 播放 / 暂停自动巡播 |
| `←` `→` | 聚焦时切换上一张 / 下一张 |
| `M` | 环境音开关 |
| `Esc` | 退出聚焦；再按一次收起面板 |

网格形态额外提供层数（1–6）与缩放的加减控制条，位于画布右下角。

## 数据与隐私

- `assets/thumbs`、`assets/preview`、`tools/config.json`、`photos/` 均在 `.gitignore` 中，不会进入版本库。
- 代码里没有任何硬编码的照片路径；默认占位目录是项目内相对路径 `photos/`。
- `data/photos.js` 的 `source` / `sources` 只记录**项目内的相对路径**，项目外目录统一写成占位符 `<本地相册>`（另有 `sourceCount` 记录目录数量），不会写入本机绝对路径或目录名。
- 日志中的路径会折叠成 `相对路径` / `~/…` / 目录名，便于截图分享。
- 个人相册配置建议放在项目外（`~/.config/shiguang/config.json`），仓库内只保留通用模板 `tools/config.example.json`。

## 常见问题

| 现象 | 处理 |
| --- | --- |
| 页面提示「未找到照片数据」 | 先运行 `python3 tools/build_library.py`，确认生成 `data/photos.js` |
| 报错「默认照片目录 photos/ 不存在」 | 把照片放进 `photos/`，或用 `DIR` 参数 / 配置 `sources` 指定目录 |
| 报错「未找到任何照片，已中止」 | 目录为空或 `--maxdepth` / `--ext` 过滤掉了全部文件；先用 `--dry-run` 排查 |
| 某张照片日期不对 | EXIF 缺失或异常，改用 `monthFallback` 指定相册日期，或忽略（会回退到文件修改时间） |
| 打开是黑屏 | 需要通过 HTTP 访问（`http.server`），且浏览器需支持 WebGL2 |
| 端口被占用 | 换端口：`python3 -m http.server 8777 --bind 127.0.0.1` |
