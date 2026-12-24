'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Studio } = require('../lib/studio');

function setup(dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dmx-'))) {
  const studio = new Studio({ dataDir: dir, artnet: { send() {} } });
  return { studio, dir, spot: studio.db.fixtures[0] };
}
const scene = (values, extra = {}) => ({ name: 'Welkom', icon: '', fade: 0, values, ...extra });
const RED = [0, 0, 0, 255, 255, 0, 0];

test('scene oproepen, uit, en volgen welke scene actief is', () => {
  const { studio, spot } = setup();
  const s = studio.saveScene(scene({ [spot.id]: RED }));
  studio.activateScene(s.id);
  assert.deepEqual(studio.values(spot), RED);
  assert.equal(studio.active, s.id);
  studio.setLight(spot.id, { on: true, brightness: 10 });
  assert.equal(studio.active, null);
  studio.allOff(0);
  assert.deepEqual(studio.values(spot), [0, 0, 0, 0, 0, 0, 0]);
  studio.setMaster({ on: false });
  studio.activateScene(s.id);
  assert.equal(studio.master.on, true);
  studio.stop();
});

test('scene laat niet-opgenomen armaturen met rust', () => {
  const { studio, spot } = setup();
  const two = studio.saveFixture({ name: 'Spot 2', profileId: spot.profileId, universe: 0, address: 8 });
  studio.setLight(two.id, { on: true, brightness: 50 });
  const s = studio.saveScene(scene({ [spot.id]: RED }));
  studio.activateScene(s.id);
  assert.equal(studio.values(two)[3], 50);
  studio.stop();
});

test('overlap, te hoog adres en dubbele namen worden geweigerd', () => {
  const { studio, spot } = setup();
  const f = { name: 'B', profileId: spot.profileId, universe: 0 };
  assert.throws(() => studio.saveFixture({ ...f, address: 7 }), /overlapt/);
  assert.throws(() => studio.saveFixture({ ...f, address: 507 }), /past niet/);
  assert.throws(() => studio.saveFixture({ ...f, name: 'spot 1', address: 20 }), /bestaat al/);
  assert.throws(() => studio.saveScene(scene({ [spot.id]: RED }, { name: 'uit' })), /gereserveerd/);
  assert.throws(() => studio.deleteProfile(spot.profileId), /in gebruik/);
  assert.equal(studio.db.fixtures.length, 1);
  studio.stop();
});

test('adres wijzigen verhuist de waarden en dooft het oude adres', () => {
  const { studio, spot } = setup();
  studio.setLight(spot.id, { on: true, brightness: 80 });
  studio.saveFixture({ name: spot.name, profileId: spot.profileId, universe: 0, address: 101 }, spot.id);
  assert.equal(studio.engine.target(0, 4), 0);
  assert.equal(studio.engine.target(0, 104), 80);
  studio.stop();
});

test('stand en scenes overleven een herstart', () => {
  const a = setup();
  const s = a.studio.saveScene(scene({ [a.spot.id]: RED }));
  a.studio.activateScene(s.id);
  a.studio.stop();
  const b = setup(a.dir);
  assert.deepEqual(b.studio.values(b.spot), RED);
  assert.equal(b.studio.active, s.id);
  b.studio.stop();
});

test('armatuur verwijderen haalt het uit de scenes', () => {
  const { studio, spot } = setup();
  const s = studio.saveScene(scene({ [spot.id]: RED }));
  studio.deleteFixture(spot.id);
  assert.deepEqual(studio.db.scenes[0].values, {});
  studio.activateScene(s.id);
  studio.stop();
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const two = () => {
  const s = setup();
  s.second = s.studio.saveFixture({ name: 'Spot 2', profileId: s.spot.profileId, universe: 0, address: 8 });
  return s;
};
const rgb = (studio, f) => studio.values(f).slice(4).join();

test('kleurovergang loopt door, verschoven per spot, en stopt bij uit', async () => {
  const { studio, spot, second } = two();
  let publishes = 0;
  studio.on('state', ({ step }) => step || publishes++);
  const effect = { colors: ['#ff0000', '#00ff00', '#0000ff'], fade: 0.05, hold: 0.05, spread: true };
  const s = studio.saveScene(scene({ [spot.id]: RED, [second.id]: RED }, { effect }));
  studio.activateScene(s.id);
  assert.deepEqual([rgb(studio, spot), rgb(studio, second)], ['255,0,0', '0,255,0']);
  const before = publishes;
  await wait(100);
  assert.deepEqual([rgb(studio, spot), rgb(studio, second)], ['0,255,0', '0,0,255']);
  assert.equal(publishes, before);
  assert.equal(studio.active, s.id);
  studio.setLight(second.id, { on: true, color: { r: 9, g: 9, b: 9 } });
  await wait(100);
  assert.equal(rgb(studio, second), '9,9,9');
  assert.equal(rgb(studio, spot), '0,0,255');
  studio.allOff(0);
  await wait(120);
  assert.equal(rgb(studio, spot), '0,0,0');
  studio.stop();
});

test('annuleren van een voorbeeld hervat de lopende overgang; verwijderen stopt hem', async () => {
  const { studio, spot } = setup();
  const effect = { colors: ['#ff0000', '#00ff00'], fade: 0.05, hold: 0, spread: false };
  const s = studio.saveScene(scene({ [spot.id]: RED }, { effect }));
  studio.activateScene(s.id);
  const snap = studio.snapshot();
  studio.preview({ values: { [spot.id]: RED }, effect: null });
  assert.equal(studio.effect, null);
  studio.restore(snap);
  assert.equal(studio.active, s.id);
  assert.ok(studio.effect);
  studio.deleteFixture(spot.id);
  await wait(80);
  assert.equal(studio.effect, null);
  studio.deleteScene(s.id);
  studio.stop();
});

test('alle spots samen: zelfde kleur en helderheid, ook na uit en aan', () => {
  const { studio, spot, second } = two();
  studio.setLight(spot.id, { on: true, brightness: 40, color: { r: 1, g: 2, b: 3 } });
  studio.setLight(second.id, { on: true, brightness: 90, color: { r: 200, g: 0, b: 0 } });
  studio.setAllLights({ on: false });
  assert.equal(studio.allLightsState().on, false);
  studio.setAllLights({ on: true });
  assert.deepEqual(studio.values(spot), studio.values(second));
  studio.setAllLights({ on: true, brightness: 77, color: { r: 0, g: 0, b: 255 } });
  assert.deepEqual(studio.values(spot), [0, 0, 0, 77, 0, 0, 255]);
  assert.deepEqual(studio.values(second), [0, 0, 0, 77, 0, 0, 255]);
  studio.stop();
});
