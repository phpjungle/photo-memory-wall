// 拾光 · 3D 照片回忆墙 —— 主程序
import * as THREE from 'three';
import { LAYOUTS, getLayoutMeta, buildLayout, fitDistance, setGridLayers, getGridLayers } from './layouts.js';
import { TileField } from './tileField.js';
import { CameraRig } from './cameraRig.js';
import { AmbientAudio } from './audio.js';
import { UI } from './ui.js';

const TOUR_DURATION = 4.8;          // 每张照片停留秒数
const lib = window.PHOTO_LIBRARY;
if (!lib || !lib.photos || !lib.photos.length) {
  document.getElementById('loaderCount').textContent = '未找到照片数据：请先运行 python3 tools/build_library.py';
  throw new Error('PHOTO_LIBRARY missing');
}
const albumById = new Map(lib.albums.map((a) => [a.id, a]));
const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const isMobile = () => window.innerWidth <= 960;

/* ------------------------------------------------------------------ */
/* 状态                                                                */
/* ------------------------------------------------------------------ */
const state = {
  layoutId: 'sphere',
  albumId: 'all',
  year: 'all',
  visible: lib.photos.slice(),
  layout: null,
  selected: null,
  playing: false,
  tourElapsed: 0,
  music: false,
  periodicW: 0,
  spinT: 0,
  gridLayers: getGridLayers(),
};

/* ------------------------------------------------------------------ */
/* 渲染器 / 场景 / 相机                                                 */
/* ------------------------------------------------------------------ */
const canvas = document.getElementById('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setClearColor(0x000000, 0);
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, window.innerWidth / window.innerHeight, 0.1, 900);
camera.position.set(0, 0, 60);

const dust = createDust();
scene.add(dust);

/* ------------------------------------------------------------------ */
/* 界面 / 相机 / 音频                                                   */
/* ------------------------------------------------------------------ */
let field = null;
let started = false;

const rig = new CameraRig(camera, canvas);
rig.reduced = prefersReduced;
const audio = new AmbientAudio();
const ui = new UI(lib, {
  onAlbum: setAlbum,
  onYear: setYear,
  onLayout: setLayout,
  onTogglePlay: togglePlay,
  onToggleMusic: toggleMusic,
  onClose: closeFocus,
  onStep: stepPhoto,
});

/* 多层网格控制条 */
const gridUI = {
  root: document.getElementById('gridTools'),
  layers: document.getElementById('gridLayerVal'),
  zoom: document.getElementById('gridZoomVal'),
  minus: document.getElementById('gridLayerMinus'),
  plus: document.getElementById('gridLayerPlus'),
  zMinus: document.getElementById('gridZoomMinus'),
  zPlus: document.getElementById('gridZoomPlus'),
};

let _uiLayers = -1, _uiZoom = -1, _uiIsGrid = false;
function syncGridUI() {
  if (!gridUI.root) return;
  const isGrid = state.layoutId === 'grid';
  const zoomPct = Math.round((rig.d ? 1 / rig.d.zoom : 1) * 100);
  if (state.gridLayers !== _uiLayers) {
    _uiLayers = state.gridLayers;
    gridUI.layers.textContent = String(state.gridLayers);
    gridUI.minus.disabled = state.gridLayers <= 1;
    gridUI.plus.disabled = state.gridLayers >= 6;
  }
  if (zoomPct !== _uiZoom) { _uiZoom = zoomPct; gridUI.zoom.textContent = zoomPct + '%'; }
  if (isGrid !== _uiIsGrid) { _uiIsGrid = isGrid; document.body.classList.toggle('layout-grid', isGrid); }
}

function changeGridLayers(delta) {
  const next = Math.max(1, Math.min(6, state.gridLayers + delta));
  if (next === state.gridLayers) return;
  state.gridLayers = next;
  setGridLayers(next);
  if (state.layoutId === 'grid' && field) {
    applyLayout({ reset: false, dur: prefersReduced ? 0.05 : 0.85, delaySpan: 0.3 });
  }
  syncGridUI();
  ui.toast(`网格层数 ${next} · ${state.visible.length} 张照片`);
}

function gridZoom(factor) {
  rig.applyZoom(factor);
  syncGridUI();
}

gridUI.minus && gridUI.minus.addEventListener('click', () => changeGridLayers(-1));
gridUI.plus && gridUI.plus.addEventListener('click', () => changeGridLayers(1));
gridUI.zMinus && gridUI.zMinus.addEventListener('click', () => gridZoom(1.22));
gridUI.zPlus && gridUI.zPlus.addEventListener('click', () => gridZoom(0.82));

let lastMobile = isMobile();
ui.setPanelHidden(lastMobile);
ui.setActiveLayout(getLayoutMeta(state.layoutId), false);
rig.overviewShiftX = lastMobile ? 0 : 110;

rig.onInteract = () => {
  if (field && rig.dragging && field.hoverTile) {
    field.setHover(null);
    rig.setHoverHold(false);
    ui.hideTip();
    canvas.classList.remove('is-pointer');
  }
};

/* ------------------------------------------------------------------ */
/* 贴图加载                                                             */
/* ------------------------------------------------------------------ */
const manager = new THREE.LoadingManager();
const texLoader = new THREE.TextureLoader(manager);
const textures = new Array(lib.photos.length).fill(null);
const loadStart = performance.now();
let bootScheduled = false;

manager.onProgress = (url, loaded, total) => ui.setLoading(loaded, total);
manager.onLoad = () => {
  if (bootScheduled) return;
  bootScheduled = true;
  const wait = Math.max(0, 900 - (performance.now() - loadStart));
  setTimeout(begin, wait);
};
ui.setLoading(0, lib.photos.length);
lib.photos.forEach((p, i) => {
  textures[i] = texLoader.load(p.thumb);
});

/* ------------------------------------------------------------------ */
/* 工具                                                                 */
/* ------------------------------------------------------------------ */
function computeFit(layout) {
  // 桌面端左侧有合集面板：平面类布局按「可用宽度」适配，再整体右移，避免照片被面板遮挡
  const reserve = isMobile() ? 0 : 220;
  const availAspect = Math.max(0.55, (window.innerWidth - reserve) / Math.max(1, window.innerHeight));
  const flat = layout.bounds.kind === 'planar' || layout.bounds.kind === 'helix' || layout.bounds.kind === 'gridstack';
  const aspect = flat ? availAspect : camera.aspect;
  return {
    dist: fitDistance(layout.bounds, aspect, camera.fov),
    center: layout.bounds.center.clone(),
    width: layout.bounds.width || 20,
    height: layout.bounds.height || 14,
  };
}

function computeVisible() {
  const match = () => lib.photos.filter(
    (p) => (state.albumId === 'all' || p.album === state.albumId) && (state.year === 'all' || p.date.startsWith(state.year))
  );
  let list = match();
  if (!list.length && state.year !== 'all') {
    state.year = 'all';
    ui.setActiveYear('all');
    list = match();
  }
  state.visible = list;
}

function applyLayout({ reset = false, dur = 1.45, delaySpan = 0.45, scatterIn = false } = {}) {
  const layout = buildLayout(state.layoutId, state.visible.length, camera.aspect);
  state.layout = layout;
  const tr = layout.transition || {};
  const useDur = prefersReduced ? 0.05 : (tr.dur || dur);
  if (layout.update) layout.update(layout.poses, layout.freezeOnMorph ? state.spinT : time, camera);
  field.applyTargets(layout, state.visible, { dur: useDur, delaySpan, scatterIn });
  rig.setLayout(layout, computeFit(layout), { reset });
}

/* ------------------------------------------------------------------ */
/* 启动                                                                 */
/* ------------------------------------------------------------------ */
function begin() {
  field = new TileField(scene, lib.photos, textures, albumById, renderer.capabilities.getMaxAnisotropy());
  field.floatOn = !prefersReduced;
  state.layout = buildLayout(state.layoutId, state.visible.length, camera.aspect);
  if (state.layout.update) state.layout.update(state.layout.poses, 0, camera);
  const fit = computeFit(state.layout);

  // 开场：照片散落在远处，随后汇聚成球
  field.scatter(new THREE.Vector3(0, 0, 0), 60);
  rig.setLayout(state.layout, fit, { reset: true });
  rig.distS = fit.dist * 2.05;
  rig.o.yaw = state.layout.cam.yaw + (prefersReduced ? 0 : 0.95);
  rig.o.pitch = 0.44;

  started = true;
  ui.hideLoader();
  ui.setActiveLayout(getLayoutMeta(state.layoutId), false);
  syncGridUI();

  setTimeout(() => {
    if (!field) return;
    field.applyTargets(state.layout, state.visible, {
      dur: prefersReduced ? 0.05 : 2.5,
      delaySpan: 0.62,
      scatterIn: true,
    });
  }, prefersReduced ? 0 : 60);
}

/* ------------------------------------------------------------------ */
/* 形态 / 筛选                                                          */
/* ------------------------------------------------------------------ */
function setLayout(id) {
  if (!field || id === state.layoutId) return;
  if (state.selected) closeFocus();
  state.layoutId = id;
  const meta = getLayoutMeta(id);
  if (id === 'periodic') field.ensureLabels();
  applyLayout({ reset: true, dur: prefersReduced ? 0.05 : 1.55, delaySpan: 0.46 });
  ui.setActiveLayout(meta);
  syncGridUI();
}

function setAlbum(id) {
  if (!field || id === state.albumId) return;
  state.albumId = id;
  ui.setActiveAlbum(id);
  refreshFilter();
  if (isMobile()) ui.setPanelHidden(true);
}

function setYear(y) {
  if (!field || y === state.year) return;
  state.year = y;
  ui.setActiveYear(y);
  refreshFilter();
}

function refreshFilter() {
  if (state.selected) closeFocus();
  computeVisible();
  ui.setActiveYear(state.year);
  applyLayout({ reset: true, dur: prefersReduced ? 0.05 : 1.45, delaySpan: 0.45 });
  const al = state.albumId === 'all' ? null : albumById.get(state.albumId);
  const yr = state.year === 'all' ? '' : state.year + ' 年 · ';
  ui.toast(`${yr}${al ? al.title : '全部回忆'} · ${state.visible.length} 张`);
}

/* ------------------------------------------------------------------ */
/* 聚焦 / 回忆播放                                                      */
/* ------------------------------------------------------------------ */
function focusPhoto(photo) {
  const tile = field.getTile(photo);
  if (!tile || tile.hidden || tile.alpha < 0.5) return;
  state.selected = photo;
  field.setHover(null);
  field.setSelected(tile);
  ui.hideTip();
  canvas.classList.remove('is-pointer');
  rig.setHoverHold(true);
  const mobile = isMobile();
  rig.focusOn(tile, { shiftX: mobile ? 0 : 0.135, shiftY: mobile ? -0.15 : 0, dist: mobile ? 7.6 : 4.5 });
  const idx = state.visible.indexOf(photo);
  ui.showFocus(photo, { index: idx, total: state.visible.length, playing: state.playing });
  if (!state.playing) ui.setProgress(0);
  if (state.playing && state.music) audio.bell();
}

function tourStep(dir) {
  const list = state.visible;
  if (!list.length) return;
  let idx = state.selected ? list.indexOf(state.selected) : -1;
  if (idx < 0) idx = dir > 0 ? -1 : 0;
  idx = (idx + dir + list.length) % list.length;
  state.tourElapsed = 0;
  focusPhoto(list[idx]);
  // 预取下一张
  const nxt = list[(idx + dir + list.length) % list.length];
  if (nxt && nxt !== list[idx]) { const im = new Image(); im.src = nxt.preview; }
}

function togglePlay() {
  if (!field) return;
  if (state.playing) {
    state.playing = false;
    ui.setPlaying(false);
    ui.setFocusLive(false);
    return;
  }
  state.playing = true;
  ui.setPlaying(true);
  if (state.selected) {
    if (state.tourElapsed >= TOUR_DURATION) state.tourElapsed = 0;
    ui.setFocusLive(true);
    if (state.music) audio.bell();
  } else {
    tourStep(1);
  }
}

function stepPhoto(dir) {
  if (!field || !state.selected) return;
  tourStep(dir);
}

function closeFocus() {
  if (!state.selected) { state.playing = false; ui.setPlaying(false); return; }
  state.playing = false;
  state.selected = null;
  state.tourElapsed = 0;
  field.setSelected(null);
  field.setHover(null);
  rig.setHoverHold(false);
  rig.exitFocus();
  ui.hideFocus();
  ui.setPlaying(false);
  ui.setProgress(0);
  canvas.classList.remove('is-pointer');
}

async function toggleMusic() {
  if (!state.music) {
    const ok = await audio.enable();
    if (ok) {
      state.music = true;
      ui.setMusic(true);
      ui.toast('环境配乐已开启 · 实时合成的氛围和声');
    } else {
      ui.toast('当前浏览器不支持 WebAudio');
    }
  } else {
    audio.disable();
    state.music = false;
    ui.setMusic(false);
    ui.toast('环境配乐已关闭');
  }
}

/* ------------------------------------------------------------------ */
/* 指针：悬停 / 点击                                                    */
/* ------------------------------------------------------------------ */
const raycaster = new THREE.Raycaster();
const mouseNDC = new THREE.Vector2();
const pointer = { x: 0, y: 0, inside: false, type: 'mouse' };

canvas.addEventListener('pointermove', (e) => {
  pointer.x = e.clientX; pointer.y = e.clientY;
  pointer.type = e.pointerType || 'mouse';
  pointer.inside = true;
  const nx = (e.clientX / window.innerWidth) * 2 - 1;
  const ny = -((e.clientY / window.innerHeight) * 2 - 1);
  rig.setPointerParallax(nx, ny);
});
canvas.addEventListener('pointerleave', () => { pointer.inside = false; });

rig.onClick = (cx, cy) => {
  if (!field || !started) return;
  mouseNDC.set((cx / window.innerWidth) * 2 - 1, -(cy / window.innerHeight) * 2 + 1);
  camera.updateMatrixWorld();
  raycaster.setFromCamera(mouseNDC, camera);
  const tile = field.raycast(raycaster);
  if (state.selected) {
    // 聚焦时：点其它照片直接切换；点空白处返回全景
    if (tile && tile.photo !== state.selected && tile.alpha > 0.6) {
      state.tourElapsed = 0;
      focusPhoto(tile.photo);
      if (!state.playing) ui.setProgress(0);
    } else if (!tile) {
      closeFocus();
    }
    return;
  }
  if (tile && tile.alpha > 0.6) focusPhoto(tile.photo);
};

canvas.addEventListener('dblclick', () => { if (state.selected) closeFocus(); });

/* ------------------------------------------------------------------ */
/* 键盘                                                                 */
/* ------------------------------------------------------------------ */
window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  if (k >= '1' && k <= '5') {
    setLayout(LAYOUTS[Number(k) - 1].id);
  } else if (k === ' ') {
    e.preventDefault();
    if (document.activeElement && document.activeElement.tagName === 'BUTTON') document.activeElement.blur();
    togglePlay();
  } else if (k === 'Escape') {
    if (state.selected) closeFocus();
    else ui.setPanelHidden(true);
  } else if (k === 'ArrowLeft') {
    if (state.selected) { e.preventDefault(); stepPhoto(-1); }
  } else if (k === 'ArrowRight') {
    if (state.selected) { e.preventDefault(); stepPhoto(1); }
  } else if (k === 'm' || k === 'M') {
    toggleMusic();
  }
});

/* ------------------------------------------------------------------ */
/* 窗口尺寸                                                             */
/* ------------------------------------------------------------------ */
window.addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  rig.setViewport(w, h);
  if (field && state.layout) rig.setLayout(state.layout, computeFit(state.layout), { reset: false });
  const mobile = w <= 960;
  rig.setFocusShift(mobile ? 0 : 0.135, mobile ? -0.15 : 0);
  rig.overviewShiftX = mobile ? 0 : 110;
  if (mobile !== lastMobile) {
    lastMobile = mobile;
    ui.setPanelHidden(mobile);
    // 横竖屏切换时，周期表需要按新比例重排
    if (field && state.layout && state.layoutId === 'periodic') applyLayout({ reset: false, dur: prefersReduced ? 0.05 : 1.1 });
  }
});

/* ------------------------------------------------------------------ */
/* 主循环                                                               */
/* ------------------------------------------------------------------ */
let lastT = 0, time = 0;
const pNDC = new THREE.Vector2();

function frame(now) {
  requestAnimationFrame(frame);
  if (!started || !field) return;
  const dt = Math.min(0.05, lastT ? (now - lastT) / 1000 : 0.016);
  lastT = now;
  time += dt;

  const layout = state.layout;
  // 悬停 / 聚焦时放慢自转，方便看清单张；过渡中冻结，避免目标位姿抖动
  const spinRate = state.selected ? 0.1 : (field.hoverTile ? 0.22 : 1);
  if (!(layout.freezeOnMorph && field.morphing)) state.spinT += dt * spinRate;
  if (layout.update) layout.update(layout.poses, layout.freezeOnMorph ? state.spinT : time, camera);

  // 周期表文字标签权重
  const pwT = layout.weightPeriodic || 0;
  state.periodicW += (pwT - state.periodicW) * (1 - Math.exp(-dt * 7.0));
  field.periodicW = state.periodicW;

  field.update(dt, time);

  // 悬停检测（形变完成后才开启）
  if (pointer.inside && !state.selected && !rig.dragging && pointer.type !== 'touch' && !field.morphing) {
    pNDC.set((pointer.x / window.innerWidth) * 2 - 1, -(pointer.y / window.innerHeight) * 2 + 1);
    camera.updateMatrixWorld();
    raycaster.setFromCamera(pNDC, camera);
    const tile = field.raycast(raycaster);
    if (tile !== field.hoverTile) {
      field.setHover(tile);
      rig.setHoverHold(!!tile);
      canvas.classList.toggle('is-pointer', !!tile);
      if (tile) ui.showTip(tile.photo, pointer.x, pointer.y);
      else ui.hideTip();
    } else if (tile) {
      ui.showTip(tile.photo, pointer.x, pointer.y);
    }
  }

  rig.update(dt, time);
  dust.rotation.y = time * 0.013;
  dust.rotation.x = Math.sin(time * 0.06) * 0.07;

  // 回忆播放计时
  if (state.playing && state.selected) {
    state.tourElapsed += dt;
    ui.setProgress(state.tourElapsed / TOUR_DURATION);
    if (state.tourElapsed >= TOUR_DURATION) tourStep(1);
  }

  if (state.layoutId === 'grid') syncGridUI();
  renderer.render(scene, camera);
}
requestAnimationFrame(frame);

// 调试钩子（仅用于开发自检，不影响运行）
window.__SG = { state, rig, camera, audio, renderer, scene, getField: () => field, focus: (p) => focusPhoto(p), layout: (id) => setLayout(id) };

/* ------------------------------------------------------------------ */
/* 星尘粒子                                                             */
/* ------------------------------------------------------------------ */
function createDust() {
  const N = 300;
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const r = 14 + Math.pow(Math.random(), 0.7) * 80;
    const u = Math.random() * 2 - 1;
    const th = Math.random() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    pos[i * 3] = r * s * Math.cos(th);
    pos[i * 3 + 1] = r * u * 0.72;
    pos[i * 3 + 2] = r * s * Math.sin(th);
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,240,215,1)');
  g.addColorStop(0.35, 'rgba(255,225,180,0.55)');
  g.addColorStop(1, 'rgba(255,220,170,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  const mat = new THREE.PointsMaterial({
    size: 0.72, map: tex, transparent: true, opacity: 0.4, depthWrite: false,
    blending: THREE.AdditiveBlending, color: 0xffffff, sizeAttenuation: true,
  });
  const pts = new THREE.Points(geo, mat);
  pts.renderOrder = 2;
  return pts;
}
