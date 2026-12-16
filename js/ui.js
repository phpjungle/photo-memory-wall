// 界面层：面板 / 提示 / 照片卡片 / 加载页
const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const SEASON = { 1: '凛冬', 2: '初春', 3: '早春', 4: '仲春', 5: '暮春', 6: '初夏', 7: '盛夏', 8: '盛夏', 9: '初秋', 10: '深秋', 11: '暮秋', 12: '寒冬' };
const pad3 = (n) => String(n).padStart(3, '0');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function parseDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export class UI {
  constructor(lib, handlers) {
    this.lib = lib;
    this.h = handlers;
    this.albums = new Map(lib.albums.map((a) => [a.id, a]));
    // 每个相册内按编号排序
    this.albumPhotos = new Map();
    for (const a of lib.albums) this.albumPhotos.set(a.id, []);
    for (const p of lib.photos) { const arr = this.albumPhotos.get(p.album); if (arr) arr.push(p); }
    for (const arr of this.albumPhotos.values()) arr.sort((x, y) => x.no - y.no);

    const $ = (id) => document.getElementById(id);
    this.el = {
      body: document.body,
      brandSub: $('brandSub'), btnMusic: $('btnMusic'), btnMusicLabel: $('btnMusicLabel'),
      btnPlay: $('btnPlay'), btnPlayLabel: $('btnPlayLabel'),
      panel: $('panel'), btnPanelClose: $('btnPanelClose'), btnPanelOpen: $('btnPanelOpen'),
      yearChips: $('yearChips'), albumList: $('albumList'), panelFoot: $('panelFoot'),
      watermark: $('watermark'), layoutNote: $('layoutNote'), dock: $('dock'),
      tip: $('tip'), tipBadge: $('tipBadge'), tipTitle: $('tipTitle'), tipSub: $('tipSub'),
      focus: $('focus'), card: $('card'), cardTilt: $('cardTilt'), cardMedia: $('cardMedia'),
      cardImg: $('cardImg'), cardBadge: $('cardBadge'), cardGlyph: $('cardGlyph'), cardGlyphSub: $('cardGlyphSub'),
      cardEyebrow: $('cardEyebrow'), cardTitle: $('cardTitle'), cardMeta: $('cardMeta'), cardDesc: $('cardDesc'),
      cardCount: $('cardCount'), progressBar: $('progressBar'),
      btnPrev: $('btnPrev'), btnNext: $('btnNext'), btnCardPlay: $('btnCardPlay'), btnClose: $('btnClose'),
      toast: $('toast'), loader: $('loader'), loaderBar: $('loaderBar'), loaderCount: $('loaderCount'),
    };
    this._photo = null;
    this._imgToken = 0;
    this._live = false;
    this._toastTimer = null;
    this._wmTimer = null;
    this._buildPanel();
    this._bind();
  }

  /* ------------------------- 面板 ------------------------- */
  _buildPanel() {
    const lib = this.lib;
    const years = lib.years || [];
    this.el.yearChips.innerHTML =
      `<button class="year-chip is-active" data-year="all">全部</button>` +
      years.map((y) => `<button class="year-chip" data-year="${y}">${y}</button>`).join('');

    const items = [];
    const range = years.length ? `${years[0]} — ${years[years.length - 1]}` : '';
    items.push(
      `<button class="album is-active" data-id="all">
        <span class="album__badge" style="--c:#e5b473">全</span>
        <span class="album__text"><span class="album__title">全部照片</span><span class="album__sub">${range} · ${lib.albums.length} 个合集</span></span>
        <span class="album__count">${lib.total}</span>
      </button>`
    );
    for (const al of lib.albums) {
      items.push(
        `<button class="album" data-id="${al.id}">
          <span class="album__badge" style="--c:${al.color}">${al.short}</span>
          <span class="album__text"><span class="album__title">${al.title}</span><span class="album__sub">${al.period} · 本辑 ${al.count} 张</span></span>
          <span class="album__count">${al.count}</span>
        </button>`
      );
    }
    this.el.albumList.innerHTML = items.join('');
    this.el.panelFoot.innerHTML = `<span>共 ${lib.total} 张回忆</span><span>${lib.albums.length} 个合集</span>`;
    this.el.brandSub.textContent = `${lib.total} 张照片 · ${lib.albums.length} 段回忆${range ? ' · ' + range : ''}`;
  }

  _bind() {
    this.el.albumList.addEventListener('click', (e) => {
      const btn = e.target.closest('.album');
      if (btn) this.h.onAlbum(btn.dataset.id);
    });
    this.el.yearChips.addEventListener('click', (e) => {
      const btn = e.target.closest('.year-chip');
      if (btn) this.h.onYear(btn.dataset.year);
    });
    this.el.dock.addEventListener('click', (e) => {
      const btn = e.target.closest('.dock__btn');
      if (btn) this.h.onLayout(btn.dataset.layout);
    });
    this.el.btnPanelClose.addEventListener('click', () => this.setPanelHidden(true));
    this.el.btnPanelOpen.addEventListener('click', () => this.setPanelHidden(false));
    this.el.btnPlay.addEventListener('click', () => this.h.onTogglePlay());
    this.el.btnMusic.addEventListener('click', () => this.h.onToggleMusic());
    this.el.btnClose.addEventListener('click', () => this.h.onClose());
    this.el.btnPrev.addEventListener('click', () => this.h.onStep(-1));
    this.el.btnNext.addEventListener('click', () => this.h.onStep(1));
    this.el.btnCardPlay.addEventListener('click', () => this.h.onTogglePlay());

    // 卡片照片 3D 倾斜
    const media = this.el.cardMedia;
    media.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      const r = media.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width - 0.5;
      const py = (e.clientY - r.top) / r.height - 0.5;
      media.style.transform = `rotateX(${(-py * 7).toFixed(2)}deg) rotateY(${(px * 9).toFixed(2)}deg)`;
    });
    media.addEventListener('pointerleave', () => { media.style.transform = ''; });

    // 轻提示点击穿透
    this.el.tip.addEventListener('pointerdown', (e) => e.preventDefault());
  }

  setActiveAlbum(id) {
    this.el.albumList.querySelectorAll('.album').forEach((b) => b.classList.toggle('is-active', b.dataset.id === id));
  }

  setActiveYear(y) {
    this.el.yearChips.querySelectorAll('.year-chip').forEach((b) => b.classList.toggle('is-active', b.dataset.year === y));
  }

  setPanelHidden(hidden) { this.el.body.classList.toggle('panel-hidden', hidden); }

  setActiveLayout(meta, animate = true) {
    this.el.dock.querySelectorAll('.dock__btn').forEach((b) => b.classList.toggle('is-active', b.dataset.layout === meta.id));
    const wm = this.el.watermark, note = this.el.layoutNote;
    if (!animate) { wm.textContent = meta.glyph; note.textContent = meta.note; return; }
    wm.classList.add('is-swap'); note.classList.add('is-swap');
    clearTimeout(this._wmTimer);
    this._wmTimer = setTimeout(() => {
      wm.textContent = meta.glyph; note.textContent = meta.note;
      wm.classList.remove('is-swap'); note.classList.remove('is-swap');
    }, 240);
  }

  /* ------------------------- 播放 / 配乐状态 ------------------------- */
  setPlaying(playing) {
    this.el.btnPlay.classList.toggle('is-playing', playing);
    this.el.btnCardPlay.classList.toggle('is-playing', playing);
    this.el.btnPlayLabel.textContent = playing ? '暂停回忆' : '播放回忆';
    this.el.btnPlay.title = playing ? '暂停回忆 (空格)' : '播放回忆 (空格)';
  }

  setMusic(on) {
    this.el.btnMusic.classList.toggle('is-on', on);
    this.el.btnMusic.setAttribute('aria-pressed', on ? 'true' : 'false');
    this.el.btnMusicLabel.textContent = on ? '配乐中' : '配乐';
  }

  /* ------------------------- 悬停提示 ------------------------- */
  showTip(photo, x, y) {
    const tip = this.el.tip;
    if (this._tipPhoto !== photo) {
      this._tipPhoto = photo;
      const al = this.albums.get(photo.album);
      this.el.tipBadge.textContent = al.short;
      this.el.tipBadge.style.setProperty('--c', al.color);
      this.el.tipTitle.textContent = al.title;
      this.el.tipSub.textContent = `${photo.date.replace(/-/g, '.')} · No.${pad3(photo.no)}`;
    }
    const cx = clamp(x, 140, window.innerWidth - 140);
    tip.classList.toggle('is-below', y < 130);
    tip.style.left = cx + 'px';
    tip.style.top = y + 'px';
    tip.classList.add('is-show');
  }

  hideTip() { this.el.tip.classList.remove('is-show'); this._tipPhoto = null; }

  /* ------------------------- 照片卡片 ------------------------- */
  describe(photo, al) {
    const [y, m, d] = photo.date.split('-').map(Number);
    const wd = WEEK[parseDate(photo.date).getDay()];
    const arr = this.albumPhotos.get(al.id) || [];
    const inAlbum = arr.findIndex((p) => p.no === photo.no) + 1;
    return `${y} 年 ${m} 月 ${d} 日，${wd}，${SEASON[m]}。这是《${al.title}》里的第 ${inAlbum} 张，也是整面照片墙的第 ${photo.no} 张。`;
  }

  showFocus(photo, { index, total, playing }) {
    const al = this.albums.get(photo.album);
    const el = this.el;
    this._photo = photo;
    const token = ++this._imgToken;

    el.card.style.setProperty('--c', al.color);
    el.cardBadge.textContent = `NO.${pad3(photo.no)} / ${pad3(this.lib.total)}`;
    el.cardGlyph.textContent = al.short;
    el.cardGlyphSub.textContent = photo.ym;
    el.cardEyebrow.textContent = `ELEMENT ${pad3(photo.no)} · ${photo.date.replace(/-/g, '.')}`;
    el.cardTitle.textContent = al.title;

    const wd = WEEK[parseDate(photo.date).getDay()];
    el.cardMeta.innerHTML =
      `<span>${photo.date.replace(/-/g, '.')} ${wd}</span><span class="sep"></span>` +
      `<span>${photo.name}</span><span class="sep"></span><span>${photo.w}×${photo.h}</span>`;
    el.cardDesc.textContent = this.describe(photo, al);
    el.cardCount.textContent = `${index + 1} / ${total}`;

    const ar = Math.min(1.9, Math.max(0.72, photo.w / photo.h));
    el.cardMedia.style.setProperty('--ar', String(ar));
    el.cardMedia.style.transform = '';

    // 图片淡入
    this._live = !!playing;
    el.cardMedia.classList.remove('is-live');
    el.cardImg.classList.remove('is-loaded');
    el.cardImg.onload = () => {
      if (token !== this._imgToken) return;
      el.cardImg.classList.add('is-loaded');
      if (this._live) {
        void el.cardMedia.offsetWidth;
        el.cardMedia.classList.add('is-live');
      }
    };
    el.cardImg.src = photo.preview;
    el.cardImg.alt = al.title;
    if (el.cardImg.complete && el.cardImg.naturalWidth > 0) el.cardImg.onload();

    el.focus.classList.add('is-open');
    el.focus.setAttribute('aria-hidden', 'false');
    el.body.classList.add('is-focus');
  }

  updateFocusContext(photo, index, total) {
    if (this._photo === photo) this.el.cardCount.textContent = `${index + 1} / ${total}`;
  }

  setFocusLive(playing) {
    this._live = !!playing;
    const m = this.el.cardMedia;
    if (playing) {
      if (this.el.cardImg.classList.contains('is-loaded')) {
        m.classList.remove('is-live'); void m.offsetWidth; m.classList.add('is-live');
      }
    } else {
      m.classList.remove('is-live');
    }
  }

  hideFocus() {
    this._imgToken++;
    this._live = false;
    this.el.focus.classList.remove('is-open');
    this.el.focus.setAttribute('aria-hidden', 'true');
    this.el.body.classList.remove('is-focus');
    this.el.cardMedia.classList.remove('is-live');
    this.el.cardMedia.style.transform = '';
  }

  setProgress(p) {
    this.el.progressBar.style.transform = `scaleX(${clamp(p, 0, 1).toFixed(4)})`;
  }

  /* ------------------------- 轻提示 ------------------------- */
  toast(msg, ms = 2200) {
    const t = this.el.toast;
    t.textContent = msg;
    t.classList.add('is-show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => t.classList.remove('is-show'), ms);
  }

  /* ------------------------- 加载进度 ------------------------- */
  setLoading(loaded, total) {
    const pct = total ? Math.round((loaded / total) * 100) : 0;
    this.el.loaderBar.style.width = pct + '%';
    this.el.loaderCount.textContent = `正在唤醒回忆 · ${loaded} / ${total}`;
  }

  hideLoader() {
    this.el.loader.classList.add('is-done');
    this.el.body.classList.add('is-ready');
  }
}
