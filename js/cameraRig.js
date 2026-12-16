// 相机控制：轨道旋转 / 平移 / 缩放 / 聚焦单张照片
import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class CameraRig {
  constructor(camera, dom) {
    this.camera = camera;
    this.dom = dom;
    this.fovTan = Math.tan((camera.fov * Math.PI) / 360);
    this.aspect = camera.aspect;
    this.hTan = this.fovTan * this.aspect;

    // 平滑后的轨道参数 / 目标参数
    this.o = { yaw: 0.55, pitch: 0.1, zoom: 1.5, tx: 0, ty: 0 };
    this.d = { yaw: 0.55, pitch: 0.1, zoom: 1, tx: 0, ty: 0 };
    this.userYaw = 0;
    this.swayAmpS = 0;
    this.distS = 60;
    this.distD = 40;
    this.centerS = new THREE.Vector3();
    this.centerD = new THREE.Vector3();

    this.px = 0; this.py = 0; this.pxT = 0; this.pyT = 0;

    this.layout = null;
    this.fit = { dist: 40, center: new THREE.Vector3(), width: 20, height: 14 };

    this.mode = 'overview';           // overview | focus | return
    this.fs = null;                   // 聚焦状态
    this.blend = null;
    this.time = 0;
    this.lastInteract = -99;
    this.hoverHold = false;
    this.reduced = false;

    this.pos = new THREE.Vector3(0, 0, 60);
    // 复用的临时向量，避免每帧分配造成 GC 抖动
    this._n = new THREE.Vector3(); this._r = new THREE.Vector3(); this._u = new THREE.Vector3();
    this._d = new THREE.Vector3(); this._f = new THREE.Vector3(); this._cr = new THREE.Vector3();
    this._cu = new THREE.Vector3(); this._p1 = new THREE.Vector3(); this._p2 = new THREE.Vector3();
    this._p3 = new THREE.Vector3(); this._p4 = new THREE.Vector3();
    this.look = new THREE.Vector3();

    // 交互
    this.pointers = new Map();
    this.dragging = false;
    this.moved = 0;
    this.lastX = 0; this.lastY = 0;
    this.pinchDist = 0;
    this.onClick = null;       // (clientX, clientY) => void
    this.onInteract = null;
    this.enabled = true;

    this._bind();
  }

  /* ------------------------- 视口与布局 ------------------------- */
  setViewport(w, h) {
    this.aspect = w / h;
    this.hTan = this.fovTan * this.aspect;
  }

  setLayout(layout, fit, { reset = false } = {}) {
    const prevMode = this.layout ? this.layout.cam.mode : null;
    this.layout = layout;
    this.fit = fit;
    if (reset || prevMode !== layout.cam.mode) {
      this.d.yaw = layout.cam.yaw;
      this.d.pitch = layout.cam.pitch;
      this.d.zoom = 1;
      this.userYaw = 0;
      while (this.d.yaw - this.o.yaw > Math.PI) this.d.yaw -= Math.PI * 2;
      while (this.d.yaw - this.o.yaw < -Math.PI) this.d.yaw += Math.PI * 2;
      this.lastInteract = -99;
    }
    this.d.tx = 0; this.d.ty = 0;
    this.centerD.copy(fit.center);
    this.distD = fit.dist * (reset ? 1 : this.d.zoom);
    if (reset) { this.d.zoom = 1; }
  }

  resetView() {
    if (!this.layout) return;
    const c = this.layout.cam;
    this.d.yaw = c.yaw; this.d.pitch = c.pitch; this.d.zoom = 1;
    this.userYaw = 0;
    this.d.tx = 0; this.d.ty = 0;
    this.distD = this.fit.dist;
    this.lastInteract = this.time;
  }

  /* ------------------------- 聚焦 ------------------------- */
  focusOn(tile, { shiftX = 0.135, shiftY = 0, dist = 4.5 } = {}) {
    this.fs = {
      tile, dist, targetDist: dist, az: 0, dAz: 0, el: 0.03, dEl: 0.03,
      shiftX, shiftY,
    };
    this.mode = 'focus';
    this.blend = { fromPos: this.pos.clone(), fromLook: this.look.clone(), t: 0, dur: 0.95 };
  }

  exitFocus() {
    if (this.mode !== 'focus') return;
    this.fs = null;
    this.mode = 'return';
    this.distD = this.fit.dist * this.d.zoom;
    this.blend = { fromPos: this.pos.clone(), fromLook: this.look.clone(), t: 0, dur: 0.9 };
  }

  /* ------------------------- 输入 ------------------------- */
  _bind() {
    const dom = this.dom;
    dom.addEventListener('pointerdown', (e) => {
      if (!this.enabled) return;
      if (e.button !== undefined && e.button !== 0) return;
      dom.setPointerCapture?.(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 1) {
        this.dragging = true; this.moved = 0;
        this.lastX = e.clientX; this.lastY = e.clientY;
      } else if (this.pointers.size === 2) {
        this.dragging = false;
        const p = [...this.pointers.values()];
        this.pinchDist = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
      }
      this._interact();
      dom.classList.add('is-grabbing');
    });

    dom.addEventListener('pointermove', (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      p.x = e.clientX; p.y = e.clientY;
      if (this.pointers.size === 2) {
        const arr = [...this.pointers.values()];
        const nd = Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y);
        if (this.pinchDist > 0 && nd > 0) this.applyZoom(this.pinchDist / nd);
        this.pinchDist = nd;
        this._interact();
        return;
      }
      if (!this.dragging) return;
      const dx = e.clientX - this.lastX, dy = e.clientY - this.lastY;
      this.lastX = e.clientX; this.lastY = e.clientY;
      this.moved += Math.abs(dx) + Math.abs(dy);
      if (this.moved > 3) this.drag(dx, dy);
      this._interact();
    });

    const up = (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinchDist = 0;
      if (this.pointers.size === 0) {
        const wasClick = this.dragging && this.moved < 6;
        this.dragging = false;
        dom.classList.remove('is-grabbing');
        if (wasClick && this.onClick) this.onClick(e.clientX, e.clientY);
      }
    };
    dom.addEventListener('pointerup', up);
    dom.addEventListener('pointercancel', up);

    dom.addEventListener('wheel', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaY;
      const factor = Math.exp(clamp(dy, -240, 240) * 0.0011);
      this.applyZoom(factor);
      this._interact();
    }, { passive: false });

    dom.addEventListener('dblclick', () => {
      if (this.mode === 'overview') this.resetView();
    });
  }

  _interact() {
    this.lastInteract = this.time;
    if (this.onInteract) this.onInteract();
  }

  applyZoom(factor) {
    // factor < 1 = 拉近（滚轮向上 / 双指张开）
    if (this.mode === 'focus' && this.fs) {
      this.fs.targetDist = clamp(this.fs.targetDist * factor, 2.3, 9.5);
      return;
    }
    if (!this.layout) return;
    const c = this.layout.cam;
    this.d.zoom = clamp(this.d.zoom * factor, c.minZoom, c.maxZoom);
    this.distD = this.fit.dist * this.d.zoom;
  }

  drag(dx, dy) {
    if (this.mode === 'focus' && this.fs) {
      this.fs.dAz = clamp(this.fs.dAz - dx * 0.005, -1.15, 1.15);
      this.fs.dEl = clamp(this.fs.dEl + dy * 0.004, -0.55, 0.72);
      return;
    }
    const cam = this.layout && this.layout.cam;
    if (!cam) return;
    if (cam.mode === 'orbit') {
      if (cam.autoAmp) this.userYaw -= dx * 0.0042;
      else this.d.yaw -= dx * 0.0042;
      this.d.pitch = clamp(this.d.pitch + dy * 0.0034, -1.05, 1.12);
    } else {
      const wpp = (2 * this.distS * this.fovTan) / Math.max(1, this.dom.clientHeight);
      const limX = this.fit.width * 0.4, limY = this.fit.height * 0.4;
      this.d.tx = clamp(this.d.tx - dx * wpp, -limX, limX);
      this.d.ty = clamp(this.d.ty + dy * wpp, -limY, limY);
    }
  }

  setPointerParallax(nx, ny) { this.pxT = nx; this.pyT = ny; }
  setHoverHold(v) { this.hoverHold = v; }

  setFocusShift(shiftX, shiftY) {
    if (this.fs) { this.fs.shiftX = shiftX; this.fs.shiftY = shiftY; }
  }

  /* ------------------------- 每帧更新 ------------------------- */
  update(dt, time) {
    this.time = time;
    const kP = 1 - Math.exp(-dt * 5);
    this.px += (this.pxT - this.px) * kP;
    this.py += (this.pyT - this.py) * kP;

    const k = this.reduced ? 1 : 1 - Math.exp(-dt * 4.6);
    const cam = this.layout ? this.layout.cam : null;

    if (this.mode !== 'focus' && cam) {
      const idle = time - this.lastInteract > 2.2;
      const swayTarget = idle && !this.reduced ? 1 : 0.18;
      this.swayAmpS += (swayTarget - this.swayAmpS) * (1 - Math.exp(-dt * 2.2));
      if (this.reduced) {
        this.d.yaw = cam.yaw + this.userYaw;
      } else if (cam.autoAmp) {
        this.d.yaw = cam.yaw + this.userYaw + Math.sin(time * cam.autoFreq) * cam.autoAmp * this.swayAmpS;
      } else if (cam.mode === 'orbit' && idle && cam.autoSpeed) {
        this.d.yaw += cam.autoSpeed * dt * (this.hoverHold ? 0.12 : 1);
      }
    }

    // 轨道参数阻尼
    this.o.yaw += (this.d.yaw - this.o.yaw) * k;
    this.o.pitch += (this.d.pitch - this.o.pitch) * k;
    this.o.zoom += (this.d.zoom - this.o.zoom) * k;
    this.o.tx += (this.d.tx - this.o.tx) * k;
    this.o.ty += (this.d.ty - this.o.ty) * k;
    this.distS += (this.distD - this.distS) * k;
    this.centerS.lerp(this.centerD, k);

    if (this.mode === 'focus' && this.fs) {
      const fs = this.fs;
      const kf = 1 - Math.exp(-dt * 6.5);
      fs.dist += (fs.targetDist - fs.dist) * kf;
      fs.az += (fs.dAz - fs.az) * kf;
      fs.el += (fs.dEl - fs.el) * kf;
      const tile = fs.tile;
      const n = this._n.set(0, 0, 1).applyQuaternion(tile.quat).normalize();
      const right0 = this._r.crossVectors(UP, n);
      if (right0.lengthSq() < 0.01) right0.set(1, 0, 0);
      right0.normalize();
      const up0 = this._u.crossVectors(n, right0).normalize();
      const ce = Math.cos(fs.el), se = Math.sin(fs.el);
      const dir = this._d.set(0, 0, 0)
        .addScaledVector(n, ce * Math.cos(fs.az))
        .addScaledVector(right0, ce * Math.sin(fs.az))
        .addScaledVector(up0, se);
      const fPos = this._p1.copy(tile.pos).addScaledVector(dir, fs.dist);
      const forward = this._f.copy(dir).negate();
      const camRight = this._cr.crossVectors(forward, UP);
      if (camRight.lengthSq() < 0.01) camRight.copy(right0);
      camRight.normalize();
      const camUp = this._cu.crossVectors(camRight, forward).normalize();
      const fLook = this._p2.copy(tile.pos)
        .addScaledVector(camRight, fs.dist * fs.shiftX)
        .addScaledVector(camUp, fs.dist * fs.shiftY);

      let pos = fPos, look = fLook;
      if (this.blend) {
        this.blend.t += dt / this.blend.dur;
        const e = easeInOutCubic(clamp(this.blend.t, 0, 1));
        pos = this._p3.copy(this.blend.fromPos).lerp(fPos, e);
        look = this._p4.copy(this.blend.fromLook).lerp(fLook, e);
        if (this.blend.t >= 1) this.blend = null;
      }
      this.pos.copy(pos); this.look.copy(look);
    } else {
      const yaw = this.o.yaw, pitch = this.o.pitch, d = this.distS;
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      const tx = this.centerS.x + this.o.tx;
      const ty = this.centerS.y + this.o.ty;
      const tz = this.centerS.z;
      let pos = this._p1.set(tx + Math.sin(yaw) * cp * d, ty + sp * d, tz + Math.cos(yaw) * cp * d);
      let look = this._p2.set(tx, ty, tz);
      // 桌面端整体右移，避开左侧合集面板
      const shiftPx = this.overviewShiftX || 0;
      const rx = Math.cos(yaw), rz = -Math.sin(yaw);
      if (shiftPx) {
        const dxw = (-shiftPx * (2 * d * this.fovTan)) / Math.max(1, this.dom.clientHeight);
        pos.x += rx * dxw; pos.z += rz * dxw;
        look.x += rx * dxw; look.z += rz * dxw;
      }
      // 鼠标视差
      if (!this.reduced) {
        const amt = d * 0.016;
        pos.x += rx * this.px * amt; pos.z += rz * this.px * amt; pos.y += this.py * amt * 0.75;
        look.x += rx * this.px * amt * 0.28; look.z += rz * this.px * amt * 0.28; look.y += this.py * amt * 0.2;
      }
      if (this.mode === 'return' && this.blend) {
        this.blend.t += dt / this.blend.dur;
        const e = easeInOutCubic(clamp(this.blend.t, 0, 1));
        pos = this._p3.copy(this.blend.fromPos).lerp(pos, e);
        look = this._p4.copy(this.blend.fromLook).lerp(look, e);
        if (this.blend.t >= 1) { this.blend = null; this.mode = 'overview'; }
      }
      this.pos.copy(pos); this.look.copy(look);
    }

    this.camera.position.copy(this.pos);
    this.camera.lookAt(this.look);
  }
}
