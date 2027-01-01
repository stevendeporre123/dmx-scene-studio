'use strict';
/**
 * Rekent tussen een punt in de ruimte en de pan/tilt van een moving head. Gebruikt door de server en de browser.
 *
 * Plan: x naar rechts, y naar onder, z = hoogte, alles in meter. Richtingen in graden, met de klok mee, 0 = naar boven op het plan.
 * place: { x, y, z, rotation, hang: 'ceiling' | 'floor', invertPan, invertTilt }
 * In het midden van pan en tilt schijnt een head recht vooruit langs zijn as: naar beneden aan het plafond, naar boven op de grond.
 */
(function (root) {
  const RAD = Math.PI / 180;
  const PAN_RANGE = 540;
  const TILT_RANGE = 270;
  const norm = (deg) => ((((deg + 180) % 360) + 360) % 360) - 180;
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const index = (profile, type) => profile.channels.findIndex((c) => c.type === type);
  const ranges = (profile) => ({ pan: profile.panRange ?? PAN_RANGE, tilt: profile.tiltRange ?? TILT_RANGE });
  const canAim = (profile) => index(profile, 'pan') >= 0 && index(profile, 'tilt') >= 0;
  // Aan het plafond draait een head, van bovenaf gezien, de andere kant op.
  const turn = (place) => (place.hang === 'floor' ? 1 : -1);

  /** Kanaalwaarden -> { pan, tilt } in graden, 0 = midden. */
  function read(profile, place, values) {
    const r = ranges(profile);
    const get = (type, invert) => {
      const fine = index(profile, `${type}_fine`);
      const coarse = values[index(profile, type)];
      const part = fine < 0 ? coarse / 255 : (coarse * 256 + values[fine]) / 65535;
      return (part - 0.5) * r[type] * (invert ? -1 : 1);
    };
    return { pan: get('pan', place.invertPan), tilt: get('tilt', place.invertTilt) };
  }

  /** Zet { pan, tilt } in graden in een kopie van de kanaalwaarden. */
  function write(profile, place, values, angles) {
    const r = ranges(profile);
    const next = [...values];
    for (const [type, invert] of [['pan', place.invertPan], ['tilt', place.invertTilt]]) {
      const part = clamp(0.5 + (angles[type] * (invert ? -1 : 1)) / r[type], 0, 1);
      const fine = index(profile, `${type}_fine`);
      if (fine < 0) next[index(profile, type)] = Math.round(part * 255);
      else {
        const v = Math.round(part * 65535);
        next[index(profile, type)] = v >> 8;
        next[fine] = v & 255;
      }
    }
    return next;
  }

  /** Graden om op een punt te schijnen. Met `current` de kortste weg, anders telkens dezelfde stand. */
  function solve(profile, place, [tx, ty, tz = 0], current) {
    const r = ranges(profile);
    const dx = tx - place.x;
    const dy = ty - place.y;
    const along = place.hang === 'floor' ? tz - place.z : place.z - tz;
    const flat = Math.hypot(dx, dy);
    const tilt = Math.atan2(flat, along) / RAD;
    const pan = flat < 1e-6 ? current?.pan ?? 0 : norm(turn(place) * (Math.atan2(dx, -dy) / RAD - place.rotation));
    const options = [];
    for (const [p, t] of [[pan, tilt], [pan + 180, -tilt]]) {
      for (let k = -2; k <= 2; k++) {
        if (Math.abs(p + 360 * k) <= r.pan / 2 && Math.abs(t) <= r.tilt / 2) options.push({ pan: p + 360 * k, tilt: t });
      }
    }
    if (!options.length) return { pan: clamp(pan, -r.pan / 2, r.pan / 2), tilt: clamp(tilt, -r.tilt / 2, r.tilt / 2), reachable: false };
    const from = current ?? options.find((o) => o.pan === pan) ?? options[0];
    const cost = (o) => Math.abs(o.pan - from.pan) + Math.abs(o.tilt - from.tilt);
    return { ...options.reduce((a, b) => (cost(b) < cost(a) ? b : a)), reachable: true };
  }

  /** Richt op een punt en geeft nieuwe kanaalwaarden. */
  const aim = (profile, place, values, target, short = true) =>
    write(profile, place, values, solve(profile, place, target, short ? read(profile, place, values) : undefined));

  /** Horizontale richting van de straal. */
  const heading = (place, { pan, tilt }) => norm(place.rotation + turn(place) * pan + (tilt < 0 ? 180 : 0));

  /** Waar de straal op hoogte z uitkomt: { x, y, hit }. hit = false: hij raakt die hoogte niet (binnen 50 m). */
  function spot(place, angles, z = 0) {
    const along = place.hang === 'floor' ? z - place.z : place.z - z;
    const tilt = Math.abs(angles.tilt);
    const flat = tilt < 90 ? along * Math.tan(tilt * RAD) : Infinity;
    const hit = along > 0 && flat < 50;
    const az = heading(place, angles) * RAD;
    const d = hit ? flat : 2;
    return { x: place.x + Math.sin(az) * d, y: place.y - Math.cos(az) * d, hit };
  }

  /** Plaatsing zo draaien dat de huidige stand op het opgegeven punt uitkomt. */
  function calibrate(place, angles, [tx, ty]) {
    const wanted = Math.atan2(tx - place.x, -(ty - place.y)) / RAD;
    return { ...place, rotation: Math.round(norm(wanted - heading({ ...place, rotation: 0 }, angles)) * 10) / 10 };
  }

  const api = { PAN_RANGE, TILT_RANGE, ranges, canAim, read, write, solve, aim, spot, heading, calibrate };
  if (typeof module === 'object') module.exports = api;
  else root.Aim = api;
})(globalThis);
