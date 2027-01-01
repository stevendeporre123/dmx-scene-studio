'use strict';
const { EventEmitter } = require('node:events');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { JsonFile } = require('./store');
const { Engine } = require('./engine');
const { UserError } = require('./error');
const F = require('./fixtures');
const Aim = require('../public/aim');
const { composeScene } = require('./compose');

const OFF_NAME = 'Uit';
const newId = () => randomBytes(4).toString('hex');


/** Alle logica rond armaturen, scenes en uitvoer. Events: 'data' (config gewijzigd), 'state' (uitvoer gewijzigd)
 * en 'strips' (WLED-presets die nu getoond moeten worden). */
class Studio extends EventEmitter {
  constructor({ dataDir, artnet }) {
    super();
    this.artnet = artnet;
    this.dataDir = dataDir;
    this.wled = new Map(); // WLED-toestellen uit WLED Studio: id -> { id, name, presets, active, online }
    this.config = new JsonFile(path.join(dataDir, 'studio.json'), {
      settings: { host: '', defaultFade: 1.5, restoreOnStart: true, fps: 30 },
      profiles: F.DEFAULT_PROFILES,
      fixtures: [{ id: newId(), name: 'Spot 1', profileId: 'ibiza-par-mini-rgb3', universe: 0, address: 1 }],
      scenes: [],
      plan: { width: 10, depth: 6, height: 3, image: null, places: {}, strips: [] },
    });
    this.db.settings.fps ??= 30; // configuratie van voor 0.3.0
    this.runtime = new JsonFile(path.join(dataDir, 'runtime.json'), {
      active: null, values: {}, master: { on: true, level: 255 }, last: {}, strips: [], published: [], removed: [],
    });
    this.engine = new Engine({ fps: this.db.settings.fps, send: (u, data) => this.artnet.send(this.db.settings.host, u, data) });
    this.#configure();
    for (const f of this.db.fixtures) this.#write(f, this.defaults(f));
    const master = this.runtime.data.master;
    this.engine.setMaster(master.on ? master.level / 255 : 0);
    if (this.db.settings.restoreOnStart) this.engine.restore(this.runtime.data.values);
    else this.runtime.data.active = null;
    this.effect = null; // lopende kleurovergang: { items: [{ fixture, values, slot }], colors, fade, hold, step, timer }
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
    const pairs = [];
    for (const f of this.db.fixtures) {
      const p = this.profileOf(f);
      for (const i of F.intensityIndexes(p)) intensity.push(`${f.universe}:${f.address + i}`);
      p.channels.forEach((c, i) => {
        if (['pan', 'tilt'].includes(c.type)) {
          const fine = p.channels.findIndex((x) => x.type === `${c.type}_fine`);
          if (fine >= 0) pairs.push([f.universe, f.address + i, f.address + fine]);
        }
        if (F.SNAP_TYPES.includes(c.type)) snap.push(`${f.universe}:${f.address + i}`);
      });
    }
    const universes = [...new Set(this.db.fixtures.map((f) => f.universe))];
    for (const u of this.engine.universes.keys()) {
      if (!universes.includes(u)) this.artnet.send(this.db.settings.host, u, new Uint8Array(512));
    }
    this.engine.configure({ universes, intensity, snap, pairs });
  }

  #stateChanged() {
    // Tussenstappen van een overgang niet bewaren of naar Home Assistant sturen: dat zou de schijf en database doen vollopen.
    if (this.stepping) return this.emit('state', { step: true });
    const rt = this.runtime.data;
    rt.values = this.engine.snapshot();
    for (const f of this.db.fixtures) {
      if (!F.lightMode(this.profileOf(f))) continue;
      const light = F.readLight(this.profileOf(f), this.values(f));
      if (light.on) rt.last[f.id] = { brightness: light.brightness, color: light.color, kelvin: light.kelvin };
    }
    this.runtime.saveSoon();
    this.emit('state', { step: false });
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
    this.engine.setFps(this.db.settings.fps);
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
    this.#refreshEffect();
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
    this.#refreshEffect();
    return item;
  }

  deleteFixture(id) {
    const f = this.#find('fixtures', id);
    this.#write(f, this.values(f).map(() => 0));
    this.db.fixtures = this.db.fixtures.filter((x) => x.id !== id);
    for (const s of this.db.scenes) {
      delete s.values[id];
      delete s.aims?.[id];
    }
    delete this.db.plan.places[id];
    delete this.runtime.data.last[id];
    this.#dataChanged();
    this.#refreshEffect();
  }

  saveScene(input, id, activate = false) {
    const item = { ...input, name: input.name.trim(), id: id ?? newId() };
    if (id) this.#find('scenes', id);
    if (!item.name) throw new UserError('Geef de scene een naam', 400);
    if (item.name.toLowerCase() === OFF_NAME.toLowerCase()) throw new UserError(`"${OFF_NAME}" is gereserveerd om alles te doven`);
    this.#uniqueName('scenes', item, 'scene');
    const known = (map = {}) => Object.fromEntries(Object.entries(map).filter(([fid]) => this.db.fixtures.some((f) => f.id === fid)));
    item.values = known(item.values);
    item.aims = known(item.aims);
    item.strips ??= {};
    if (id) this.db.scenes = this.db.scenes.map((s) => (s.id === id ? item : s));
    else this.db.scenes.push(item);
    this.#dataChanged();
    if (activate || this.active === item.id) this.activateScene(item.id, 0.3);
    return item;
  }

  deleteScene(id) {
    this.#find('scenes', id);
    this.db.scenes = this.db.scenes.filter((s) => s.id !== id);
    if (this.active === id) {
      this.#stopEffect();
      this.runtime.data.active = null;
    }
    this.#dataChanged();
  }

  // ---- kleurovergangen ----
  #stopEffect() {
    clearTimeout(this.effect?.timer);
    this.effect = null;
  }

  /** Na een wijziging aan armaturen of profielen: actieve overgang opnieuw opbouwen. */
  #refreshEffect() {
    if (!this.effect) return;
    this.#stopEffect();
    if (this.db.scenes.some((s) => s.id === this.active)) this.#applyScene(this.active, 0.3);
  }

  #effectChannels() {
    const { items, colors, step, even } = this.effect;
    return items.flatMap(({ fixture, values, slot }) =>
      this.#channels(fixture, F.applyColor(this.profileOf(fixture), values, colors[(step + slot) % colors.length], even)));
  }

  #nextStep(delay) {
    const effect = this.effect;
    effect.timer = setTimeout(() => {
      effect.step = (effect.step + 1) % effect.colors.length;
      this.stepping = true;
      try {
        this.engine.set(this.#effectChannels(), effect.fade * 1000);
      } finally {
        this.stepping = false;
      }
      this.#nextStep((effect.fade + effect.hold) * 1000);
    }, delay);
  }

  /** Toont waarden per armatuur, met eventueel een doorlopende kleurovergang erbovenop. */
  #show(sceneValues, effect, fadeMs, aims = {}) {
    this.#stopEffect();
    const channels = [];
    const items = [];
    for (const f of this.db.fixtures) {
      const stored = sceneValues[f.id];
      if (!stored) continue; // dit armatuur hoort niet bij de scene en blijft zoals het is
      let values = this.defaults(f).map((d, i) => stored[i] ?? d);
      // Het punt opnieuw uitrekenen: zo blijft de scene kloppen als de head verhangen of gekalibreerd is.
      if (aims[f.id]) values = this.aimed(f, values, aims[f.id]) ?? values;
      if (effect && F.applyColor(this.profileOf(f), values, effect.colors[0])) {
        items.push({ fixture: f, values, slot: effect.spread ? items.length : 0 });
      } else channels.push(...this.#channels(f, values));
    }
    if (items.length) {
      this.effect = { items, colors: effect.colors, fade: effect.fade, hold: effect.hold, even: effect.even ?? true, step: 0 };
      channels.push(...this.#effectChannels());
      this.#nextStep(fadeMs + effect.hold * 1000);
    }
    this.engine.set(channels, fadeMs);
  }

  /** Voorbeeld van een nog niet bewaarde scene. */
  preview({ values, effect }) {
    this.#setActive(null);
    this.#show(values, effect, 200);
  }

  // ---- plattegrond ----
  savePlan(room) {
    Object.assign(this.db.plan, room);
    this.#dataChanged();
    return this.db.plan;
  }

  /** place = null haalt het armatuur van het plan. */
  setPlace(id, place) {
    this.#find('fixtures', id);
    if (place) this.db.plan.places[id] = place;
    else delete this.db.plan.places[id];
    this.#dataChanged();
  }

  saveStrip(input, id) {
    const { strips } = this.db.plan;
    const item = { ...input, name: input.name.trim(), id: id ?? newId() };
    const at = strips.findIndex((s) => s.id === id);
    if (id && at < 0) throw new UserError('Niet gevonden', 404);
    if (strips.some((s) => s.id !== item.id && s.name.toLowerCase() === item.name.toLowerCase())) {
      throw new UserError(`Er bestaat al een ledstrip met de naam "${item.name}"`);
    }
    if (id) strips[at] = item;
    else strips.push(item);
    this.#dataChanged();
    return item;
  }

  deleteStrip(id) {
    if (!this.db.plan.strips.some((s) => s.id === id)) throw new UserError('Niet gevonden', 404);
    this.db.plan.strips = this.db.plan.strips.filter((s) => s.id !== id);
    this.#dataChanged();
  }

  get imageFile() { return path.join(this.dataDir, 'plattegrond'); }

  saveImage(type, body) {
    fs.writeFileSync(this.imageFile, body);
    this.db.plan.image = { type, rev: newId() };
    this.#dataChanged();
  }

  deleteImage() {
    fs.rmSync(this.imageFile, { force: true });
    this.db.plan.image = null;
    this.#dataChanged();
  }

  /** Kanaalwaarden die op een punt richten; null = geen moving head, of niet op het plan gezet. */
  aimed(fixture, values, target, short = true) {
    const place = this.db.plan.places[fixture.id];
    const profile = this.profileOf(fixture);
    return place && Aim.canAim(profile) ? Aim.aim(profile, place, values, target, short) : null;
  }

  /** { toestel: presetnaam } tonen via WLED Studio. */
  showStrips(strips) {
    if (!Object.keys(strips).length) return;
    const lit = new Set(this.runtime.data.strips);
    for (const [id, preset] of Object.entries(strips)) preset === OFF_NAME ? lit.delete(id) : lit.add(id);
    this.runtime.data.strips = [...lit];
    this.runtime.saveSoon();
    this.emit('strips', strips);
  }

  /** Bewaart een scene die in gewone taal beschreven is: namen, kleuren en punten in plaats van kanaalwaarden. */
  saveNamedScene(spec) {
    const scene = composeScene(this, spec);
    const old = this.db.scenes.find((s) => s.name.toLowerCase() === scene.name.toLowerCase());
    return this.saveScene({ ...scene, icon: scene.icon ?? old?.icon ?? 'mdi:spotlight-beam' }, old?.id, spec.show === true);
  }

  // ---- uitvoer ----
  #setActive(id) {
    this.runtime.data.active = id;
  }

  activateScene(id, fade) {
    this.#applyScene(id, fade);
    this.showStrips(this.#find('scenes', id).strips ?? {});
  }

  /** Enkel de DMX-kant; ledstrips lopen zelf door, ook na een herstart van deze app. */
  #applyScene(id, fade) {
    const scene = this.#find('scenes', id);
    this.#setActive(id);
    const ms = (fade ?? scene.fade ?? this.db.settings.defaultFade) * 1000;
    if (!this.master.on) this.setMaster({ on: true }, fade);
    this.#show(scene.values, scene.effect, ms, scene.aims);
  }

  allOff(fade = this.db.settings.defaultFade) {
    this.#stopEffect();
    this.#setActive('off');
    this.engine.set(this.db.fixtures.flatMap((f) => {
      // Een moving head blijft gericht staan in plaats van zichtbaar weg te draaien tijdens het doven.
      const now = this.values(f);
      const keep = (i) => F.POSITION_TYPES.includes(this.profileOf(f).channels[i].type);
      return this.#channels(f, this.defaults(f).map((d, i) => (keep(i) ? now[i] : d)));
    }), fade * 1000);
    this.showStrips(Object.fromEntries(this.runtime.data.strips.map((d) => [d, OFF_NAME])));
  }

  setLight(id, cmd, fade = 0) {
    const f = this.#find('fixtures', id);
    const p = this.profileOf(f);
    if (!F.lightMode(p)) throw new UserError('Dit armatuur heeft geen lichtkanalen');
    this.#setActive(null);
    if (this.effect) {
      this.effect.items = this.effect.items.filter((x) => x.fixture.id !== id);
      if (!this.effect.items.length) this.#stopEffect();
    }
    this.#write(f, F.applyLight(p, this.values(f), cmd, this.runtime.data.last[id]), fade * 1000);
  }

  lamps() {
    return this.db.fixtures.filter((f) => F.lightMode(this.profileOf(f)));
  }

  /** Zet alle lampen gelijk: zelfde kleur en helderheid. */
  setAllLights(cmd, fade = 0) {
    // Eerst één gezamenlijk vertrekpunt bepalen, zodat "aan" of "dimmen" ook alle kleuren gelijk trekt.
    const now = this.allLightsState();
    const same = { ...cmd };
    if (cmd.on !== false && cmd.brightness !== 0) {
      const last = this.lamps().map((f) => this.runtime.data.last[f.id]).find((x) => x?.color) ?? {};
      const { r, g, b } = now.color ?? last.color ?? { r: 255, g: 255, b: 255 };
      same.brightness ??= now.on ? now.brightness : last.brightness ?? 255;
      same.color ??= { r, g, b };
    }
    for (const f of this.lamps()) {
      const rgbw = F.lightMode(this.profileOf(f)) === 'rgbw';
      this.setLight(f.id, same.color && rgbw ? { ...same, color: { w: 0, ...same.color } } : same, fade);
    }
  }

  allLightsState() {
    const states = this.lamps().map((f) => this.lightState(f));
    const lit = states.filter((s) => s.on);
    const color = (lit.find((s) => s.color) ?? {}).color;
    return {
      on: lit.length > 0,
      brightness: Math.max(0, ...lit.map((s) => s.brightness)),
      color: color && { r: color.r, g: color.g, b: color.b },
    };
  }

  setMaster({ on, level }, fade = 0.3) {
    const m = this.master;
    if (level !== undefined && level > 0) m.level = level;
    m.on = on ?? (level !== undefined ? level > 0 : m.on);
    this.engine.setMaster(m.on ? m.level / 255 : 0, fade * 1000);
  }

  setRaw(channels) {
    this.#stopEffect();
    this.#setActive(null);
    this.engine.set(channels, 0);
  }

  snapshot() {
    return { active: this.active, values: this.engine.snapshot() };
  }

  restore({ active, values }) {
    this.#stopEffect();
    const scene = this.db.scenes.find((s) => s.id === active);
    this.#setActive(scene || active === 'off' ? active : null);
    this.engine.restore(values, 300);
    if (scene?.effect) this.#applyScene(scene.id, 0.3);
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

  start() {
    this.engine.start();
    if (this.db.scenes.find((s) => s.id === this.active)?.effect) this.#applyScene(this.active, 0.3);
  }

  stop() {
    this.#stopEffect();
    this.engine.stop();
    this.runtime.flush();
  }
}

module.exports = { Studio, UserError, OFF_NAME };
