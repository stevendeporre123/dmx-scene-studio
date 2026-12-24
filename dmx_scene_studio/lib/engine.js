'use strict';
const { EventEmitter } = require('node:events');

const KEEPALIVE_MS = 1000; // Art-Net-nodes verwachten minstens elke 4 s een pakket

/** Houdt alle DMX-kanalen bij, rekent fades uit en stuurt frames naar `send(universe, data)`. */
class Engine extends EventEmitter {
  constructor({ send, fps = 40, now = () => performance.now() }) {
    super();
    this.send = send;
    this.now = now;
    this.interval = 1000 / fps;
    this.universes = new Map(); // universe -> { cur, target, fades: Map(index -> fade), out, sentAt }
    this.intensity = new Set(); // "universe:adres" van kanalen die de master volgen
    this.snap = new Set(); // kanalen die niet mogen faden (gobo, modus, ...)
    this.master = { cur: 1, target: 1, fade: null };
  }

  start() {
    this.timer = setInterval(() => this.tick(), this.interval);
  }

  stop() {
    clearInterval(this.timer);
  }

  #universe(u) {
    let s = this.universes.get(u);
    if (!s) {
      s = { cur: new Float64Array(512), target: new Uint8Array(512), fades: new Map(), out: new Uint8Array(512), sentAt: -Infinity };
      this.universes.set(u, s);
    }
    return s;
  }

  /** Legt vast welke universes en kanalen gebruikt worden. */
  configure({ universes, intensity, snap }) {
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
      let changed = false;
      for (let i = 0; i < 512; i++) {
        const scale = m.cur !== 1 && this.intensity.has(`${u}:${i + 1}`) ? m.cur : 1;
        const v = Math.round(s.cur[i] * scale);
        if (v !== s.out[i]) {
          s.out[i] = v;
          changed = true;
        }
      }
      if (changed || t - s.sentAt >= KEEPALIVE_MS) {
        this.send(u, s.out);
        s.sentAt = t;
      }
    }
  }
}

module.exports = { Engine };
