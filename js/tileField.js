// 照片方块场：342 个照片方块（着色器圆角 / 悬停提亮 / 姿态补间 / 周期表文字标签）
import * as THREE from 'three';
import { TILE } from './layouts.js';

const Z_AXIS = new THREE.Vector3(0, 0, 1);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
// 原站过渡曲线：Exponential.InOut
const easeExpoInOut = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, 10 - 20 * t)) / 2);
const EASES = { cubic: easeInOutCubic, expo: easeExpoInOut };

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// 圆角 SDF + 悬停提亮 / 金色描边 / 非焦点压暗
const FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uMap;
  uniform float uDim;
  uniform float uHover;
  uniform float uSelect;
  uniform float uAlpha;
  uniform vec3 uTint;
  varying vec2 vUv;

  float sdRoundBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  }

  void main() {
    vec2 p = vUv - 0.5;
    float d = sdRoundBox(p, vec2(0.494), 0.092);
    float aa = max(fwidth(d), 0.0009);
    float mask = 1.0 - smoothstep(-aa, aa, d);
    if (mask * uAlpha < 0.012) discard;
    vec3 col = texture2D(uMap, vUv).rgb;

    // 轻微暗角，让四角更稳
    float vig = smoothstep(0.92, 0.34, length(p * vec2(1.0, 1.04)));
    col *= mix(0.84, 1.0, vig + uHover * 0.45);

    // 悬停 / 选中：提亮、提饱和
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(vec3(lum), col, 1.0 + uHover * 0.24 + uSelect * 0.12);
    col *= (1.0 - uDim * 0.66) * (1.0 + uHover * 0.14 + uSelect * 0.09);

    // 圆角描边（相册色 → 金色高光）
    float edge = 1.0 - smoothstep(0.0, 0.026, -d);
    float rimAmt = 0.07 + uHover * 0.95 + uSelect * 1.25;
    col = mix(col, uTint * 1.12 + 0.7, clamp(edge * rimAmt, 0.0, 0.92));

    // 悬停时的内侧柔光
    col += uTint * 0.14 * (uHover + uSelect * 0.5) * smoothstep(-0.17, 0.0, d) * (1.0 - edge);

    gl_FragColor = vec4(col, mask * uAlpha);
  }
`;

function drawLabel(photo, album) {
  const S = 256;
  const cv = document.createElement('canvas');
  cv.width = S; cv.height = S;
  const ctx = cv.getContext('2d');
  // 上下压暗，保证文字可读
  const g = ctx.createLinearGradient(0, 0, 0, S);
  g.addColorStop(0, 'rgba(6,7,11,0.12)');
  g.addColorStop(0.42, 'rgba(6,7,11,0.26)');
  g.addColorStop(1, 'rgba(6,7,11,0.90)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  const gt = ctx.createLinearGradient(0, 0, 0, 92);
  gt.addColorStop(0, 'rgba(6,7,11,0.58)');
  gt.addColorStop(1, 'rgba(6,7,11,0)');
  ctx.fillStyle = gt; ctx.fillRect(0, 0, S, 92);

  // 编号
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = 'rgba(255,255,255,0.95)';
  ctx.font = '600 30px "SF Mono", ui-monospace, Menlo, monospace';
  ctx.fillText(String(photo.no), 20, 44);
  // 相册色条
  ctx.fillStyle = album.color;
  roundRect(ctx, 20, 55, 32, 5, 2.5); ctx.fill();
  // 「元素符号」= 相册二字简称
  ctx.font = '700 84px "Songti SC", "STSong", "Noto Serif SC", serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(album.short, 18, 162);
  // 年月
  ctx.font = '500 25px "SF Mono", ui-monospace, Menlo, monospace';
  ctx.fillStyle = 'rgba(255,255,255,0.82)';
  ctx.fillText(photo.ym, 20, 222);
  // 右下角小点装饰
  ctx.fillStyle = album.color;
  ctx.beginPath(); ctx.arc(226, 212, 4, 0, Math.PI * 2); ctx.fill();
  return cv;
}

export class TileField {
  constructor(scene, photos, textures, albumById, maxAniso = 4) {
    this.scene = scene;
    this.photos = photos;
    this.albumById = albumById;
    this.maxAniso = Math.min(8, maxAniso || 4);
    this.tiles = [];
    this.byId = new Map();
    this.geo = new THREE.PlaneGeometry(TILE, TILE);
    this.labelGeo = new THREE.PlaneGeometry(TILE, TILE);
    this.root = new THREE.Group();
    scene.add(this.root);

    this.hoverTile = null;
    this.selectedTile = null;
    this.periodicW = 0;
    this.layout = null;
    this.morphing = false;
    this.morphT = 1;
    this.morphElapsed = 0;
    this.morphDur = 1.4;
    this.delaySpan = 0.45;
    this.ease = easeInOutCubic;
    this.arcScale = 1;
    this.floatAmp = 0;
    this.floatOn = true;

    // 临时向量
    this._q1 = new THREE.Quaternion();
    this._q2 = new THREE.Quaternion();
    this._v1 = new THREE.Vector3();

    this._build(photos, textures);
  }

  _build(photos, textures) {
    for (let i = 0; i < photos.length; i++) {
      const photo = photos[i];
      const album = this.albumById.get(photo.album);
      const rnd = mulberry32(i * 7919 + 13);
      const tex = textures[i];
      if (tex) {
        tex.anisotropy = this.maxAniso;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = true;
      }
      const rgb = hexToRgb(album.color);
      const uniforms = {
        uMap: { value: tex || new THREE.Texture() },
        uDim: { value: 0 },
        uHover: { value: 0 },
        uSelect: { value: 0 },
        uAlpha: { value: 1 },
        uTint: { value: new THREE.Vector3(rgb[0], rgb[1], rgb[2]) },
      };
      const mat = new THREE.ShaderMaterial({
        uniforms, vertexShader: VERT, fragmentShader: FRAG,
        transparent: true, depthWrite: true, depthTest: true, side: THREE.DoubleSide,
      });
      mat.extensions = { derivatives: true };
      const mesh = new THREE.Mesh(this.geo, mat);
      mesh.matrixAutoUpdate = false;

      const group = new THREE.Group();
      group.add(mesh);
      this.root.add(group);

      const tile = {
        photo, album, seed: rnd(), mesh, group, label: null, labelTex: null,
        pos: new THREE.Vector3(), quat: new THREE.Quaternion(), scale: 1, alpha: 1,
        fromPos: new THREE.Vector3(), toPos: new THREE.Vector3(),
        fromQuat: new THREE.Quaternion(), toQuat: new THREE.Quaternion(),
        fromScale: 1, toScale: 1, fromAlpha: 1, toAlpha: 1,
        hover: 0, hoverTarget: 0, select: 0, selectTarget: 0, dim: 0, dimTarget: 0, dimBase: 0,
        alphaBase: 1,
        delay: 0, hidden: false, _next: null, _start: 0, _dur: 0.6,
        lift: (rnd() - 0.5) * 2.4, roll: (rnd() - 0.5) * 1.6,
        sx: (rnd() - 0.5) * 1.6, sz: (rnd() - 0.5) * 1.6,
        phase: rnd() * Math.PI * 2,
      };
      mesh.userData.tile = tile;
      this.tiles.push(tile);
      this.byId.set(photo.id, tile);
    }
  }

  getTile(photo) { return this.byId.get(photo.id); }

  /* 初始散落：用于开场汇聚动画 */
  scatter(center, radius) {
    const hc = center || new THREE.Vector3();
    for (const t of this.tiles) {
      const rnd = mulberry32(t.photo.no * 31 + 7);
      const u = rnd() * 2 - 1, th = rnd() * Math.PI * 2, r = radius * (0.85 + rnd() * 0.3);
      const s = Math.sqrt(1 - u * u);
      t.pos.set(hc.x + r * s * Math.cos(th), hc.y + r * u, hc.z + r * s * Math.sin(th));
      t.quat.setFromAxisAngle(new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize(), rnd() * 6.28);
      t.scale = 0.45; t.alpha = 0;
      t.hidden = true; t._next = null;
    }
  }

  /* 将当前可见照片映射到新布局位姿，其余飞离淡出 */
  applyTargets(layout, visible, { dur = 1.4, delaySpan = 0.45, instant = false, scatterIn = false } = {}) {
    this.layout = layout;
    const tr = layout.transition || {};
    const total = Math.max(0.001, instant ? 0.001 : dur);
    const stagger = tr.stagger !== false;
    const jitter = tr.jitter || 0;
    const n = visible.length;
    for (const t of this.tiles) { t._next = null; t.hidden = true; }
    for (let i = 0; i < n; i++) {
      const tile = this.byId.get(visible[i].id);
      if (!tile) continue;
      tile.hidden = false;
      tile._next = layout.poses[i];
      tile.indexInView = i;
      tile._delay = (i / Math.max(1, n - 1)) * delaySpan + Math.random() * 0.05;
    }
    const hc = layout.hide.center, hr = layout.hide.radius;
    for (const t of this.tiles) {
      t.fromPos.copy(t.pos); t.fromQuat.copy(t.quat);
      t.fromScale = t.scale; t.fromAlpha = t.alpha;
      if (t._next) {
        const tgt = t._next;
        if (t.alpha < 0.04 || scatterIn) {
          // 登场：从布局外飞入
          const mul = scatterIn ? 2.3 + (t.seed % 0.9) : 1.1 + (t.seed % 0.4);
          t.fromPos.copy(hc).addScaledVector(this._randDir(t.seed), hr * mul);
          t.fromQuat.copy(tgt.quat);
          t.fromScale = 0.35; t.fromAlpha = 0;
        }
        t.toPos.copy(tgt.pos); t.toQuat.copy(tgt.quat); t.toScale = tgt.scale; t.toAlpha = 1;
      } else {
        // 退场：向外飞离并淡出
        this._v1.copy(t.pos).sub(hc);
        if (this._v1.lengthSq() < 1e-4) this._v1.copy(this._randDir(t.seed));
        this._v1.normalize();
        t.toPos.copy(hc).addScaledVector(this._v1, hr * (0.9 + (t.seed % 0.5)));
        t.toQuat.copy(t.quat); t.toScale = 0.5; t.toAlpha = 0;
        t._delay = Math.random() * delaySpan * 0.55;
      }
      if (instant) {
        t.pos.copy(t.toPos); t.quat.copy(t.toQuat); t.scale = t.toScale; t.alpha = t.toAlpha;
        if (t._next) { t.pos.copy(t._next.pos); t.quat.copy(t._next.quat); t.scale = t._next.scale; t.alpha = 1; }
      }
    }
    // 起跑时间 / 持续时长：默认「依次起跑」（波次感），线圈布局「同时起跑 + 随机时长」
    for (const t of this.tiles) {
      if (instant) { t._start = 0; t._dur = 0.001; continue; }
      const d = clamp(t._delay || 0, 0, 0.92);
      if (stagger) {
        // 波次：越靠前的方块越早起跑、越早到位（保留原有节奏）
        t._start = d * total;
        t._dur = Math.max(0.02, total * (1 - delaySpan));
      } else {
        t._start = t._next ? 0 : d * total * 0.45;
        t._dur = Math.max(0.08, total * (1 + (t.seed % 1) * jitter));
      }
    }
    this.floatAmp = layout.floatAmp || 0;
    this.delaySpan = delaySpan;
    this.ease = EASES[tr.ease] || easeInOutCubic;
    this.arcScale = tr.arcs === false ? 0 : 1;
    this.morphDur = instant ? 0.001 : total * (stagger ? 1.06 : 1 + jitter);
    this.morphElapsed = 0;
    this.morphT = instant ? 1 : 0;
    this.morphing = !instant;
    if (instant) {
      for (const t of this.tiles) if (t.hidden) t.alpha = 0;
    }
  }

  _randDir(seed) {
    const rnd = mulberry32(Math.floor(seed * 1e6) + 3);
    const u = rnd() * 2 - 1, th = rnd() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    return new THREE.Vector3(s * Math.cos(th), u, s * Math.sin(th));
  }

  setHover(tile) {
    if (this.hoverTile === tile) return;
    this.hoverTile = tile;
    for (const t of this.tiles) t.hoverTarget = t === tile ? 1 : 0;
  }

  setSelected(tile) {
    this.selectedTile = tile;
    for (const t of this.tiles) t.selectTarget = t === tile ? 1 : 0;
  }

  /* 周期表文字标签（CanvasTexture）按批懒创建 */
  ensureLabels(batch = 40) {
    if (this._labelQueue) return;
    const pending = this.tiles.filter((t) => !t.label);
    if (!pending.length) return;
    this._labelQueue = true;
    const make = (from) => {
      const chunk = pending.slice(from, from + batch);
      for (const t of chunk) this._makeLabel(t);
      if (from + batch < pending.length) {
        setTimeout(() => make(from + batch), 16);
      } else {
        this._labelQueue = false;
      }
    };
    make(0);
  }

  _makeLabel(t) {
    const cv = drawLabel(t.photo, t.album);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.maxAniso;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0, depthWrite: false, depthTest: true, toneMapped: false });
    const mesh = new THREE.Mesh(this.labelGeo, mat);
    mesh.position.z = 0.016;
    mesh.renderOrder = 3;
    mesh.visible = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.userData.tile = t;
    t.group.add(mesh);
    t.label = mesh; t.labelTex = tex;
  }

  labelsReady() {
    return this.tiles.every((t) => t.label);
  }

  update(dt, time) {
    const morphing = this.morphing;
    if (morphing) {
      this.morphElapsed += dt;
      this.morphT = Math.min(1, this.morphElapsed / Math.max(0.001, this.morphDur));
      if (this.morphElapsed >= this.morphDur) this.morphing = false;
    }
    const kHover = 1 - Math.exp(-dt * 13);
    const kSelect = 1 - Math.exp(-dt * 7);
    const kDim = 1 - Math.exp(-dt * 7);
    const floatAmp = this.floatOn ? this.floatAmp : 0;
    const hoverTile = this.hoverTile, selTile = this.selectedTile;
    const q1 = this._q1, q2 = this._q2;

    for (const t of this.tiles) {
      const tgt = t._next;
      if (!morphing) {
        if (tgt) {
          t.pos.copy(tgt.pos); t.quat.copy(tgt.quat); t.scale = tgt.scale;
          t.alphaBase = tgt.alpha == null ? 1 : tgt.alpha; t.alpha = t.alphaBase;
          t.hidden = false;
        } else {
          t.alpha = 0; t.hidden = true;
        }
      } else {
        const local = clamp((this.morphElapsed - t._start) / Math.max(0.001, t._dur), 0, 1);
        const e = this.ease(local);
        const s = Math.sin(Math.PI * e) * this.arcScale;
        const toP = tgt ? tgt.pos : t.toPos;
        const toQ = tgt ? tgt.quat : t.toQuat;
        t.pos.lerpVectors(t.fromPos, toP, e);
        t.pos.x += s * t.sx; t.pos.y += s * t.lift; t.pos.z += s * t.sz;
        q1.slerpQuaternions(t.fromQuat, toQ, e);
        if (s > 0.001) {
          q2.setFromAxisAngle(Z_AXIS, s * t.roll);
          q1.multiply(q2);
        }
        t.quat.copy(q1);
        t.scale = lerp(t.fromScale, tgt ? tgt.scale : t.toScale, e);
        t.alphaBase = tgt ? (tgt.alpha == null ? 1 : tgt.alpha) : 0;
        t.alpha = lerp(t.fromAlpha, t.alphaBase, smoothstep01(e));
      }

      // 悬停 / 选中 / 压暗 阻尼
      t.hover += (t.hoverTarget - t.hover) * kHover;
      t.select += (t.selectTarget - t.select) * kSelect;
      let dimT = 0;
      if (selTile) dimT = t === selTile ? 0 : 0.86;
      else if (hoverTile) dimT = t === hoverTile ? 0 : 0.55;
      t.dim += (dimT - t.dim) * kDim;
      // 布局自带的层级压暗（螺旋背侧卡片）
      const dimBaseT = tgt ? (tgt.dim || 0) : 0;
      t.dimBase += (dimBaseT - t.dimBase) * kDim;

      if (t.selectTarget) t.select = Math.min(t.select, 0.999);

      const u = t.mesh.material.uniforms;
      u.uHover.value = t.hover;
      u.uSelect.value = t.select;
      u.uDim.value = Math.max(t.dim, t.dimBase);
      u.uAlpha.value = t.alpha;

      const g = t.group;
      const vis = t.alpha > 0.015;
      g.visible = vis;
      if (!vis) { if (t.label) t.label.visible = false; continue; }

      const sc = t.scale * (1 + t.hover * 0.2 + t.select * 0.045);
      g.scale.setScalar(sc);
      g.position.copy(t.pos);
      if (floatAmp && !t.hoverTarget) {
        g.position.y += Math.sin(time * 0.85 + t.phase) * 0.055 * floatAmp;
      }
      g.quaternion.copy(t.quat);
      g.updateMatrix();
      g.matrixWorldNeedsUpdate = true;

      if (t.label) {
        const lw = this.periodicW;
        if (lw > 0.08) {
          const lwE = lw * lw;   // 平方衰减：离开周期表后标签迅速淡出
          const op = lwE * t.alpha * clamp(1 - t.hover * 1.3 - t.select * 1.5, 0, 1) * (0.94 - 0.35 * t.dim);
          t.label.visible = op > 0.02;
          t.label.material.opacity = op;
        } else {
          t.label.visible = false;
        }
      }
    }
  }

  raycast(raycaster) {
    const list = this._pickList || (this._pickList = []);
    list.length = 0;
    for (const t of this.tiles) {
      if (t.alpha > 0.45 && t.group.visible && !t.hidden) list.push(t.mesh);
    }
    const hits = raycaster.intersectObjects(list, false);
    if (hits.length) return hits[0].object.userData.tile;
    return null;
  }
}

function smoothstep01(t) { return t * t * (3 - 2 * t); }
