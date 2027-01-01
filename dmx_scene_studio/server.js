'use strict';
const fs = require('node:fs');
const path = require('node:path');
const fastify = require('fastify');
const { WebSocketServer } = require('ws');
const { ArtNet } = require('./lib/artnet');
const { Studio } = require('./lib/studio');
const { UserError } = require('./lib/error');
const { HaMqtt } = require('./lib/mqtt');
const { CHANNEL_TYPES } = require('./lib/fixtures');
const { version } = require('./package.json');

const log = {
  info: (m) => console.log(`${new Date().toISOString()} INFO  ${m}`),
  warn: (m) => console.warn(`${new Date().toISOString()} WARN  ${m}`),
  error: (m) => console.error(`${new Date().toISOString()} ERROR ${m}`),
};

const TOKEN = process.env.SUPERVISOR_TOKEN;
const DATA_DIR = process.env.DATA_DIR || '/data';
const INGRESS_IP = '172.30.32.2';

async function supervisor(endpoint) {
  const res = await fetch(`http://supervisor${endpoint}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  const body = await res.json();
  if (!res.ok || body.result !== 'ok') throw new Error(body.message || `HTTP ${res.status}`);
  return body.data;
}

async function findPort() {
  if (!TOKEN) return Number(process.env.PORT) || 8099;
  const info = await supervisor('/addons/self/info');
  return info.ingress_port;
}

async function findMqtt() {
  const file = path.join(DATA_DIR, 'options.json');
  const o = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const host = o.mqtt_host || process.env.MQTT_HOST;
  if (host) {
    return { url: `mqtt://${host}:${o.mqtt_port || process.env.MQTT_PORT || 1883}`, username: o.mqtt_username, password: o.mqtt_password };
  }
  if (!TOKEN) return null;
  const s = await supervisor('/services/mqtt');
  return { url: `${s.ssl ? 'mqtts' : 'mqtt'}://${s.host}:${s.port}`, username: s.username, password: s.password };
}

// ---- invoervalidatie ----
const byte = { type: 'integer', minimum: 0, maximum: 255 };
const name = { type: 'string', minLength: 1, maxLength: 60, pattern: '\\S' };
const universe = { type: 'integer', minimum: 0, maximum: 32767 };
const fade = { type: 'number', minimum: 0, maximum: 600 };
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, properties, required });
const sceneValues = { type: 'object', additionalProperties: { type: 'array', maxItems: 64, items: byte } };
const effect = {
  ...obj({
    colors: { type: 'array', minItems: 2, maxItems: 16, items: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' } },
    fade: { type: 'number', minimum: 0.2, maximum: 600 },
    hold: { type: 'number', minimum: 0, maximum: 600 },
    spread: { type: 'boolean' },
    even: { type: 'boolean' },
  }, ['colors', 'fade', 'hold', 'spread']),
  type: ['object', 'null'],
};
const metre = { type: 'number', minimum: -100, maximum: 100 };
const size = { type: 'number', minimum: 0.5, maximum: 100 };
const point = { type: 'array', minItems: 2, maxItems: 2, items: metre };
const mac = { type: 'string', maxLength: 40, pattern: '^[A-Za-z0-9_-]+$' };
const presets = { type: 'object', propertyNames: mac, maxProperties: 64, additionalProperties: { type: 'string', minLength: 1, maxLength: 100 } };
const schemas = {
  plan: obj({ width: size, depth: size, height: size }),
  place: {
    ...obj({
      x: metre, y: metre, z: metre, rotation: { type: 'number', minimum: -360, maximum: 360 }, hang: { enum: ['ceiling', 'floor'] },
      invertPan: { type: 'boolean' }, invertTilt: { type: 'boolean' }, target: point,
    }, ['x', 'y', 'z', 'rotation', 'hang', 'invertPan', 'invertTilt']),
    type: ['object', 'null'],
  },
  strip: obj({ name, device: { ...mac, type: ['string', 'null'] }, z: metre, points: { type: 'array', minItems: 2, maxItems: 50, items: point } }),
  strips: presets,
  settings: obj({ host: { type: 'string', maxLength: 253, pattern: '^[A-Za-z0-9.-]*$' }, defaultFade: fade, restoreOnStart: { type: 'boolean' }, fps: { type: 'integer', minimum: 10, maximum: 44 } }),
  profile: obj({
    name, panRange: { type: 'integer', minimum: 90, maximum: 1080 }, tiltRange: { type: 'integer', minimum: 90, maximum: 720 },
    channels: {
      type: 'array', minItems: 1, maxItems: 64,
      items: obj({
        name, type: { enum: Object.keys(CHANNEL_TYPES) }, default: byte,
        ranges: { type: 'array', maxItems: 64, items: obj({ from: byte, label: name }) },
      }, ['name', 'type', 'default']),
    },
  }, ['name', 'channels']),
  fixture: obj({ name, profileId: { type: 'string' }, universe, address: { type: 'integer', minimum: 1, maximum: 512 } }),
  scene: obj({
    name, icon: { type: 'string', maxLength: 60, pattern: '^(mdi:[a-z0-9-]+)?$' }, fade,
    values: sceneValues, effect, linked: { type: 'boolean' }, strips: presets,
    aims: { type: 'object', additionalProperties: { type: 'array', minItems: 3, maxItems: 3, items: metre } },
  }, ['name', 'icon', 'fade', 'values']),
  preview: obj({ values: sceneValues, effect }),
  snapshot: obj({
    active: { type: ['string', 'null'] },
    values: { type: 'object', additionalProperties: { type: 'array', minItems: 512, maxItems: 512, items: byte } },
  }),
  fade: obj({ fade }, []),
  master: obj({ on: { type: 'boolean' }, level: byte }, []),
};

function validRaw(list) {
  return Array.isArray(list) && list.length <= 512 && list.every((c) => Array.isArray(c) && c.every(Number.isInteger)
    && c[0] >= 0 && c[0] <= 32767 && c[1] >= 1 && c[1] <= 512 && c[2] >= 0 && c[2] <= 255);
}

async function main() {
  const artnet = new ArtNet(log);
  await artnet.open();
  const studio = new Studio({ dataDir: DATA_DIR, artnet });
  let ha = null;
  let mqttHint = null;

  const status = () => ({
    version,
    artnet: { host: studio.db.settings.host, error: artnet.lastError },
    mqtt: { connected: ha?.connected ?? false, error: ha ? ha.error : mqttHint },
  });

  const wled = () => [...studio.wled.values()].sort((a, b) => a.name.localeCompare(b.name));

  const app = fastify({ ajv: { customOptions: { coerceTypes: false } } });
  // Met host_network staat de poort open op het LAN; alleen Home Assistant (ingress) mag binnen.
  const allowed = (req) => !TOKEN || req.socket.remoteAddress?.replace('::ffff:', '') === INGRESS_IP;
  app.addHook('onRequest', async (req, reply) => {
    if (!allowed(req.raw)) return reply.code(403).send({ message: 'Alleen toegankelijk via Home Assistant' });
  });
  app.setErrorHandler((err, req, reply) => {
    const code = err.statusCode ?? 500;
    if (code >= 500) log.error(err.stack);
    reply.code(code).send({ message: err.validation ? `Ongeldige invoer: ${err.message}` : err.message });
  });

  app.register(require('@fastify/static'), {
    root: path.join(__dirname, 'public'), index: false, cacheControl: false,
    setHeaders: (reply) => reply.header('cache-control', 'no-store'),
  });
  // Versie in elke bestandslink: een browser of proxy (bv. Cloudflare) kan na een update geen oude bestanden meer tonen.
  const index = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8').replaceAll('__VERSION__', version);
  app.get('/', (req, reply) => reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(index));
  const vendor = {
    'dataTables.js': 'datatables.net/js/dataTables.min.js',
    'dataTables.dt.js': 'datatables.net-dt/js/dataTables.dataTables.min.js',
    'dataTables.css': 'datatables.net-dt/css/dataTables.dataTables.min.css',
  };
  for (const [url, file] of Object.entries(vendor)) {
    const body = fs.readFileSync(path.join(__dirname, 'node_modules', file));
    app.get(`/vendor/${url}`, (req, reply) =>
      reply.type(url.endsWith('.css') ? 'text/css' : 'text/javascript').header('cache-control', 'max-age=86400').send(body));
  }

  app.get('/api/data', () => ({ ...studio.db, channelTypes: CHANNEL_TYPES, state: studio.state(), status: status(), wled: wled() }));
  app.put('/api/settings', { schema: { body: schemas.settings } }, (req) => studio.saveSettings(req.body));
  app.post('/api/discover', () => artnet.discover());

  const act = (fn) => (req) => {
    fn(req);
    return { ok: true };
  };
  app.put('/api/plan', { schema: { body: schemas.plan } }, (req) => studio.savePlan(req.body));
  app.put('/api/plan/places/:id', { schema: { body: schemas.place } }, act((req) => studio.setPlace(req.params.id, req.body)));
  app.post('/api/strips', { schema: { body: schemas.strips } }, act((req) => studio.showStrips(req.body)));
  const IMAGES = ['image/png', 'image/jpeg', 'image/webp'];
  app.addContentTypeParser(IMAGES, { parseAs: 'buffer', bodyLimit: 12 * 1024 * 1024 }, (req, body, done) => done(null, body));
  app.put('/api/plan/image', { bodyLimit: 12 * 1024 * 1024 }, (req) => {
    const type = req.headers['content-type']?.split(';')[0];
    if (!IMAGES.includes(type) || !Buffer.isBuffer(req.body) || !req.body.length) throw new UserError('Kies een PNG-, JPG- of WebP-afbeelding', 400);
    studio.saveImage(type, req.body);
    return { ok: true };
  });
  app.delete('/api/plan/image', act(() => studio.deleteImage()));
  app.get('/api/plan/image', (req, reply) => {
    const { image } = studio.db.plan;
    if (!image || !fs.existsSync(studio.imageFile)) throw new UserError('Geen afbeelding', 404);
    return reply.type(image.type).header('cache-control', 'max-age=86400').header('x-content-type-options', 'nosniff').send(fs.readFileSync(studio.imageFile));
  });

  const crud = (url, schema, save, remove) => {
    app.post(`/api/${url}`, { schema: { body: schema } }, (req) => save(req.body, undefined, req.query));
    app.put(`/api/${url}/:id`, { schema: { body: schema } }, (req) => save(req.body, req.params.id, req.query));
    app.delete(`/api/${url}/:id`, (req) => {
      remove(req.params.id);
      return { ok: true };
    });
  };
  crud('profiles', schemas.profile, (b, id) => studio.saveProfile(b, id), (id) => studio.deleteProfile(id));
  crud('plan/strips', schemas.strip, (b, id) => studio.saveStrip(b, id), (id) => studio.deleteStrip(id));
  crud('fixtures', schemas.fixture, (b, id) => studio.saveFixture(b, id), (id) => studio.deleteFixture(id));
  crud('scenes', schemas.scene, (b, id, q) => studio.saveScene(b, id, q.activate === '1'), (id) => studio.deleteScene(id));

  app.post('/api/scenes/:id/activate', { schema: { body: schemas.fade } }, act((req) => studio.activateScene(req.params.id, req.body.fade)));
  app.post('/api/off', { schema: { body: schemas.fade } }, act((req) => studio.allOff(req.body.fade)));
  app.post('/api/master', { schema: { body: schemas.master } }, act((req) => studio.setMaster(req.body)));
  app.post('/api/preview', { schema: { body: schemas.preview } }, act((req) => studio.preview(req.body)));
  app.get('/api/snapshot', () => studio.snapshot());
  app.post('/api/snapshot', { schema: { body: schemas.snapshot } }, act((req) => studio.restore(req.body)));

  // ---- live updates ----
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  app.server.on('upgrade', (req, socket, head) => {
    if (!allowed(req) || !req.url.split('?')[0].endsWith('/ws')) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
  });
  const broadcast = (msg) => {
    const text = JSON.stringify(msg);
    for (const ws of wss.clients) if (ws.readyState === ws.OPEN) ws.send(text);
  };
  wss.on('connection', (ws) => {
    ws.on('error', (err) => log.warn(`WebSocket: ${err.message}`));
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw);
        if (msg.type === 'set' && validRaw(msg.channels)) studio.setRaw(msg.channels);
      } catch (err) {
        log.warn(`WebSocket-bericht genegeerd: ${err.message}`);
      }
    });
  });
  let pending = null;
  studio.on('state', () => {
    pending ??= setTimeout(() => {
      pending = null;
      broadcast({ type: 'state', state: studio.state() });
    }, 60);
  });
  studio.on('data', () => broadcast({ type: 'data' }));
  const pushStatus = () => broadcast({ type: 'status', status: status() });
  artnet.on('status', pushStatus);

  studio.start();
  const port = await findPort();
  await app.listen({ port, host: '0.0.0.0' });
  log.info(`DMX Scene Studio ${version} luistert op poort ${port}`);

  let stopping = false;
  const connectMqtt = async () => {
    try {
      const options = await findMqtt();
      if (options) {
        ha = new HaMqtt(studio, options, version, log);
        ha.onStatus = pushStatus;
        ha.onWled = () => broadcast({ type: 'wled', wled: wled() });
        return;
      }
      mqttHint = 'Geen MQTT ingesteld';
    } catch (err) {
      if (!mqttHint) log.warn(`Geen MQTT-dienst gevonden (${err.message}). Installeer de Mosquitto-app om scenes in Home Assistant te gebruiken.`);
      mqttHint = 'Geen MQTT-broker gevonden. Installeer de app "Mosquitto broker" in Home Assistant.';
      if (!stopping) setTimeout(connectMqtt, 30000).unref();
    }
    pushStatus();
  };
  await connectMqtt();

  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(1), 5000).unref();
    studio.stop();
    for (const ws of wss.clients) ws.terminate();
    await ha?.stop();
    await app.close();
    artnet.close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  log.error(err.stack);
  process.exit(1);
});
