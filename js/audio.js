// 环境配乐：WebAudio 合成的氛围和声垫 + 翻页风铃音（无需任何音频资源文件）
const CHORDS = [
  [110.0, 164.81, 220.0, 246.94, 329.63],   // Am9
  [87.31, 130.81, 196.0, 220.0, 329.63],    // Fmaj7
  [98.0, 146.83, 196.0, 246.94, 392.0],     // G6/9
  [130.81, 196.0, 293.66, 329.63, 440.0],   // Cmaj9
];
const BELLS = [523.25, 587.33, 659.25, 783.99, 880.0, 987.77];

export class AmbientAudio {
  constructor() {
    this.ctx = null;
    this.on = false;
    this.master = null;
    this.timer = null;
    this.chordIdx = 0;
    this.padBus = null;
  }

  _ensure() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.ratio.value = 3;
    this.master.connect(comp).connect(ctx.destination);

    // 和声总线：低通 + 缓慢呼吸
    this.padBus = ctx.createGain();
    this.padBus.gain.value = 0.55;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 760; lp.Q.value = 0.4;
    this.padBus.connect(lp).connect(this.master);
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
    const lfoG = ctx.createGain(); lfoG.gain.value = 260;
    lfo.connect(lfoG).connect(lp.frequency);
    lfo.start();
  }

  async enable() {
    this._ensure();
    if (!this.ctx) return false;
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.on = true;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(0.34, t, 1.4);
    if (!this.timer) {
      this._playChord();
      this.timer = setInterval(() => this._playChord(), 10500);
    }
    return true;
  }

  disable() {
    this.on = false;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(0.0, t, 0.6);
    clearInterval(this.timer);
    this.timer = null;
  }

  _playChord() {
    if (!this.ctx || !this.on) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.05;
    const chord = CHORDS[this.chordIdx % CHORDS.length];
    this.chordIdx++;
    const dur = 14.5;
    chord.forEach((f, i) => {
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.055 / (1 + i * 0.12), t0 + 4.2);
      g.gain.setValueAtTime(0.055 / (1 + i * 0.12), t0 + dur - 4.8);
      g.gain.linearRampToValueAtTime(0.0001, t0 + dur);
      g.connect(this.padBus);
      for (let k = 0; k < 2; k++) {
        const o = ctx.createOscillator();
        o.type = k === 0 ? 'sine' : 'triangle';
        o.frequency.value = f * (k === 0 ? 1 : 2);
        o.detune.value = k === 0 ? -4 : 5;
        const og = ctx.createGain();
        og.gain.value = k === 0 ? 1 : 0.16;
        o.connect(og).connect(g);
        o.start(t0 + i * 0.35);
        o.stop(t0 + dur + 0.2);
      }
    });
  }

  // 翻页风铃：随机五声音阶轻柔一响
  bell() {
    if (!this.ctx || !this.on) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + 0.02;
    const f = BELLS[Math.floor(Math.random() * BELLS.length)];
    const o = ctx.createOscillator();
    o.type = 'sine'; o.frequency.value = f;
    const o2 = ctx.createOscillator();
    o2.type = 'sine'; o2.frequency.value = f * 2.01;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 2.6);
    const g2 = ctx.createGain(); g2.gain.value = 0.25;
    o.connect(g); o2.connect(g2).connect(g);
    g.connect(this.master);
    o.start(t); o2.start(t);
    o.stop(t + 2.8); o2.stop(t + 2.8);
  }
}
