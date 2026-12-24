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
