'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Studio } = require('../lib/studio');
const { Engine } = require('../lib/engine');
const { describePlan } = require('../lib/compose');
const Aim = require('../public/aim');

const channels = (...types) => types.map((type) => ({ name: type, type, default: type === 'pan' || type === 'tilt' ? 128 : 0 }));
const HEAD = { name: 'Head', panRange: 540, tiltRange: 270, channels: channels('pan', 'pan_fine', 'tilt', 'tilt_fine', 'dimmer', 'red', 'green', 'blue') };
const place = (extra) => ({ x: 5, y: 3, z: 3, rotation: 0, hang: 'ceiling', invertPan: false, invertTilt: false, ...extra });
const near = (a, b, eps = 0.02) => assert.ok(Math.abs(a - b) < eps, `${a} is niet ${b}`);

test('midden schijnt recht naar onder; tilt 45 graden vanaf 3 m hoogte valt 3 m verder', () => {
  const down = Aim.spot(place(), { pan: 0, tilt: 0 });
  assert.deepEqual([down.x, down.y, down.hit], [5, 3, true]);
  const up = Aim.spot(place({ y: 5 }), { pan: 0, tilt: 45 });
  near(up.x, 5);
  near(up.y, 2); // rotation 0 = naar boven op het plan
  const right = Aim.spot(place({ rotation: 90 }), { pan: 0, tilt: 45 });
  near(right.x, 8);
  near(right.y, 3);
});

test('richten en terugrekenen komt op hetzelfde punt uit, voor elke montage', () => {
  for (const hang of ['ceiling', 'floor']) for (const invertPan of [false, true]) for (const invertTilt of [false, true]) for (const rotation of [0, 77, -170]) {
    const p = place({ hang, invertPan, invertTilt, rotation, z: hang === 'floor' ? 0 : 3 });
    const z = hang === 'floor' ? 2.5 : 0;
    for (const [x, y] of [[1, 1], [9, 5], [5, 0.5], [0, 3], [5.1, 3]]) {
      for (const short of [true, false]) {
        const s = Aim.spot(p, Aim.read(HEAD, p, Aim.aim(HEAD, p, [200, 3, 40, 9, 0, 0, 0, 0], [x, y, z], short)), z);
        assert.equal(s.hit, true);
        near(s.x, x);
        near(s.y, y);
      }
    }
  }
});

test('slepen voorbij de achterkant springt niet rond', () => {
  const p = place();
  let values = Aim.aim(HEAD, p, [128, 0, 128, 0, 0, 0, 0, 0], [5.3, 5, 0]);
  let last = Aim.read(HEAD, p, values).pan;
  for (let a = 0; a <= 180; a += 5) {
    values = Aim.aim(HEAD, p, values, [5 + Math.sin(a / 57.3) * 2, 3 + Math.cos(a / 57.3) * 2, 0]);
    const { pan } = Aim.read(HEAD, p, values);
    assert.ok(Math.abs(pan - last) < 20, `sprong van ${last} naar ${pan}`);
    last = pan;
  }
});

test('kalibreren: de head schijnt daarna waar het plan zegt', () => {
  const real = place({ rotation: 123 });
  const values = Aim.aim(HEAD, real, [128, 0, 128, 0, 0, 0, 0, 0], [8, 1, 0]);
  const fixed = Aim.calibrate(place({ rotation: 0 }), Aim.read(HEAD, place(), values), [8, 1]);
  near(fixed.rotation, 123, 0.2);
});

test('punt buiten het bereik wordt gemeld', () => {
  assert.equal(Aim.solve({ ...HEAD, tiltRange: 90 }, place(), [9, 3, 0]).reachable, false);
});

test('16-bit pan beweegt zonder terugsprongen tijdens een fade', () => {
  let t = 0;
  let out;
  const e = new Engine({ send: (u, d) => (out = d[0] * 256 + d[1]), now: () => t });
  e.configure({ universes: [0], intensity: [], snap: [], pairs: [[0, 1, 2]] });
  e.set([[0, 1, 10], [0, 2, 250]]);
  e.set([[0, 1, 12], [0, 2, 5]], 1000);
  let last = 0;
  for (t = 0; t <= 1000; t += 33) {
    e.tick();
    assert.ok(out >= last, `${out} na ${last}`);
    last = out;
  }
  t = 1000;
  e.tick();
  assert.equal(out, 12 * 256 + 5);
});

function setup() {
  const studio = new Studio({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dmx-')), artnet: { send() {} } });
  const profile = studio.saveProfile(HEAD);
  const head = studio.saveFixture({ name: 'Head 1', profileId: profile.id, universe: 0, address: 20 });
  studio.setPlace(head.id, place());
  studio.wled.set('aabb', { id: 'aabb', name: 'WLED', presets: ['Uit', 'Blauw'], active: 'Uit', online: true });
  const sent = [];
  studio.on('strips', (s) => sent.push(s));
  return { studio, head, sent, spot: studio.db.fixtures[0] };
}
const landing = (studio, f) => {
  const p = studio.db.plan.places[f.id];
  return Aim.spot(p, Aim.read(HEAD, p, studio.values(f)));
};

test('beschreven scene: kleur, richtpunt en ledstrip; volgt een verhangen head', () => {
  const { studio, head, sent, spot } = setup();
  studio.saveStrip({ name: 'Bar', device: 'aabb', z: 1, points: [[0, 0], [3, 0]] });
  const spec = { name: 'Club', fade: 0, show: true, lights: { 'head 1': { color: '#ff0000', brightness: 200, aim: [7, 5] }, 'Spot 1': 'uit' }, strips: { bar: 'Blauw' } };
  const scene = studio.saveNamedScene(spec);
  assert.deepEqual(sent, [{ aabb: 'Blauw' }]);
  studio.activateScene(scene.id, 0);
  assert.deepEqual(studio.values(head).slice(4), [200, 255, 0, 0]);
  assert.equal(studio.lightState(spot).on, false);
  near(landing(studio, head).x, 7);
  studio.setPlace(head.id, place({ x: 2, rotation: 45 }));
  studio.activateScene(scene.id, 0);
  near(landing(studio, head).x, 7);
  near(landing(studio, head).y, 5);

  const again = studio.saveNamedScene({ ...spec, name: 'club', show: false, lights: { 'Spot 1': {} } });
  assert.equal(again.id, scene.id);
  assert.equal(studio.db.scenes.length, 1);

  // Uit: ledstrip mee uit, head blijft gericht.
  const before = studio.values(head).slice(0, 4);
  studio.allOff(0);
  assert.deepEqual(sent.at(-1), { aabb: 'Uit' });
  assert.deepEqual(studio.values(head).slice(0, 4), before);
  assert.equal(studio.values(head)[4], 0);
  studio.allOff(0);
  assert.equal(sent.at(-1).aabb, 'Uit');
  studio.stop();
});

test('beschreven scene: duidelijke fouten, niets bewaard', () => {
  const { studio } = setup();
  const bad = (spec, re) => assert.throws(() => studio.saveNamedScene(spec), re);
  bad(null, /object/);
  bad({ name: 'X' }, /minstens één/);
  bad({ name: 'X', lights: { Onbekend: {} } }, /bestaat niet. Mogelijk: Spot 1, Head 1/);
  bad({ name: 'X', lights: { 'Spot 1': { aim: [1, 1] } } }, /geen moving head/);
  bad({ name: 'X', lights: { 'Spot 1': { color: 'rood' } } }, /kleur/);
  bad({ name: 'X', lights: { 'Spot 1': { helder: 3 } } }, /onbekend veld "helder"/);
  bad({ name: 'X', strips: { WLED: 'Rood' } }, /geen preset "Rood"/);
  bad({ name: 'X', lights: { 'Spot 1': {} }, effect: { colors: ['#ff0000'] } }, /2 tot 16/);
  assert.equal(studio.db.scenes.length, 0);
  studio.stop();
});

test('beschrijving van het plan; armatuur verwijderen ruimt plaats en richtpunt op', () => {
  const { studio, head } = setup();
  studio.saveNamedScene({ name: 'A', lights: { 'Head 1': { aim: [1, 1] } } });
  const d = describePlan(studio);
  assert.deepEqual(d.armaturen[1].plaats, [5, 3, 3]);
  assert.ok(d.armaturen[1].kan.includes('richten'));
  assert.equal(d.armaturen[0].plaats, null);
  studio.deleteFixture(head.id);
  assert.deepEqual(studio.db.plan.places, {});
  assert.deepEqual(studio.db.scenes[0].aims, {});
  studio.stop();
});
