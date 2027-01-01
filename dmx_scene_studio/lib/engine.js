'use strict';
const { EventEmitter } = require('node:events');

/** Houdt alle DMX-kanalen bij, rekent fades uit en stuurt frames naar `send(universe, data)`. */
class Engine extends EventEmitter {
  constructor({ send, fps = 30, now = () => performance.now() }) {
    super();
    this.send = send;
    this.now = now;
    this.fps = fps;
    this.universes = new Map(); // universe -> { cur, target, fades: Map(index -> fade), out }
    this.intensity = new Set(); // "universe:adres" van kanalen die de master volgen
    this.snap = new Set(); // kanalen die niet mogen faden (gobo, modus, ...)
    this.pairs = []; // [universe, adres, adres van het fijne kanaal] voor 16-bit pan en tilt
    this.master = { cur: 1, target: 1, fade: null };
  }

  start() {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 1000 / this.fps);
  }

  setFps(fps) {
    if (fps === this.fps) return;
    this.fps = fps;
    if (this.timer) this.start();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  #universe(u) {
    let s = this.universes.get(u);
    if (!s) {
      s = { cur: new Float64Array(512), target: new Uint8Array(512), fades: new Map(), out: new Uint8Array(512) };
      this.universes.set(u, s);
    }
    return s;
  }

  /** Legt vast welke universes en kanalen gebruikt worden. */
  configure({ universes, intensity, snap, pairs = [] }) {
    this.pairs = pairs;
    this.intensity = new Set(intensity);
    this.snap = new Set(snap);
    for (const u of universes) this.#universe(u);
    for (const u of this.universes.keys()) if (!universes.includes(u)) this.universes.delete(u);
  }

  /** channels: [[universe, adres 1-512, waarde 0-255], ...] */
  set(channels, fadeMs = 0) {
    const t = this.now();
    for (const [u, addr, value] of channels) {
      const s = this.#universe(u);
      const i = addr - 1;
      const v = Math.max(0, Math.min(255, Math.round(value)));
      s.target[i] = v;
      if (fadeMs > 0 && s.cur[i] !== v && !this.snap.has(`${u}:${addr}`)) {
        s.fades.set(i, { from: s.cur[i], start: t, ms: fadeMs });
      } else {
        s.fades.delete(i);
        s.cur[i] = v;
      }
    }
    this.emit('change');
  }

  setMaster(level, fadeMs = 0) {
    const v = Math.max(0, Math.min(1, level));
    this.master.target = v;
    if (fadeMs > 0) this.master.fade = { from: this.master.cur, start: this.now(), ms: fadeMs };
    else {
      this.master.cur = v;
      this.master.fade = null;
    }
    this.emit('change');
  }

  /** Eindwaarde (na de fade) van een kanaal. */
  target(u, addr) {
    return this.universes.get(u)?.target[addr - 1] ?? 0;
  }

  /** Eindwaarden van alles, als { universe: [512 waarden] }. */
  snapshot() {
    return Object.fromEntries([...this.universes].map(([u, s]) => [u, Array.from(s.target)]));
  }

  restore(snapshot, fadeMs = 0) {
    const channels = [];
    for (const [u, values] of Object.entries(snapshot)) {
      if (!this.universes.has(Number(u))) continue;
      values.forEach((v, i) => channels.push([Number(u), i + 1, v]));
    }
    this.set(channels, fadeMs);
  }

  tick() {
    const t = this.now();
    const m = this.master;
    if (m.fade) {
      const p = Math.min(1, (t - m.fade.start) / m.fade.ms);
      m.cur = m.fade.from + (m.target - m.fade.from) * p;
      if (p >= 1) m.fade = null;
    }
    for (const [u, s] of this.universes) {
      for (const [i, f] of s.fades) {
        const p = Math.min(1, (t - f.start) / f.ms);
        s.cur[i] = f.from + (s.target[i] - f.from) * p;
        if (p >= 1) s.fades.delete(i);
      }
      for (let i = 0; i < 512; i++) {
        const scale = m.cur !== 1 && this.intensity.has(`${u}:${i + 1}`) ? m.cur : 1;
        s.out[i] = Math.round(s.cur[i] * scale);
      }
      // Beide helften faden lineair, dus hun som ook: pas daarna opsplitsen, anders hapert de beweging.
      for (const [pu, coarse, fine] of this.pairs) {
        if (pu !== u) continue;
        const v = Math.round(s.cur[coarse - 1] * 256 + s.cur[fine - 1]);
        s.out[coarse - 1] = v >> 8;
        s.out[fine - 1] = v & 255;
      }
      // Altijd sturen, ook zonder wijziging: spots gaan haperen als het DMX-signaal onregelmatig binnenkomt.
      this.send(u, s.out);
    }
  }
}

module.exports = { Engine };
