// Виртуальный список: в документе только видимые строки и небольшой запас вокруг.
// Высоты строк разные, поэтому невидимые оцениваются по длине текста, а показанные измеряются.
const OVER = 700, GAP = 8;

export class VirtualList {
  /** box — контейнер строк, scroller — то, что прокручивается, make(item) → элемент */
  constructor(box, scroller, make) {
    Object.assign(this, { box, scroller, make, items: [], tops: [0], known: new Map(), at: new Map(), els: new Map() });
    scroller.addEventListener('scroll', () => { this.raf ??= requestAnimationFrame(() => { this.raf = null; this.draw(); }); }, { passive: true });
    new ResizeObserver(() => { if (box.clientWidth && box.clientWidth !== this.w) { this.known.clear(); this.layout(); this.draw(); } }).observe(box);
  }
  set(items) {
    this.items = items; this.at = new Map(items.map((x, i) => [x.id, i]));
    for (const el of this.els.values()) el.remove(); this.els.clear();
    this.layout(); this.draw();
  }
  guess(x) { return 36 + 24 * Math.max(1, Math.ceil(((x.text || '').length * 8.3) / Math.max(120, this.w - 64))); }
  layout() {
    this.w = this.box.clientWidth || this.w || 360;
    const t = this.tops = new Float64Array(this.items.length + 1);
    this.items.forEach((x, i) => { t[i + 1] = t[i] + (this.known.get(x.id) ?? this.guess(x)) + GAP; });
    this.box.style.height = t[this.items.length] + 'px';
  }
  index(y) { let a = 0, b = this.items.length; while (a < b) { const m = (a + b) >> 1; if (this.tops[m + 1] < y) a = m + 1; else b = m; } return a; }

  draw() {
    const view = this.scroller.clientHeight; if (!view || !this.items.length) return;
    for (let pass = 0; pass < 3; pass++) {
      const y = this.scroller.scrollTop - this.box.offsetTop, i0 = this.index(y - OVER), i1 = Math.min(this.items.length, this.index(y + view + OVER) + 1);
      const need = new Set(); for (let i = i0; i < i1; i++) need.add(this.items[i].id);
      for (const [id, el] of this.els) if (!need.has(id)) { el.remove(); this.els.delete(id); }
      const fresh = [];
      for (let i = i0; i < i1; i++) {
        const x = this.items[i]; let el = this.els.get(x.id);
        if (!el) { el = this.make(x); this.els.set(x.id, el); this.box.append(el); if (!this.known.has(x.id)) fresh.push(i); }
        el.style.transform = `translateY(${this.tops[i]}px)`;
      }
      if (!fresh.length) return;
      // Измерили новые строки: если те, что выше экрана, оказались другой высоты, картинка не должна прыгнуть.
      const first = Math.min(this.index(Math.max(0, y)), this.items.length - 1), was = this.tops[first];
      for (const i of fresh) this.known.set(this.items[i].id, this.els.get(this.items[i].id).offsetHeight);
      this.layout();
      const d = this.tops[first] - was; if (Math.abs(d) > 0.5 && y > 0) this.scroller.scrollTop += d;
    }
  }
  /** Перерисовать одну строку, если она на экране */
  refresh(x) {
    this.known.delete(x.id); const el = this.els.get(x.id);
    if (el) { el.remove(); this.els.delete(x.id); }
    this.layout(); this.draw();
  }
  /** Какая строка вверху экрана: высоты строк уточняются на ходу, поэтому место помним по реплике, а не в пикселях */
  anchor() { const y = this.scroller.scrollTop - this.box.offsetTop; if (y < 0 || !this.items.length) return null; const i = Math.min(this.index(y), this.items.length - 1); return [this.items[i].id, Math.round(y - this.tops[i])]; }
  toAnchor([id, d]) { const i = this.at.get(id); if (i != null) for (let k = 0; k < 2; k++) { this.scroller.scrollTop = this.box.offsetTop + this.tops[i] + d; this.draw(); } }
  show(id) {
    const i = this.at.get(id); if (i == null) return;
    const v = this.scroller.clientHeight;
    for (let k = 0; k < 2; k++) { this.scroller.scrollTop = this.box.offsetTop + this.tops[i] - v / 2 + 40; this.draw(); }
  }
}
