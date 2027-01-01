'use strict';
const F = require('./fixtures');
const Aim = require('../public/aim');
const { UserError } = require('./error');

const fail = (message) => {
  throw new UserError(message, 400);
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const object = (v, what) => (isObject(v) ? v : fail(`${what} moet een object zijn`));
const number = (v, min, max, what) =>
  (typeof v === 'number' && v >= min && v <= max ? v : fail(`${what} moet een getal zijn van ${min} tot ${max}`));
const hexColor = (v, what) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : fail(`${what} moet een kleur zijn zoals "#ff8800"`));
const only = (v, keys, what) => {
  const odd = Object.keys(v).find((k) => !keys.includes(k));
  if (odd) fail(`${what}: onbekend veld "${odd}". Mogelijk: ${keys.join(', ')}`);
};
const byName = (list, name, what) =>
  list.find((x) => x.name.toLowerCase() === name.toLowerCase()) ?? fail(`${what} "${name}" bestaat niet. Mogelijk: ${list.map((x) => x.name).join(', ') || 'geen'}`);

function lampValues(studio, fixture, lamp) {
  const what = `"${fixture.name}"`;
  const profile = studio.profileOf(fixture);
  let values = studio.defaults(fixture);
  if (lamp === 'uit') return { values };
  only(object(lamp, what), ['brightness', 'color', 'kelvin', 'aim', 'channels'], what);
  const mode = F.lightMode(profile);
  if (mode) {
    const cmd = { on: true, brightness: number(lamp.brightness ?? 255, 0, 255, `${what}: brightness`) };
    if (lamp.color !== undefined) {
      if (!mode.startsWith('rgb')) fail(`${what} kan geen kleur tonen`);
      const [r, g, b] = [1, 3, 5].map((n) => parseInt(hexColor(lamp.color, `${what}: color`).slice(n, n + 2), 16));
      cmd.color = { r, g, b, w: 0 };
    }
    if (lamp.kelvin !== undefined) {
      if (mode !== 'color_temp') fail(`${what} heeft geen regelbaar wit`);
      cmd.kelvin = number(lamp.kelvin, F.MIN_K, F.MAX_K, `${what}: kelvin`);
    }
    values = F.applyLight(profile, values, cmd);
  }
  for (const [name, v] of Object.entries(object(lamp.channels ?? {}, `${what}: channels`))) {
    const channel = byName(profile.channels, name, `${what}: kanaal`);
    values[profile.channels.indexOf(channel)] = Math.round(number(v, 0, 255, `${what}: kanaal "${name}"`));
  }
  if (lamp.aim === undefined) return { values };
  if (!Array.isArray(lamp.aim) || lamp.aim.length < 2 || lamp.aim.length > 3) fail(`${what}: aim moet [x, y] of [x, y, hoogte] zijn, in meter`);
  const target = lamp.aim.map((v) => number(v, -100, 100, `${what}: aim`));
  const aim = [target[0], target[1], target[2] ?? 0];
  const place = studio.db.plan.places[fixture.id];
  if (!Aim.canAim(profile)) fail(`${what} is geen moving head en kan niet richten`);
  if (!place) fail(`${what} staat nog niet op de plattegrond`);
  if (!Aim.solve(profile, place, aim).reachable) fail(`${what} kan niet op punt ${aim.join(', ')} richten`);
  return { values: studio.aimed(fixture, values, aim, false), aim };
}

function readEffect(effect) {
  if (!effect) return null;
  only(object(effect, 'effect'), ['colors', 'fade', 'hold', 'spread', 'even'], 'effect');
  if (!Array.isArray(effect.colors) || effect.colors.length < 2 || effect.colors.length > 16) fail('effect: colors moet 2 tot 16 kleuren bevatten');
  return {
    colors: effect.colors.map((c) => hexColor(c, 'effect: elke kleur')),
    fade: number(effect.fade ?? 5, 0.2, 600, 'effect: fade'),
    hold: number(effect.hold ?? 0, 0, 600, 'effect: hold'),
    spread: effect.spread === true,
    even: effect.even !== false,
  };
}

/**
 * { name, fade?, icon?, lights: { naam: { brightness, color, kelvin, aim, channels } | 'uit' }, strips: { naam: preset }, effect?, show? }
 * -> scene zoals de editor ze bewaart.
 */
function composeScene(studio, spec) {
  only(object(spec, 'De scene'), ['name', 'icon', 'fade', 'lights', 'strips', 'effect', 'show'], 'De scene');
  if (typeof spec.name !== 'string' || !spec.name.trim() || spec.name.trim().length > 60) fail('name moet een naam van 1 tot 60 tekens zijn');
  if (spec.icon !== undefined && !/^mdi:[a-z0-9-]{1,56}$/.test(spec.icon)) fail('icon moet beginnen met "mdi:"');
  const scene = {
    name: spec.name.trim(), icon: spec.icon, fade: number(spec.fade ?? studio.db.settings.defaultFade, 0, 600, 'fade'),
    values: {}, aims: {}, strips: {}, effect: readEffect(spec.effect), linked: false,
  };
  for (const [name, lamp] of Object.entries(object(spec.lights ?? {}, 'lights'))) {
    const fixture = byName(studio.db.fixtures, name, 'Armatuur');
    const { values, aim } = lampValues(studio, fixture, lamp);
    scene.values[fixture.id] = values;
    if (aim) scene.aims[fixture.id] = aim;
  }
  for (const [name, preset] of Object.entries(object(spec.strips ?? {}, 'strips'))) {
    const placed = studio.db.plan.strips.find((s) => s.device && s.name.toLowerCase() === name.toLowerCase());
    const device = studio.wled.get(placed?.device ?? name) ?? byName([...studio.wled.values()], name, 'Ledstrip');
    if (!device.presets.includes(preset)) fail(`Ledstrip "${name}" heeft geen preset "${preset}". Mogelijk: ${device.presets.join(', ')}`);
    if (scene.strips[device.id] && scene.strips[device.id] !== preset) fail(`"${name}" hangt aan hetzelfde WLED-toestel als een andere strip en moet dezelfde preset krijgen`);
    scene.strips[device.id] = preset;
  }
  if (!Object.keys(scene.values).length && !Object.keys(scene.strips).length) fail('De scene heeft minstens één lamp of ledstrip nodig');
  return scene;
}

/** Beschrijving van de ruimte voor Home Assistant en AI-assistenten: alles wat nodig is om een scene te bedenken. */
function describePlan(studio) {
  const { plan, fixtures, scenes } = studio.db;
  const r = (v) => Math.round(v * 100) / 100;
  return {
    ruimte: { breedte: plan.width, diepte: plan.depth, hoogte: plan.height },
    assen: 'meter; [x naar rechts, y naar onder, hoogte], oorsprong linksboven',
    armaturen: fixtures.map((f) => {
      const p = studio.profileOf(f);
      const place = plan.places[f.id];
      const mode = F.lightMode(p);
      return {
        naam: f.name,
        plaats: place ? [r(place.x), r(place.y), r(place.z)] : null,
        schijnt_naar: place?.target?.map(r),
        kan: [mode?.startsWith('rgb') && 'kleur', mode === 'color_temp' && 'regelbaar wit', mode && 'dimmen', Aim.canAim(p) && (place ? 'richten' : 'richten (eerst plaatsen)')].filter(Boolean),
        kanalen: p.channels.filter((c) => ['gobo', 'color_wheel', 'strobe', 'other'].includes(c.type))
          .map((c) => (c.ranges ? `${c.name}: ${c.ranges.map((x) => `${x.from} ${x.label}`).join('; ')}` : c.name)),
      };
    }),
    ledstrips: plan.strips.map((s) => ({
      naam: s.name, punten: s.points.map((p) => p.map(r)), hoogte: s.z,
      wled: studio.wled.get(s.device)?.name ?? null, presets: studio.wled.get(s.device)?.presets ?? [],
    })),
    scenes: scenes.map((s) => s.name),
  };
}

module.exports = { composeScene, describePlan };
