'use strict';
const mqtt = require('mqtt');
const F = require('./fixtures');
const { OFF_NAME } = require('./studio');

const BASE = 'dmx_studio';
const DISCOVERY = 'homeassistant';
const AVAILABILITY = `${BASE}/status`;

const slug = (s) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'naamloos';

/** Maakt scenes en armaturen als entiteiten beschikbaar in Home Assistant (MQTT discovery). */
class HaMqtt {
  constructor(studio, options, version, log = console) {
    this.studio = studio;
    this.version = version;
    this.log = log;
    this.connected = false;
    this.error = null;
    this.onStatus = () => {};
    this.sent = new Map(); // laatst gestuurde toestanden
    this.client = mqtt.connect(options.url, {
      username: options.username || undefined,
      password: options.password || undefined,
      clientId: `${BASE}_${Math.random().toString(16).slice(2, 10)}`,
      will: { topic: AVAILABILITY, payload: 'offline', retain: true, qos: 1 },
    });
    this.client.on('connect', () => this.#onConnect());
    this.client.on('close', () => this.#setStatus(false));
    this.client.on('error', (err) => {
      if (this.error !== err.message) this.log.error(`MQTT: ${err.message}`);
      this.#setStatus(false, err.message);
    });
    this.client.on('message', (topic, payload) => {
      try {
        this.#onMessage(topic, payload.toString());
      } catch (err) {
        this.log.warn(`MQTT-commando op ${topic} genegeerd: ${err.message}`);
      }
    });
    studio.on('data', () => this.publishAll());
    studio.on('state', ({ step }) => step || this.publishState());
  }

  #setStatus(connected, error = this.error) {
    const next = connected ? null : error;
    if (this.connected === connected && this.error === next) return;
    this.connected = connected;
    this.error = next;
    this.onStatus();
  }

  #onConnect() {
    this.log.info('Verbonden met MQTT');
    this.#setStatus(true, null);
    this.client.subscribe([`${BASE}/+/set`, `${BASE}/+/+/set`, `${DISCOVERY}/status`, AVAILABILITY], { qos: 1 });
    this.publishAll();
    this.client.publish(AVAILABILITY, 'online', { retain: true, qos: 1 });
  }

  #onMessage(topic, payload) {
    if (topic === `${DISCOVERY}/status`) {
      if (payload === 'online') this.publishAll();
      return;
    }
    if (topic === AVAILABILITY) {
      // De broker kan het "offline"-bericht van een vorige, verbroken verbinding nog nasturen.
      if (payload === 'offline' && !this.stopping) this.client.publish(AVAILABILITY, 'online', { retain: true, qos: 1 });
      return;
    }
    const [, kind, id] = topic.split('/');
    if (kind === 'scene') return this.studio.activateScene(id);
    if (kind === 'active') {
      if (payload === OFF_NAME) return this.studio.allOff();
      const scene = this.studio.db.scenes.find((s) => s.name === payload);
      if (!scene) throw new Error(`onbekende scene "${payload}"`);
      return this.studio.activateScene(scene.id);
    }
    const msg = JSON.parse(payload);
    const on = msg.state === undefined ? undefined : msg.state === 'ON';
    if (kind === 'master') return this.studio.setMaster({ on, level: msg.brightness }, msg.transition);
    if (kind === 'light') {
      const cmd = { on, brightness: msg.brightness, color: msg.color, kelvin: msg.color_temp };
      if (id === 'all') this.studio.setAllLights(cmd, msg.transition);
      else this.studio.setLight(id, cmd, msg.transition);
    }
  }

  #allMode() {
    const color = this.studio.lamps().some((f) => F.lightMode(this.studio.profileOf(f)).startsWith('rgb'));
    return color ? 'rgb' : 'brightness';
  }

  #entities() {
    const { fixtures, scenes } = this.studio.db;
    const list = [
      ['light', 'master', {
        name: 'Master', icon: 'mdi:tune-vertical', schema: 'json', brightness: true, supported_color_modes: ['brightness'],
        command_topic: `${BASE}/master/set`, state_topic: `${BASE}/master/state`,
      }],
      ['select', 'active', {
        name: 'Actieve scene', icon: 'mdi:palette-swatch', options: [OFF_NAME, ...scenes.map((s) => s.name)],
        command_topic: `${BASE}/active/set`, state_topic: `${BASE}/active/state`,
      }],
    ];
    if (this.studio.lamps().length > 1) {
      list.push(['light', 'light_all', {
        name: 'Alle spots', icon: 'mdi:spotlight-beam', schema: 'json', brightness: true, supported_color_modes: [this.#allMode()],
        command_topic: `${BASE}/light/all/set`, state_topic: `${BASE}/light/all/state`,
      }]);
    }
    for (const s of scenes) {
      list.push(['scene', `scene_${s.id}`, {
        name: s.name, icon: s.icon || 'mdi:spotlight-beam', payload_on: 'ON', command_topic: `${BASE}/scene/${s.id}/set`,
      }]);
    }
    for (const f of fixtures) {
      const mode = F.lightMode(this.studio.profileOf(f));
      if (!mode) continue;
      const temp = mode === 'color_temp' ? { color_temp_kelvin: true, min_kelvin: F.MIN_K, max_kelvin: F.MAX_K } : {};
      list.push(['light', `light_${f.id}`, {
        name: f.name, icon: 'mdi:spotlight', schema: 'json', brightness: true, supported_color_modes: [mode], ...temp,
        command_topic: `${BASE}/light/${f.id}/set`, state_topic: `${BASE}/light/${f.id}/state`,
      }]);
    }
    return list.map(([domain, key, cfg]) => ({
      topic: `${DISCOVERY}/${domain}/${BASE}/${key}/config`,
      config: {
        ...cfg,
        unique_id: `${BASE}_${key}`,
        default_entity_id: `${domain}.dmx_${slug(cfg.name)}`,
        availability_topic: AVAILABILITY,
        device: { identifiers: [BASE], name: 'DMX Studio', manufacturer: 'DMX Scene Studio', model: 'Art-Net', sw_version: this.version },
        origin: { name: 'DMX Scene Studio', sw_version: this.version },
      },
    }));
  }

  publishAll() {
    if (!this.connected) return;
    const entities = this.#entities();
    const topics = entities.map((e) => e.topic);
    const runtime = this.studio.runtime;
    // Verwijderde entiteiten telkens opnieuw wissen: Home Assistant of de broker kan bij het verwijderen offline geweest zijn.
    const removed = [...new Set([...runtime.data.removed, ...runtime.data.published])].filter((t) => !topics.includes(t)).slice(-200);
    for (const old of removed) this.client.publish(old, '', { retain: true, qos: 1 });
    runtime.data.removed = removed;
    for (const e of entities) this.client.publish(e.topic, JSON.stringify(e.config), { retain: true, qos: 1 });
    runtime.data.published = topics;
    runtime.saveSoon();
    this.sent.clear();
    this.publishState();
  }

  publishState() {
    if (!this.connected) return;
    const { active, master, db } = this.studio;
    const put = (topic, payload) => {
      if (this.sent.get(topic) === payload) return;
      this.sent.set(topic, payload);
      this.client.publish(topic, payload, { retain: true });
    };
    put(`${BASE}/active/state`, active === 'off' ? OFF_NAME : db.scenes.find((s) => s.id === active)?.name ?? 'None');
    put(`${BASE}/master/state`, JSON.stringify({ state: master.on ? 'ON' : 'OFF', brightness: master.level, color_mode: 'brightness' }));
    const lights = this.studio.lamps().map((f) => [f.id, F.lightMode(this.studio.profileOf(f)), this.studio.lightState(f)]);
    if (lights.length > 1) lights.push(['all', this.#allMode(), this.studio.allLightsState()]);
    for (const [id, mode, s] of lights) {
      const msg = s.on
        ? { state: 'ON', color_mode: mode, brightness: s.brightness, color: s.color, color_temp: s.kelvin }
        : { state: 'OFF' };
      put(`${BASE}/light/${id}/state`, JSON.stringify(msg));
    }
  }

  async stop() {
    this.stopping = true;
    if (this.connected) await this.client.publishAsync(AVAILABILITY, 'offline', { retain: true, qos: 1 });
    await this.client.endAsync(true);
  }
}

module.exports = { HaMqtt, slug };
