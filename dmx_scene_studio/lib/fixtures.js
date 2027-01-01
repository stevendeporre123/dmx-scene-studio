'use strict';

// [type, label]. De volgorde bepaalt de keuzelijst in de editor.
const CHANNEL_TYPES = {
  dimmer: 'Dimmer',
  red: 'Rood',
  green: 'Groen',
  blue: 'Blauw',
  white: 'Wit',
  amber: 'Amber',
  uv: 'UV',
  warm: 'Warm wit',
  cool: 'Koud wit',
  strobe: 'Strobe / shutter',
  mode: 'Modus / programma',
  speed: 'Snelheid',
  pan: 'Pan',
  pan_fine: 'Pan fijn (16 bit)',
  tilt: 'Tilt',
  tilt_fine: 'Tilt fijn (16 bit)',
  color_wheel: 'Kleurenwiel',
  gobo: 'Gobo',
  other: 'Overig',
};
const COLOR_TYPES = ['red', 'green', 'blue', 'white', 'amber', 'uv', 'warm', 'cool'];
const SNAP_TYPES = ['strobe', 'mode', 'speed', 'color_wheel', 'gobo'];
const POSITION_TYPES = ['pan', 'pan_fine', 'tilt', 'tilt_fine'];
const MIN_K = 2700;
const MAX_K = 6500;

const DEFAULT_PROFILES = [
  {
    id: 'ibiza-par-mini-rgb3',
    name: 'Ibiza Light PAR-MINI-RGB3 (7 kanalen)',
    channels: [
      {
        name: 'Modus', type: 'mode', default: 0,
        ranges: [
          { from: 0, label: 'Manueel (dimmer en RGB)' },
          { from: 11, label: 'Vaste kleur (kanaal 2)' },
          { from: 51, label: 'Kleuren verspringen' },
          { from: 101, label: 'Kleuren vloeien over' },
          { from: 151, label: 'Geluidssturing' },
          { from: 201, label: 'Strobe' },
        ],
      },
      { name: 'Kleurprogramma', type: 'color_wheel', default: 0 },
      { name: 'Snelheid', type: 'speed', default: 0 },
      { name: 'Dimmer', type: 'dimmer', default: 0 },
      { name: 'Rood', type: 'red', default: 0 },
      { name: 'Groen', type: 'green', default: 0 },
      { name: 'Blauw', type: 'blue', default: 0 },
    ],
  },
  { id: 'dimmer', name: 'Dimmer (1 kanaal)', channels: [{ name: 'Dimmer', type: 'dimmer', default: 0 }] },
  {
    id: 'rgb', name: 'RGB (3 kanalen)',
    channels: ['red', 'green', 'blue'].map((type) => ({ name: CHANNEL_TYPES[type], type, default: 0 })),
  },
  {
    id: 'rgbw', name: 'RGBW (4 kanalen)',
    channels: ['red', 'green', 'blue', 'white'].map((type) => ({ name: CHANNEL_TYPES[type], type, default: 0 })),
  },
];

const indexes = (profile, ...types) =>
  profile.channels.flatMap((c, i) => (types.includes(c.type) ? [i] : []));

/** Kanalen die samen de helderheid bepalen: de dimmer, of anders de kleuren zelf. */
function intensityIndexes(profile) {
  const dim = indexes(profile, 'dimmer');
  return dim.length ? dim : indexes(profile, ...COLOR_TYPES);
}

/** Hoe het armatuur als lamp in Home Assistant verschijnt; null = niet als lamp bruikbaar. */
function lightMode(profile) {
  const has = (t) => profile.channels.some((c) => c.type === t);
  if (has('red') && has('green') && has('blue')) return has('white') ? 'rgbw' : 'rgb';
  if (has('warm') && has('cool')) return 'color_temp';
  return intensityIndexes(profile).length ? 'brightness' : null;
}

const colorKeys = { rgb: ['red', 'green', 'blue'], rgbw: ['red', 'green', 'blue', 'white'], color_temp: ['warm', 'cool'], brightness: [] };
const letters = { red: 'r', green: 'g', blue: 'b', white: 'w' };

const maxOf = (values, idx) => idx.reduce((m, i) => Math.max(m, values[i]), 0);

/** Kanaalwaarden -> { on, brightness, color?, kelvin? } */
function readLight(profile, values) {
  const mode = lightMode(profile);
  const dim = indexes(profile, 'dimmer');
  const keys = colorKeys[mode];
  const colorMax = maxOf(values, indexes(profile, ...keys));
  const level = maxOf(values, intensityIndexes(profile));
  const on = level > 0 && (!dim.length || !keys.length || colorMax > 0);
  const state = { on, brightness: level };
  if (mode === 'color_temp') {
    const w = maxOf(values, indexes(profile, 'warm'));
    const c = maxOf(values, indexes(profile, 'cool'));
    state.kelvin = w + c ? Math.round(MIN_K + (c / (w + c)) * (MAX_K - MIN_K)) : MIN_K;
  } else if (keys.length) {
    const scale = dim.length || !colorMax ? 1 : 255 / colorMax;
    state.color = Object.fromEntries(keys.map((k) => [letters[k], Math.round(maxOf(values, indexes(profile, k)) * scale)]));
  }
  return state;
}

/**
 * Past een lampcommando toe op kanaalwaarden en geeft de nieuwe waarden terug.
 * `last` is de laatst zichtbare toestand ({ brightness, color, kelvin }), voor "aan" zonder verdere gegevens.
 */
function applyLight(profile, values, cmd, last = {}) {
  const mode = lightMode(profile);
  const next = [...values];
  const put = (type, v) => indexes(profile, type).forEach((i) => (next[i] = Math.round(v)));
  const hasDimmer = indexes(profile, 'dimmer').length > 0;

  if (cmd.on === false || cmd.brightness === 0) {
    intensityIndexes(profile).forEach((i) => (next[i] = 0));
    return next;
  }

  const now = readLight(profile, values);
  const base = now.on ? now : last;
  const brightness = cmd.brightness ?? (base.brightness || 255);
  const scale = hasDimmer ? 1 : brightness / 255;
  if (hasDimmer) put('dimmer', brightness);

  // Een spot die in een automatisch programma staat, moet weer naar manueel om de lampkleur te tonen.
  profile.channels.forEach((c, i) => {
    if (c.type === 'mode') next[i] = c.default;
  });

  if (mode === 'color_temp') {
    const kelvin = Math.max(MIN_K, Math.min(MAX_K, cmd.kelvin ?? base.kelvin ?? MIN_K));
    const t = (kelvin - MIN_K) / (MAX_K - MIN_K);
    const top = Math.max(t, 1 - t);
    put('warm', ((1 - t) / top) * 255 * scale);
    put('cool', (t / top) * 255 * scale);
  } else if (mode === 'rgb' || mode === 'rgbw') {
    let color = cmd.color ?? base.color;
    if (!color || !Object.values(color).some((v) => v > 0)) {
      color = mode === 'rgbw' ? { r: 0, g: 0, b: 0, w: 255 } : { r: 255, g: 255, b: 255 };
    }
    for (const k of colorKeys[mode]) put(k, (color[letters[k]] ?? 0) * scale);
  } else if (!hasDimmer) {
    intensityIndexes(profile).forEach((i) => (next[i] = Math.round(brightness)));
  }
  return next;
}

/** Zet rood, groen en blauw; laat de rest staan. null = dit armatuur kan geen kleur tonen. */
function applyColor(profile, values, hex, even = false) {
  let rgb = [1, 3, 5].map((n) => parseInt(hex.slice(n, n + 2), 16));
  // Geel gebruikt twee leds en rood één: zonder correctie zwelt het licht aan tijdens een overgang.
  // Met een gelijke som per kleur blijft de totale lichtopbrengst constant, ook halverwege.
  const sum = rgb[0] + rgb[1] + rgb[2];
  if (even && sum) rgb = rgb.map((v) => Math.round((v * Math.max(...rgb)) / sum));
  const idx = ['red', 'green', 'blue'].map((t) => indexes(profile, t));
  if (idx.some((list) => !list.length)) return null;
  const next = [...values];
  idx.forEach((list, n) => list.forEach((i) => (next[i] = rgb[n])));
  // Een ingebouwd programma van de spot zou de kleuren overnemen.
  profile.channels.forEach((c, i) => {
    if (c.type === 'mode') next[i] = c.default;
  });
  return next;
}

module.exports = {
  CHANNEL_TYPES, SNAP_TYPES, POSITION_TYPES, DEFAULT_PROFILES, MIN_K, MAX_K,
  intensityIndexes, lightMode, readLight, applyLight, applyColor,
};
