'use strict';
const { EventEmitter } = require('node:events');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { JsonFile } = require('./store');
const { Engine } = require('./engine');
const F = require('./fixtures');

const OFF_NAME = 'Uit';
const newId = () => randomBytes(4).toString('hex');

class UserError extends Error {
  constructor(message, statusCode = 409) {
    super(message);
    this.statusCode = statusCode;
  }
}

/** Alle logica rond armaturen, scenes en uitvoer. Events: 'data' (config gewijzigd) en 'state' (uitvoer gewijzigd). */
class Studio extends EventEmitter {
  constructor({ dataDir, artnet, fps }) {
    super();
    this.artnet = artnet;
    this.config = new JsonFile(path.join(dataDir, 'studio.json'), {
      settings: { host: '', defaultFade: 1.5, restoreOnStart: true },
      profiles: F.DEFAULT_PROFILES,
      fixtures: [{ id: newId(), name: 'Spot 1', profileId: 'ibiza-par-mini-rgb3', universe: 0, address: 1 }],
      scenes: [],
    });
    this.runtime = new JsonFile(path.join(dataDir, 'runtime.json'), {
      active: null, values: {}, master: { on: true, level: 255 }, last: {}, published: [], removed: [],
    });
    this.engine = new Engine({ fps, send: (u, data) => this.artnet.send(this.db.settings.host, u, data) });
    this.#configure();
    for (const f of this.db.fixtures) this.#write(f, this.defaults(f));
    const master = this.runtime.data.master;
    this.engine.setMaster(master.on ? master.level / 255 : 0);
    if (this.db.settings.restoreOnStart) this.engine.restore(this.runtime.data.values);
    else this.runtime.data.active = null;
    this.engine.on('change', () => this.#stateChanged());
  }

  get db() { return this.config.data; }
  get active() { return this.runtime.data.active; }
  get master() { return this.runtime.data.master; }

  // ---- hulpjes ----
  profile(id) { return this.db.profiles.find((p) => p.id === id); }
  profileOf(fixture) { return this.profile(fixture.profileId); }
  defaults(fixture) { return this.profileOf(fixture).channels.map((c) => c.default); }
  values(fixture) {
    return this.profileOf(fixture).channels.map((_, i) => this.engine.target(fixture.universe, fixture.address + i));
  }

  #find(kind, id) {
    const item = this.db[kind].find((x) => x.id === id);
    if (!item) throw new UserError('Niet gevonden', 404);
    return item;
  }

  #channels(fixture, values) {
    return values.map((v, i) => [fixture.universe, fixture.address + i, v]);
  }

  #write(fixture, values, fadeMs = 0) {
    this.engine.set(this.#channels(fixture, values), fadeMs);
  }

  #configure() {
    const intensity = [];
    const snap = [];
    for (const f of this.db.fixtures) {
      const p = this.profileOf(f);
      for (const i of F.intensityIndexes(p)) intensity.push(`${f.universe}:${f.address + i}`);
      p.channels.forEach((c, i) => {
        if (F.SNAP_TYPES.includes(c.type)) snap.push(`${f.universe}:${f.address + i}`);
      });
    }
    const universes = [...new Set(this.db.fixtures.map((f) => f.universe))];
    for (const u of this.engine.universes.keys()) {
      if (!universes.includes(u)) this.artnet.send(this.db.settings.host, u, new Uint8Array(512));
    }
    this.engine.configure({ universes, intensity, snap });
  }

  #stateChanged() {
    const rt = this.runtime.data;
    rt.values = this.engine.snapshot();
    for (const f of this.db.fixtures) {
      if (!F.lightMode(this.profileOf(f))) continue;
      const light = F.readLight(this.profileOf(f), this.values(f));
      if (light.on) rt.last[f.id] = { brightness: light.brightness, color: light.color, kelvin: light.kelvin };
    }
    this.runtime.saveSoon();
    this.emit('state');
  }

  #dataChanged() {
    this.config.save();
    this.#configure();
    this.emit('data');
    this.#stateChanged();
  }

  #uniqueName(kind, item, label) {
    const clash = this.db[kind].some((x) => x.id !== item.id && x.name.toLowerCase() === item.name.toLowerCase());
    if (clash) throw new UserError(`Er bestaat al een ${label} met de naam "${item.name}"`);
  }

  /** Controleert dat armaturen binnen 512 kanalen passen en elkaar niet overlappen. */
  #checkPatch(fixtures, profiles = this.db.profiles) {
    const taken = new Map();
    for (const f of fixtures) {
      const count = profiles.find((p) => p.id === f.profileId).channels.length;
      if (f.address + count - 1 > 512) throw new UserError(`"${f.name}" past niet: kanaal ${f.address + count - 1} is hoger dan 512`);
      for (let a = f.address; a < f.address + count; a++) {
        const key = `${f.universe}:${a}`;
        if (taken.has(key)) throw new UserError(`"${f.name}" overlapt met "${taken.get(key)}" op kanaal ${a} van universe ${f.universe}`);
        taken.set(key, f.name);
      }
    }
  }

  // ---- beheer ----
  saveSettings(settings) {
    Object.assign(this.db.settings, settings);
    this.#dataChanged();
    return this.db.settings;
  }

  saveProfile(input, id) {
    const item = { ...input, id: id ?? newId() };
    if (id) this.#find('profiles', id);
    this.#uniqueName('profiles', item, 'profiel');
    const profiles = id ? this.db.profiles.map((p) => (p.id === id ? item : p)) : [...this.db.profiles, item];
    this.#checkPatch(this.db.fixtures, profiles);
    const users = this.db.fixtures.filter((f) => f.profileId === item.id).map((f) => [f, this.values(f)]);
    for (const [f, values] of users) this.#write(f, values.map(() => 0));
    this.db.profiles = profiles;
    this.#dataChanged();
    for (const [f, values] of users) this.#write(f, this.defaults(f).map((d, i) => values[i] ?? d));
    return item;
  }

  deleteProfile(id) {
    this.#find('profiles', id);
    const user = this.db.fixtures.find((f) => f.profileId === id);
    if (user) throw new UserError(`Dit profiel is in gebruik door "${user.name}"`);
    this.db.profiles = this.db.profiles.filter((p) => p.id !== id);
    this.#dataChanged();
  }

  saveFixture(input, id) {
    const old = id ? this.#find('fixtures', id) : null;
    const item = { ...input, id: id ?? newId() };
    if (!this.profile(item.profileId)) throw new UserError('Onbekend profiel', 400);
    this.#uniqueName('fixtures', item, 'armatuur');
    const fixtures = old ? this.db.fixtures.map((f) => (f.id === id ? item : f)) : [...this.db.fixtures, item];
    this.#checkPatch(fixtures);
    const keep = old && old.profileId === item.profileId;
    const values = keep ? this.values(old) : this.defaults(item);
    if (old) this.#write(old, this.values(old).map(() => 0));
    this.db.fixtures = fixtures;
    this.#dataChanged();
    this.#write(item, values);
    return item;
  }

  deleteFixture(id) {
    const f = this.#find('fixtures', id);
    this.#write(f, this.values(f).map(() => 0));
    this.db.fixtures = this.db.fixtures.filter((x) => x.id !== id);
    for (const s of this.db.scenes) delete s.values[id];
    delete this.runtime.data.last[id];
    this.#dataChanged();
  }

  saveScene(input, id, activate = false) {
    const item = { ...input, name: input.name.trim(), id: id ?? newId() };
    if (id) this.#find('scenes', id);
    if (!item.name) throw new UserError('Geef de scene een naam', 400);
    if (item.name.toLowerCase() === OFF_NAME.toLowerCase()) throw new UserError(`"${OFF_NAME}" is gereserveerd om alles te doven`);
    this.#uniqueName('scenes', item, 'scene');
    item.values = Object.fromEntries(Object.entries(item.values).filter(([fid]) => this.db.fixtures.some((f) => f.id === fid)));
    if (id) this.db.scenes = this.db.scenes.map((s) => (s.id === id ? item : s));
    else this.db.scenes.push(item);
    this.#dataChanged();
    if (activate || this.active === item.id) this.activateScene(item.id, 0.3);
    return item;
  }

  deleteScene(id) {
    this.#find('scenes', id);
    this.db.scenes = this.db.scenes.filter((s) => s.id !== id);
    if (this.active === id) this.runtime.data.active = null;
    this.#dataChanged();
  }

  // ---- uitvoer ----
  #setActive(id) {
    this.runtime.data.active = id;
  }

  activateScene(id, fade) {
    const scene = this.#find('scenes', id);
    const channels = [];
    for (const f of this.db.fixtures) {
      const stored = scene.values[f.id];
      if (!stored) continue; // dit armatuur hoort niet bij de scene en blijft zoals het is
      channels.push(...this.#channels(f, this.defaults(f).map((d, i) => stored[i] ?? d)));
    }
    this.#setActive(id);
    const ms = (fade ?? scene.fade ?? this.db.settings.defaultFade) * 1000;
    if (!this.master.on) this.setMaster({ on: true }, fade);
    this.engine.set(channels, ms);
  }

  allOff(fade = this.db.settings.defaultFade) {
    this.#setActive('off');
    this.engine.set(this.db.fixtures.flatMap((f) => this.#channels(f, this.defaults(f))), fade * 1000);
  }

  setLight(id, cmd, fade = 0) {
    const f = this.#find('fixtures', id);
    const p = this.profileOf(f);
    if (!F.lightMode(p)) throw new UserError('Dit armatuur heeft geen lichtkanalen');
    this.#setActive(null);
    this.#write(f, F.applyLight(p, this.values(f), cmd, this.runtime.data.last[id]), fade * 1000);
  }

  setMaster({ on, level }, fade = 0.3) {
    const m = this.master;
    if (level !== undefined && level > 0) m.level = level;
    m.on = on ?? (level !== undefined ? level > 0 : m.on);
    this.engine.setMaster(m.on ? m.level / 255 : 0, fade * 1000);
  }

  setRaw(channels) {
    this.#setActive(null);
    this.engine.set(channels, 0);
  }

  snapshot() {
    return { active: this.active, values: this.engine.snapshot() };
  }

  restore({ active, values }) {
    this.#setActive(this.db.scenes.some((s) => s.id === active) || active === 'off' ? active : null);
    this.engine.restore(values, 300);
  }

  lightState(fixture) {
    const p = this.profileOf(fixture);
    return F.lightMode(p) ? F.readLight(p, this.values(fixture)) : null;
  }

  state() {
    return {
      active: this.active,
      master: this.master,
      values: Object.fromEntries(this.db.fixtures.map((f) => [f.id, this.values(f)])),
    };
  }

  start() { this.engine.start(); }

  stop() {
    this.engine.stop();
    this.runtime.flush();
  }
}

module.exports = { Studio, UserError, OFF_NAME };
