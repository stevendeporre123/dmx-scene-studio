'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Engine } = require('../lib/engine');
const { buildDmx, parsePollReply } = require('../lib/artnet');

function setup() {
  let t = 0;
  const frames = [];
  const e = new Engine({ send: (u, d) => frames.push([u, ...d.slice(0, 4)]), now: () => t });
  e.configure({ universes: [0], intensity: ['0:1'], snap: ['0:3'] });
  return { e, frames, at: (ms) => { t = ms; e.tick(); return frames.at(-1); } };
}

test('fade loopt lineair en eindigt exact; snap-kanalen springen meteen', () => {
  const { e, at } = setup();
  at(0);
  e.set([[0, 1, 200], [0, 3, 90]], 1000);
  assert.deepEqual(at(500), [0, 100, 0, 90, 0]);
  assert.deepEqual(at(1000), [0, 200, 0, 90, 0]);
});

test('nieuwe fade vertrekt vanaf de huidige waarde', () => {
  const { e, at } = setup();
  e.set([[0, 1, 200]], 1000);
  at(500);
  e.set([[0, 1, 0]], 1000);
  assert.equal(at(1000)[1], 50);
});

test('master schaalt enkel intensiteitskanalen', () => {
  const { e, at } = setup();
  e.set([[0, 1, 200], [0, 2, 200]]);
  e.setMaster(0.5);
  assert.deepEqual(at(10), [0, 100, 200, 0, 0]);
  assert.equal(e.target(0, 1), 200);
});

test('zonder wijziging enkel een keepalive per seconde', () => {
  const { frames, at } = setup();
  for (let ms = 0; ms < 3000; ms += 25) at(ms);
  assert.equal(frames.length, 3);
});

test('ArtDmx-pakket volgt de specificatie', () => {
  const p = buildDmx(0x1234, new Uint8Array(512).fill(7), 9);
  assert.equal(p.subarray(0, 8).toString('latin1'), 'Art-Net\0');
  assert.deepEqual([...p.subarray(8, 18)], [0x00, 0x50, 0, 14, 9, 0, 0x34, 0x12, 2, 0]);
  assert.equal(p.length, 530);
});

test('ArtPollReply: korte of vreemde pakketten worden genegeerd', () => {
  assert.equal(parsePollReply(Buffer.from('Art-Net\0abc'), '1.2.3.4'), null);
  assert.equal(parsePollReply(Buffer.alloc(300), '1.2.3.4'), null);
});
