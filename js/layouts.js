// 布局算法：为 n 张照片计算 3D 位姿（位置 / 朝向 / 缩放）与相机参数
import * as THREE from 'three';

export const TILE = 1.5;                 // 照片方块边长（世界单位）
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const UP = new THREE.Vector3(0, 1, 0);
const QUAT_ID = new THREE.Quaternion();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const QUAT_UP = new THREE.Quaternion().setFromUnitVectors(Z_AXIS, UP); // 方块平躺（朝上）

function makePose(pos, quat, scale = 1) {
  return { pos, quat, scale };
}

function quatFacing(normal) {
  return new THREE.Quaternion().setFromUnitVectors(Z_AXIS, normal.clone().normalize());
}

/* ------------------------------------------------------------------ */
/* 1. 立体球 —— 斐波那契球面                                            */
/* ------------------------------------------------------------------ */
function buildSphere(n) {
  const R = Math.max(3.0, 0.588 * Math.sqrt(n) + 0.35);
  const poses = [];
  const ga = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - ((i + 0.5) / n) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const th = i * ga + 0.6;
    const normal = new THREE.Vector3(Math.cos(th) * r, y, Math.sin(th) * r).normalize();
    poses.push(makePose(normal.clone().multiplyScalar(R), quatFacing(normal), 1));
  }
  return {
    poses,
    bounds: { kind: 'sphere', center: new THREE.Vector3(), radius: R, width: R * 2, height: R * 2 },
    hide: { center: new THREE.Vector3(), radius: R * 2.6 },
    cam: { mode: 'orbit', yaw: 0.55, pitch: 0.1, autoSpeed: 0.075, autoFreq: 0.2, autoAmp: 0, minZoom: 0.55, maxZoom: 2.6 },
    floatAmp: 0.9,
    weightPeriodic: 0,
    update: null,
  };
}

/* ------------------------------------------------------------------ */
/* 2. 螺旋 —— 沿轴盘绕下降的卡片线圈（对齐原站 helix 结构）                */
/* ------------------------------------------------------------------ */
const HELIX_GAP = 1.18;     // 相邻卡片弦长 / TILE（原站约 1.31，方块略收紧）
const HELIX_DROP = 1.62;    // 每圈下降 / TILE（原站 287/160 ≈ 1.8）
const HELIX_SPIN = 0.05;    // 自转角速度 rad/s ≈ 每 2 分钟一圈

function buildHelix(n, aspect = 1.6) {
  const count = Math.max(1, n);
  // 用「宽 / 高」比例反推每圈张数：屏幕越宽每圈排得越多，线圈越舒展
  const target = clamp(aspect * 0.95, 0.4, 2.6);
  let perTurn = 40;
  let best = Infinity;
  for (let p = 16; p <= 120; p++) {
    const step = (Math.PI * 2) / p;
    const rad = (HELIX_GAP * TILE) / (2 * Math.sin(step / 2));
    const hgt = (count / p) * HELIX_DROP * TILE;
    const score = Math.abs(Math.log((2 * rad) / hgt) - Math.log(target));
    if (score < best) { best = score; perTurn = p; }
  }
  const dphi = (Math.PI * 2) / perTurn;
  const R = (HELIX_GAP * TILE) / (2 * Math.sin(dphi / 2));   // 螺旋半径
  const dy = (HELIX_DROP * TILE) / perTurn;                  // 每张下降高度
  const y0 = ((count - 1) * dy) / 2;                         // 竖向居中

  const angles = new Float32Array(count);
  const baseSin = new Float32Array(count);
  const baseCos = new Float32Array(count);
  const poses = [];
  for (let i = 0; i < count; i++) {
    const phi = i * dphi + Math.PI;      // 与原站一致：从背侧起绕
    angles[i] = phi;
    baseSin[i] = Math.sin(phi);
    baseCos[i] = Math.cos(phi);
    poses.push(makePose(new THREE.Vector3(0, y0 - i * dy, 0), QUAT_ID.clone(), 1));
  }

  const update = (targetPoses, t, camera) => {
    const spin = t * HELIX_SPIN;
    const cs = Math.cos(spin), sn = Math.sin(spin);
    const cam = camera && camera.position;
    const m = Math.min(count, targetPoses.length);
    for (let i = 0; i < m; i++) {
      const s0 = baseSin[i], c0 = baseCos[i];
      const sx = s0 * cs + c0 * sn;      // sin(phi + spin)
      const cz = c0 * cs - s0 * sn;      // cos(phi + spin)
      const x = R * sx;
      const y = y0 - i * dy;
      const z = R * cz;
      const p = targetPoses[i];
      p.pos.set(x, y, z);
      p.quat.setFromAxisAngle(UP, angles[i] + spin);   // 卡面法线朝外
      if (cam) {
        // 朝向相机的卡片最亮、略大；背向的压暗缩小 —— 一圈圈层次
        const vx = cam.x - x, vy = cam.y - y, vz = cam.z - z;
        const inv = 1 / Math.max(0.001, Math.sqrt(vx * vx + vy * vy + vz * vz));
        const facing = (sx * vx + cz * vz) * inv;
        p.dim = facing < 0 ? Math.min(0.75, -facing * 0.9) : 0;
        p.scale = 0.965 + (facing + 1) * 0.035;
      }
    }
  };

  const W = 2 * R + TILE;
  const H = (count - 1) * dy + TILE;
  const bounds = {
    kind: 'helix',
    center: new THREE.Vector3(0, 0, 0),
    width: W, height: H, diameter: 2 * R, radius: Math.hypot(W, H) / 2,
    // 近侧卡片会被透视放大，按最坏相位求机位，任何角度都不切边
    fitDist: (asp, fovDeg = 38) => {
      const vTan = Math.tan((fovDeg * Math.PI) / 360);
      const hTan = Math.max(0.05, vTan * asp);
      const half = TILE * 0.5;
      let d = R + (H * 0.5 + half) / (0.9 * vTan);
      for (let k = 0; k < 72; k++) {
        const th = (k / 72) * Math.PI * 2;
        d = Math.max(d, R * Math.cos(th) + (Math.abs(R * Math.sin(th)) + half) / (0.9 * hTan));
      }
      return d;
    },
  };

  return {
    poses,
    bounds,
    hide: { center: new THREE.Vector3(0, 0, 0), radius: Math.max(W, H) * 0.9 },
    cam: { mode: 'orbit', yaw: 0.0, pitch: 0.055, autoSpeed: 0, autoFreq: 0.14, autoAmp: 0.045, minZoom: 0.45, maxZoom: 2.8 },
    floatAmp: 0,
    weightPeriodic: 0,
    freezeOnMorph: true,               // 过渡期间停转，目标位姿稳定不抖
    transition: { dur: 1.9, ease: 'expo', jitter: 0.7, stagger: false, arcs: false },
    update,
  };
}

/* ------------------------------------------------------------------ */
/* 3. 周期表 —— 每张照片是一枚「回忆元素」                                 */
/* ------------------------------------------------------------------ */
const P_STEP = 1.64;
const P_COLS = 18;
const P_ROW_CENTER = 5.175;

const PERIODIC_SLOTS = (() => {
  const slots = [];
  const add = (c, r) => slots.push({ c, r });
  // 第 1 周期
  add(1, 1); add(18, 1);
  // 第 2、3 周期
  for (const r of [2, 3]) {
    add(1, r); add(2, r);
    for (let c = 13; c <= 18; c++) add(c, r);
  }
  // 第 4、5 周期
  for (const r of [4, 5]) for (let c = 1; c <= 18; c++) add(c, r);
  // 第 6 周期：Cs Ba + 镧系(下置 3..17 列) + Hf..Rn(4..18 列)
  add(1, 6); add(2, 6);
  for (let c = 3; c <= 17; c++) add(c, 8.4);
  for (let c = 4; c <= 18; c++) add(c, 6);
  // 第 7 周期：Fr Ra + 锕系(下置) + Rf..Og
  add(1, 7); add(2, 7);
  for (let c = 3; c <= 17; c++) add(c, 9.4);
  for (let c = 4; c <= 18; c++) add(c, 7);
  return slots; // 118 个格位
})();

function buildPeriodic(n, aspect = 1.6) {
  const perTable = 114;                              // 3 张表刚好容下全部照片
  const tables = Math.max(1, Math.ceil(n / perTable));
  const per = Math.ceil(n / tables);
  const TW = 17 * P_STEP + TILE;
  const TH = (9.4 - 1) * P_STEP + TILE;
  const dx = TW / 2 + 1.35;
  const dyv = TH / 2 + 0.55;
  const colsPerRow = aspect < 0.95 ? 1 : 2;         // 竖屏时纵向堆叠，避免周期表缩得太小
  const rowsOfTables = Math.ceil(tables / colsPerRow);

  const tableOffset = (t) => {
    if (tables === 1) return [0, 0];
    const r = Math.floor(t / colsPerRow);
    const c = t % colsPerRow;
    const rem = tables % colsPerRow;
    const countInRow = r === rowsOfTables - 1 && rem !== 0 ? rem : colsPerRow;
    const x = (c - (countInRow - 1) / 2) * (2 * dx);
    const y = ((rowsOfTables - 1) / 2 - r) * (TH + 1.5);
    return [x, y];
  };

  const poses = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const t = Math.floor(i / per);
    const k = i % per;
    const slot = PERIODIC_SLOTS[k % PERIODIC_SLOTS.length];
    const [ox, oy] = tableOffset(t);
    const x = (slot.c - 1 - (P_COLS - 1) / 2) * P_STEP + ox;
    const y = (P_ROW_CENTER - slot.r) * P_STEP + oy;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    poses.push(makePose(new THREE.Vector3(x, y, 0), QUAT_ID.clone(), 1));
  }
  if (!n) { minX = maxX = minY = maxY = 0; }
  const w = (maxX - minX) + TILE + 2.4;
  const h = (maxY - minY) + TILE + 2.4;
  const center = new THREE.Vector3((minX + maxX) / 2, (minY + maxY) / 2, 0);
  return {
    poses,
    bounds: { kind: 'planar', center, width: w, height: h, radius: Math.hypot(w, h) / 2 },
    hide: { center: center.clone(), radius: Math.max(w, h) * 0.95 },
    cam: { mode: 'pan', yaw: 0.0, pitch: 0.035, autoSpeed: 0, autoFreq: 0.22, autoAmp: 0.05, minZoom: 0.45, maxZoom: 3.0 },
    floatAmp: 0,
    weightPeriodic: 1,
    update: null,
  };
}

/* 4. 多层网格 —— 平行网格平面沿纵深叠加，斜视角透视递进                  */
/* ------------------------------------------------------------------ */
let GRID_LAYERS = 4;              // 当前层数（UI 可切换 1–6）

export function setGridLayers(v) {
  GRID_LAYERS = clamp(Math.round(v), 1, 6);
  return GRID_LAYERS;
}
export function getGridLayers() { return GRID_LAYERS; }

const GRID_GAP = 5.6;             // 相邻层的 z 间距
const GRID_STEP_X = 1.56;         // 列间距
const GRID_STEP_Y = 1.62;         // 行间距（略高，接近元素卡片比例）
const GRID_YAW = -0.66;           // 斜视角：向后层在画面左上方递进
const GRID_PITCH = 0.26;

function gridCols(count) {
  // 目标比例接近周期表 18:7；每层约百张时正好 17–18 列
  return clamp(Math.round(Math.sqrt(count * 2.45)), 6, 18);
}

function buildGrid(n) {
  const count = Math.max(1, n);
  const L = Math.min(GRID_LAYERS, count);
  const per = Math.ceil(count / L);          // 每层张数
  const cols = gridCols(per);
  const rows = Math.ceil(per / cols);
  const w = (cols - 1) * GRID_STEP_X + TILE;
  const h = (rows - 1) * GRID_STEP_Y + TILE;
  const depth = (L - 1) * GRID_GAP;
  const zFront = depth / 2;
  const poses = [];

  for (let k = 0; k < L; k++) {
    const from = k * per;
    const m = Math.min(per, count - from);
    const fade = L > 1 ? k / (L - 1) : 0;
    const alpha = clamp(1 - fade * 0.34, 0.64, 1);
    const sc = 1 - fade * 0.11;
    const z = zFront - k * GRID_GAP;
    for (let j = 0; j < m; j++) {
      const r = Math.floor(j / cols), c = j % cols;
      const rowCount = Math.min(cols, m - r * cols);
      const x = (c - (rowCount - 1) / 2) * GRID_STEP_X;
      const y = ((rows - 1) / 2 - r) * GRID_STEP_Y;
      const p = makePose(new THREE.Vector3(x, y, z), QUAT_ID.clone(), sc);
      p.dim = fade * 0.26;                   // 越深越暗，形成层级递进
      p.alpha = alpha;                       // 越深越透明
      poses.push(p);
    }
  }

  const bounds = {
    kind: 'gridstack',
    center: new THREE.Vector3(0, 0, 0),
    width: w, height: h, depth, radius: Math.hypot(w, h, depth) / 2,
    // 逐层取四角投影，迭代求能容纳整个层叠的相机距离（任意缩放/层数都不切边）
    fitDist: (asp, fovDeg = 38) => {
      const vTan = Math.tan((fovDeg * Math.PI) / 360);
      const hTan = Math.max(0.05, vTan * asp);
      const center = new THREE.Vector3(0, 0, 0);
      const cam = new THREE.PerspectiveCamera(fovDeg, asp, 0.1, 10000);
      const cp = Math.cos(GRID_PITCH), sp = Math.sin(GRID_PITCH);
      let d = Math.max(w, h) * 1.1 + depth;
      for (let iter = 0; iter < 6; iter++) {
        cam.position.set(Math.sin(GRID_YAW) * cp * d, sp * d, Math.cos(GRID_YAW) * cp * d);
        cam.lookAt(center); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
        let m = 0;
        for (let k = 0; k < L; k++) {
          const z = zFront - k * GRID_GAP;
          for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
            const v = new THREE.Vector3(sx * w / 2, sy * h / 2, z).project(cam);
            m = Math.max(m, Math.abs(v.x) / 0.86, Math.abs(v.y) / 0.86);
          }
        }
        if (!isFinite(m) || m < 1e-6) break;
        d *= clamp(m, 0.55, 1.8);
      }
      return Math.max(d, vTan > 0 ? h / (1.7 * vTan) : d, hTan > 0 ? w / (1.7 * hTan) : d);
    },
  };

  return {
    poses,
    bounds,
    hide: { center: new THREE.Vector3(), radius: Math.max(w, h, depth) * 0.85 },
    cam: { mode: 'orbit', yaw: GRID_YAW, pitch: GRID_PITCH, autoSpeed: 0, autoFreq: 0.16, autoAmp: 0.022, minZoom: 0.35, maxZoom: 3.2 },
    floatAmp: 0,
    weightPeriodic: 0,
    layersCount: L,
    transition: { ease: 'expo', stagger: false, jitter: 0.22, arcs: false, dur: 1.5 },
    update: null,
  };
}

/* ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ */
/* 5. 曲面 —— 浮光波面                                                  */
/* ------------------------------------------------------------------ */
function buildSurface(n) {
  const cols = Math.max(1, Math.ceil(Math.sqrt(n * 1.5)));
  const rows = Math.ceil(n / cols);
  const step = 1.74;
  const base = [];
  const poses = [];
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const rowCount = Math.min(cols, n - r * cols);
    const x = (c - (rowCount - 1) / 2) * step;
    const z = (r - (rows - 1) / 2) * step;
    base.push({ x, z });
    poses.push(makePose(new THREE.Vector3(x, 0, z), QUAT_UP.clone(), 1));
  }

  const A1 = 1.35, A2 = 1.05, A3 = 0.55;
  const F1 = 0.42, F2 = 0.36, F3 = 0.3;
  const height = (x, z, t) =>
    A1 * Math.sin(x * F1 + t * 0.85) +
    A2 * Math.cos(z * F2 + t * 0.62) +
    A3 * Math.sin((x * 0.7 + z * 0.6) * F3 - t * 0.5);

  const _n = new THREE.Vector3();
  const _q = new THREE.Quaternion();
  const _qa = new THREE.Quaternion();

  const update = (targetPoses, t) => {
    for (let i = 0; i < targetPoses.length; i++) {
      const { x, z } = base[i];
      const y = height(x, z, t);
      const dhx =
        A1 * F1 * Math.cos(x * F1 + t * 0.85) +
        A3 * 0.7 * F3 * Math.cos((x * 0.7 + z * 0.6) * F3 - t * 0.5);
      const dhz =
        -A2 * F2 * Math.sin(z * F2 + t * 0.62) +
        A3 * 0.6 * F3 * Math.cos((x * 0.7 + z * 0.6) * F3 - t * 0.5);
      _n.set(-dhx, 1, -dhz).normalize();
      _qa.setFromUnitVectors(UP, _n);
      _q.copy(_qa).multiply(QUAT_UP);
      const p = targetPoses[i];
      p.pos.set(x, y, z);
      p.quat.copy(_q);
    }
  };

  const w = (cols - 1) * step + TILE + 2.6;
  const depth = (rows - 1) * step + TILE;
  const hFit = depth * 0.62 + 5.2;
  return {
    poses,
    bounds: { kind: 'planar', center: new THREE.Vector3(0, -0.6, 0), width: w, height: hFit, radius: Math.hypot(w, depth) / 2 },
    hide: { center: new THREE.Vector3(0, 0, 0), radius: Math.max(w, depth) * 0.85 },
    cam: { mode: 'orbit', yaw: 0.0, pitch: 0.6, autoSpeed: 0, autoFreq: 0.17, autoAmp: 0.12, minZoom: 0.6, maxZoom: 2.4 },
    floatAmp: 0,
    weightPeriodic: 0,
    update,
  };
}

/* ------------------------------------------------------------------ */
/* 相机适配距离                                                          */
/* ------------------------------------------------------------------ */
export function fitDistance(bounds, aspect, fovDeg = 38) {
  if (bounds.fitDist) return bounds.fitDist(aspect, fovDeg);
  const vTan = Math.tan((fovDeg * Math.PI) / 360);
  const hTan = vTan * aspect;
  switch (bounds.kind) {
    case 'sphere': {
      const minTan = Math.min(vTan, hTan);
      const sinHalf = minTan / Math.sqrt(1 + minTan * minTan);
      return (bounds.radius / sinHalf) * 1.15;
    }
    case 'helix': {
      return Math.max(bounds.height / (2 * vTan), bounds.diameter / (2 * hTan)) * 1.12;
    }
    default: {
      return Math.max(bounds.width / (2 * hTan), bounds.height / (2 * vTan)) * 1.14;
    }
  }
}

export const LAYOUTS = [
  {
    id: 'sphere', label: '球体', glyph: '球', en: 'SPHERE',
    note: '立体球 · SPHERE — 斐波那契球面，把所有照片包成一颗缓慢自转的星球',
    build: buildSphere,
  },
  {
    id: 'spiral', label: '螺旋', glyph: '旋', en: 'SPIRAL',
    note: '螺旋 · SPIRAL — 沿螺旋线盘绕下行，把回忆绕成一圈缓缓上升的丝带',
    build: buildHelix,
  },
  {
    id: 'periodic', label: '周期表', glyph: '表', en: 'PERIODIC',
    note: '周期表 · PERIODIC — 每张照片是一枚元素，按时间排进 118 个格位',
    build: buildPeriodic,
  },
  {
    id: 'grid', label: '网格', glyph: '网', en: 'GRID',
    note: '网格 · GRID — 多层网格沿纵深叠加，斜视角下层层递进成一条光的回廊',
    build: buildGrid,
  },
  {
    id: 'surface', label: '曲面', glyph: '面', en: 'SURFACE',
    note: '曲面 · SURFACE — 浮光起伏的波面，照片随波轻轻呼吸',
    build: buildSurface,
  },
];

export function getLayoutMeta(id) {
  return LAYOUTS.find((l) => l.id === id) || LAYOUTS[0];
}

export function buildLayout(id, n, aspect = 1.6) {
  const meta = getLayoutMeta(id);
  const layout = meta.build(n, aspect);
  layout.id = id;
  // 保证隐藏位与边界存在
  if (!layout.hide) layout.hide = { center: layout.bounds.center.clone(), radius: layout.bounds.radius * 2 };
  return layout;
}
