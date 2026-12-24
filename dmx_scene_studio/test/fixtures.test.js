'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../lib/fixtures');
const p = (id) => F.DEFAULT_PROFILES.find((x) => x.id === id);
const custom = (...types) => ({ channels: types.map((type) => ({ name: type, type, default: 0 })) });

test('Ibiza-spot: aan, kleur en uit', () => {
  const par = p('ibiza-par-mini-rgb3');
  assert.equal(F.lightMode(par), 'rgb');
  let v = F.applyLight(par, [120, 0, 0, 0, 0, 0, 0], { on: true });
  assert.deepEqual(v, [0, 0, 0, 255, 255, 255, 255]); // modus terug naar manueel
  v = F.applyLight(par, v, { on: true, brightness: 100, color: { r: 255, g: 0, b: 10 } });
  assert.deepEqual(v, [0, 0, 0, 100, 255, 0, 10]);
  assert.deepEqual(F.readLight(par, v), { on: true, brightness: 100, color: { r: 255, g: 0, b: 10 } });
  const off = F.applyLight(par, v, { on: false });
  assert.equal(F.readLight(par, off).on, false);
  assert.deepEqual(F.applyLight(par, off, { on: true }, { brightness: 100, color: { r: 255, g: 0, b: 10 } }), v);
});

test('RGB zonder dimmer: helderheid zit in de kleur', () => {
  const v = F.applyLight(p('rgb'), [0, 0, 0], { on: true, brightness: 128, color: { r: 255, g: 0, b: 0 } });
  assert.deepEqual(v, [128, 0, 0]);
  assert.deepEqual(F.readLight(p('rgb'), v), { on: true, brightness: 128, color: { r: 255, g: 0, b: 0 } });
});

test('tunable white', () => {
  const cct = custom('warm', 'cool');
  assert.equal(F.lightMode(cct), 'color_temp');
  const v = F.applyLight(cct, [0, 0], { on: true, brightness: 255, kelvin: 4600 });
  assert.deepEqual(v, [255, 255]);
  assert.equal(F.readLight(cct, v).kelvin, 4600);
});

test('gelijke helderheid: elke stap heeft evenveel licht', () => {
  const rgb = (hex) => F.applyColor(p('rgb'), [0, 0, 0], hex, true);
  assert.deepEqual(rgb('#ff0000'), [255, 0, 0]);
  assert.deepEqual(rgb('#ffff00'), [128, 128, 0]);
  assert.deepEqual(rgb('#ffffff'), [85, 85, 85]);
  assert.deepEqual(rgb('#400000'), [64, 0, 0]);
  assert.deepEqual(rgb('#000000'), [0, 0, 0]);
  assert.deepEqual(F.applyColor(p('rgb'), [0, 0, 0], '#ffff00'), [255, 255, 0]);
});

test('toestel zonder licht is geen lamp', () => assert.equal(F.lightMode(custom('pan', 'tilt')), null));
