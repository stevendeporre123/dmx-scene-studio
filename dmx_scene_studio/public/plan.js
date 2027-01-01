'use strict';
/* global h, $, api, run, toast, openForm, confirmDelete, swatch, data, profileOf, cssColor, channelRow, sendRaw, editScene, makeTable, tables, text, node, acts, btn, Aim */

const SVG = 'http://www.w3.org/2000/svg';
function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) el.setAttribute(k, v);
  el.append(...children);
  return el;
}

const placeOf = (f) => data.plan.places[f.id];
const isHead = (f) => Aim.canAim(profileOf(f));
const wledOf = (id) => data.wled.find((d) => d.id === id);
const round2 = (v) => Math.round(v * 100) / 100;
const metres = (v) => `${String(round2(v)).replace('.', ',')} m`;
const stripLength = (strip) => strip.points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - strip.points[i][0], p[1] - strip.points[i][1]), 0);

/**
 * Tekent de plattegrond in `host`.
 * mode(): 'place' (slepen verplaatst) of 'aim' (slepen richt). valuesOf(f): kanaalwaarden om te tonen.
 * selected: Set met id's van de heads die een klik op de vloer volgen. onAim(fixtures, [x, y]).
 */
function planView(host, { mode, valuesOf, selected, onAim, aimZ, stripLabel, shown = () => true }) {
  const svg = s('svg', { role: 'group', 'aria-label': 'Plattegrond' });
  host.classList.add('plan');
  host.replaceChildren(svg);
  let scale = 1; // pixels per meter
  let drag = null;

  const px = (x, y) => [x * scale, y * scale];
  const at = (e) => {
    const box = svg.getBoundingClientRect();
    return [(e.clientX - box.left) / scale, (e.clientY - box.top) / scale];
  };
  const inside = ([x, y]) => [round2(Math.max(0, Math.min(data.plan.width, x))), round2(Math.max(0, Math.min(data.plan.depth, y)))];
  const heads = () => data.fixtures.filter((f) => placeOf(f) && isHead(f) && shown(f));
  const chosen = () => heads().filter((f) => selected.has(f.id));
  const spotOf = (f) => Aim.spot(placeOf(f), Aim.read(profileOf(f), placeOf(f), valuesOf(f)), aimZ?.() ?? 0);

  function beam(from, to, color, dark, extra = '') {
    const [x1, y1] = px(from.x, from.y);
    const [x2, y2] = px(to.x, to.y);
    const r = Math.max(10, 0.35 * scale);
    const d = Math.hypot(x2 - x1, y2 - y1);
    const g = s('g', { class: `beam ${dark ? 'dark' : ''} ${extra}`, style: `--c:${color}` });
    if (d > r) {
      const nx = (-(y2 - y1) / d) * r;
      const ny = ((x2 - x1) / d) * r;
      g.append(s('path', { d: `M${x1} ${y1}L${x2 + nx} ${y2 + ny}L${x2 - nx} ${y2 - ny}Z` }));
    }
    g.append(s('circle', { cx: x2, cy: y2, r }));
    return g;
  }

  function draw() {
    if (!data) return; // nog aan het laden
    const { width, depth, image, strips } = data.plan;
    const room = host.clientWidth;
    if (!room) return;
    scale = Math.min(room / width, Math.max(260, innerHeight * (host.closest('dialog') ? 0.42 : 0.62)) / depth);
    const [W, H] = px(width, depth);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    const focus = svg.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    const placing = mode() === 'place';
    host.classList.toggle('aiming', !placing);
    const items = [s('rect', { class: 'floor', width: W, height: H })];
    if (image) items.push(s('image', { href: `api/plan/image?v=${image.rev}`, width: W, height: H, preserveAspectRatio: 'none' }));
    const grid = [];
    const step = Math.max(width, depth) > 30 ? 5 : 1;
    for (let x = step; x < width; x += step) grid.push(`M${x * scale} 0V${H}`);
    for (let y = step; y < depth; y += step) grid.push(`M0 ${y * scale}H${W}`);
    items.push(s('path', { class: 'grid', d: grid.join('') }));

    for (const strip of strips) {
      const points = strip.points.map((p) => px(...p).join()).join(' ');
      const d = wledOf(strip.device);
      const label = stripLabel?.(strip) ?? (d?.online ? d.active : null);
      const lit = label && !['Uit', 'None'].includes(label);
      const g = s('g', { class: `strip ${lit ? 'lit' : ''} ${placing ? 'can' : ''}`, 'data-key': `strip:${strip.id}`, ...(placing ? { tabindex: 0, role: 'button', 'aria-label': `Ledstrip ${strip.name}` } : {}) },
        s('polyline', { class: 'hit', points }), s('polyline', { class: 'line', points }));
      const [lx, ly] = px((strip.points[0][0] + strip.points[1][0]) / 2, (strip.points[0][1] + strip.points[1][1]) / 2);
      g.append(s('text', { x: lx, y: ly + (ly > H - 24 ? -10 : 20) }, lit && label !== 'None' ? `${strip.name}: ${label}` : strip.name));
      if (placing) strip.points.forEach((p, i) => g.append(s('circle', { class: 'node', cx: p[0] * scale, cy: p[1] * scale, r: 7, 'data-key': `node:${strip.id}:${i}` })));
      items.push(g);
    }

    const handles = [];
    for (const f of data.fixtures) {
      const place = placeOf(f);
      if (!place || !shown(f)) continue;
      const color = cssColor(profileOf(f), valuesOf(f));
      const dark = color === '#000000';
      const head = isHead(f);
      const to = head ? spotOf(f) : place.target && { x: place.target[0], y: place.target[1] };
      if (to) {
        items.push(beam(place, to, color, dark, to.hit === false ? 'miss' : ''));
        if (head ? !placing : placing) {
          const [cx, cy] = px(to.x, to.y);
          handles.push([selected?.has(f.id), s('g', { class: `handle ${selected?.has(f.id) ? 'on' : ''}`, 'data-key': `aim:${f.id}` },
            s('circle', { class: 'hit', cx, cy, r: 16 }), s('path', { d: `M${cx - 9} ${cy}H${cx + 9}M${cx} ${cy - 9}V${cy + 9}` }), s('circle', { class: 'ring', cx, cy, r: 6 }))]);
        }
      } else if (!dark) items.push(s('circle', { class: 'glow', style: `--c:${color}`, cx: place.x * scale, cy: place.y * scale, r: Math.max(18, 0.5 * scale) }));
    }
    for (const f of data.fixtures) {
      const place = placeOf(f);
      if (!place || !shown(f)) continue;
      const head = isHead(f);
      const can = placing || head;
      const [cx, cy] = px(place.x, place.y);
      const color = cssColor(profileOf(f), valuesOf(f));
      const on = !placing && selected?.has(f.id);
      const g = s('g', { class: `lamp ${can ? 'can' : ''} ${on ? 'on' : ''}`, 'data-key': `lamp:${f.id}`, ...(can ? { tabindex: 0, role: 'button', 'aria-label': f.name } : {}), ...(can && !placing ? { 'aria-pressed': !!on } : {}) },
        s('circle', { class: 'hit', cx, cy, r: 18 }),
        head ? s('rect', { class: 'body', x: cx - 10, y: cy - 10, width: 20, height: 20, rx: 5, fill: color }) : s('circle', { class: 'body', cx, cy, r: 10, fill: color }));
      if (head) {
        const a = (place.rotation * Math.PI) / 180;
        g.append(s('path', { class: 'nose', d: `M${cx + Math.sin(a) * 10} ${cy - Math.cos(a) * 10}l${Math.sin(a) * 6} ${-Math.cos(a) * 6}` }));
      }
      g.append(s('text', { x: cx, y: cy > H - 34 ? cy - 17 : cy + 27 }, f.name));
      items.push(g);
    }
    handles.sort((a, b) => a[0] - b[0]);
    svg.replaceChildren(...items, ...handles.map((x) => x[1]));
    if (focus) svg.querySelector(`[data-key="${focus}"]`)?.focus();
  }

  const fixture = (id) => data.fixtures.find((f) => f.id === id);
  const select = (f, add) => {
    if (!add) selected.clear();
    if (add && selected.has(f.id)) selected.delete(f.id);
    else selected.add(f.id);
  };

  function activate(key, add) {
    const [kind, id] = key.split(':');
    if (kind === 'lamp' && mode() === 'aim') {
      select(fixture(id), add);
      onAim?.([], null);
      draw();
    } else if (kind === 'lamp') editPlace(fixture(id));
    else if (kind === 'strip' || kind === 'node') editStrip(data.plan.strips.find((x) => x.id === id));
  }

  svg.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    const key = e.target.closest('[data-key]')?.dataset.key ?? '';
    const [kind, id, n] = key.split(':');
    const placing = mode() === 'place';
    const start = at(e);
    if (kind === 'aim') {
      const f = fixture(id);
      if (isHead(f)) {
        // Van meerdere gekozen heads op hetzelfde punt beweegt de hele groep mee.
        if (!selected.has(id)) select(f, false);
        drag = { move: (p) => onAim(chosen(), p) };
      } else drag = { move: (p) => (placeOf(f).target = p), done: () => savePlace(f) };
    } else if (placing && kind === 'lamp') {
      const place = placeOf(fixture(id));
      const off = [place.x - start[0], place.y - start[1]];
      drag = { key, move: (p) => ([place.x, place.y] = p), off, done: () => savePlace(fixture(id)) };
    } else if (placing && kind === 'node') {
      const strip = data.plan.strips.find((x) => x.id === id);
      drag = { key, move: (p) => (strip.points[n] = p), done: () => saveStrip(strip) };
    } else if (placing && kind === 'strip') {
      const strip = data.plan.strips.find((x) => x.id === id);
      const old = strip.points.map((p) => [...p]);
      drag = { key, free: true, move: (p) => (strip.points = old.map(([x, y]) => inside([x + p[0] - start[0], y + p[1] - start[1]]))), done: () => saveStrip(strip) };
    } else if (!placing && kind === 'lamp') drag = { key };
    else if (!placing && chosen().length) drag = { move: (p) => onAim(chosen(), p), now: true };
    if (!drag) return;
    e.preventDefault();
    svg.setPointerCapture(e.pointerId);
    Object.assign(drag, { x: e.clientX, y: e.clientY, add: e.shiftKey || e.ctrlKey || e.metaKey });
    if (drag.now) step(e);
  });
  function step(e) {
    const p = at(e);
    drag.moved = true;
    if (!drag.move) return;
    const q = drag.off ? [p[0] + drag.off[0], p[1] + drag.off[1]] : p;
    drag.move(drag.free ? q : inside(q));
    draw();
  }
  svg.addEventListener('pointermove', (e) => {
    if (!drag || (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4)) return;
    step(e);
  });
  const finish = (e) => {
    const d = drag;
    drag = null;
    if (!d) return;
    if (d.moved) run(async () => d.done?.())();
    else if (d.key && e.type === 'pointerup') activate(d.key, d.add);
  };
  svg.addEventListener('pointerup', finish);
  svg.addEventListener('pointercancel', finish);
  svg.addEventListener('keydown', (e) => {
    const key = e.target.dataset?.key;
    if (!key || !['Enter', ' '].includes(e.key)) return;
    e.preventDefault();
    activate(key, e.shiftKey);
  });
  new ResizeObserver(draw).observe(host);
  return { draw: () => drag || draw(), redraw: draw, heads, chosen };
}

const savePlace = (f, place = placeOf(f)) => api('PUT', `plan/places/${f.id}`, place);
const saveStrip = ({ id, ...strip }) => (id ? api('PUT', `plan/strips/${id}`, strip) : api('POST', 'plan/strips', strip));

// ---- modals ----
const numberInput = (value, min, max, step = 0.01) => h('input', { type: 'number', min, max, step, required: true, value });
const pair = (...labels) => h('div', { className: 'pair' }, labels);

function editRoom() {
  const { plan } = data;
  const width = numberInput(plan.width, 0.5, 100);
  const depth = numberInput(plan.depth, 0.5, 100);
  const height = numberInput(plan.height, 0.5, 100);
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
  const info = h('p', { className: 'hint' });
  const remove = h('input', { type: 'checkbox' });
  let ratio = null;
  const fit = () => ratio && (depth.value = round2(width.value * ratio));
  file.addEventListener('change', run(async () => {
    ratio = null;
    if (!file.files[0]) return;
    const img = await createImageBitmap(file.files[0]).catch(() => { throw new Error('Deze afbeelding kan niet gelezen worden'); });
    ratio = img.height / img.width;
    img.close();
    fit();
    info.textContent = 'De diepte volgt nu uit de breedte. Meet de breedte van de hele afbeelding, dus ook de witte rand.';
  }));
  width.addEventListener('input', fit);
  openForm('#d-plan', 'Ruimte', [
    pair(h('label', {}, 'Breedte (m)', width), h('label', {}, 'Diepte (m)', depth), h('label', {}, 'Hoogte (m)', height)),
    h('label', {}, 'Plan als achtergrond (PNG, JPG of WebP, optioneel)', file),
    info,
    plan.image ? h('label', { className: 'switch' }, remove, 'Huidige achtergrond verwijderen') : null,
  ].filter(Boolean), {
    onSave: async () => {
      if (file.files[0]) {
        const res = await fetch('api/plan/image', { method: 'PUT', headers: { 'content-type': file.files[0].type }, body: file.files[0] });
        if (!res.ok) throw new Error(res.status === 413 ? 'De afbeelding is te groot (maximaal 12 MB)' : (await res.json().catch(() => ({}))).message ?? `Fout ${res.status}`);
      } else if (remove.checked) await api('DELETE', 'plan/image');
      await api('PUT', 'plan', { width: Number(width.value), depth: Number(depth.value), height: Number(height.value) });
    },
  });
}

function editPlace(f) {
  const { plan } = data;
  const old = placeOf(f);
  const head = isHead(f);
  const place = old ?? { x: round2(plan.width / 2), y: round2(plan.depth / 2), z: plan.height, rotation: 0, hang: 'ceiling', invertPan: false, invertTilt: false };
  const x = numberInput(place.x, 0, plan.width);
  const y = numberInput(place.y, 0, plan.depth);
  const z = numberInput(place.z, 0, 100);
  const hang = h('select', {}, h('option', { value: 'ceiling' }, 'Hangt, lens naar onder'), h('option', { value: 'floor' }, 'Staat, lens naar boven'));
  hang.value = place.hang;
  hang.addEventListener('change', () => (z.value = hang.value === 'floor' ? 0 : plan.height));
  const rotation = numberInput(place.rotation, -360, 360, 0.1);
  const invertPan = h('input', { type: 'checkbox', checked: place.invertPan });
  const invertTilt = h('input', { type: 'checkbox', checked: place.invertTilt });
  const aimed = h('input', { type: 'checkbox', checked: !!place.target });
  const read = () => ({
    x: Number(x.value), y: Number(y.value), z: Number(z.value), hang: hang.value, rotation: Number(rotation.value), invertPan: invertPan.checked, invertTilt: invertTilt.checked,
    ...(!head && aimed.checked ? { target: place.target ?? [round2(Math.min(plan.width, place.x + 1)), place.y] } : {}),
  });
  openForm('#d-plan', `"${f.name}" op de plattegrond`, [
    pair(h('label', {}, 'Van links (m)', x), h('label', {}, 'Van boven (m)', y), h('label', {}, 'Hoogte (m)', z)),
    ...(head ? [
      pair(h('label', {}, 'Montage', hang), h('label', {}, 'Richting bij pan in het midden (°)', rotation)),
      h('p', { className: 'hint' }, '0° is naar boven op het plan, 90° naar rechts. Ken je de richting niet, gebruik dan "Kalibreren" bij Richten.'),
      h('label', { className: 'switch' }, invertPan, 'Pan omkeren'),
      h('label', { className: 'switch' }, invertTilt, 'Tilt omkeren'),
    ] : [
      h('label', { className: 'switch' }, aimed, 'Schijnt schuin naar een punt'),
      h('p', { className: 'hint' }, 'Sleep daarna het kruisje op het plan naar de plek waar het licht valt.'),
    ]),
  ], {
    extra: old ? h('button', { type: 'button', className: 'danger', onclick: run(async () => { await api('PUT', `plan/places/${f.id}`, null); $('#d-plan').close(); }) }, 'Van het plan halen') : null,
    onSave: () => savePlace(f, read()),
  });
}

function editStrip(strip) {
  const { plan } = data;
  const name = h('input', { required: true, maxLength: 60, value: strip?.name ?? `Ledstrip ${plan.strips.length + 1}` });
  const device = h('select', {}, h('option', { value: '' }, 'Niet gekoppeld'), data.wled.map((d) => h('option', { value: d.id }, d.name)));
  if (strip?.device && !wledOf(strip.device)) device.append(h('option', { value: strip.device }, `${strip.device} (niet gevonden)`));
  device.value = strip ? strip.device ?? '' : data.wled.length === 1 ? data.wled[0].id : '';
  const z = numberInput(strip?.z ?? 0, 0, 100);
  const list = h('div', { className: 'points' });
  const sync = () => list.querySelectorAll('button').forEach((b) => (b.disabled = list.children.length <= 2));
  const addPoint = ([px, py]) => {
    const row = h('div', { className: 'row' }, h('label', {}, 'Van links (m)', numberInput(px, 0, plan.width)), h('label', {}, 'Van boven (m)', numberInput(py, 0, plan.depth)),
      h('button', { type: 'button', 'aria-label': 'Punt verwijderen', onclick: () => { row.remove(); sync(); } }, 'Verwijder'));
    row.read = () => [...row.querySelectorAll('input')].map((i) => Number(i.value));
    list.append(row);
    sync();
  };
  (strip?.points ?? [[round2(plan.width * 0.25), round2(plan.depth * 0.5)], [round2(plan.width * 0.75), round2(plan.depth * 0.5)]]).forEach(addPoint);
  openForm('#d-plan', strip ? `Ledstrip "${strip.name}"` : 'Nieuwe ledstrip', [
    h('label', {}, 'Naam', name),
    h('label', {}, 'WLED-toestel', device),
    data.wled.length ? null : h('p', { className: 'hint' }, 'Geen toestellen gevonden. Ze verschijnen hier zodra ze in de app WLED Studio staan.'),
    h('label', {}, 'Hoogte (m)', z),
    h('p', { className: 'hint' }, 'De strip loopt van punt naar punt. Je kunt de punten ook op het plan verslepen.'),
    list,
    h('div', {}, h('button', { type: 'button', onclick: () => { const p = list.lastChild.read(); addPoint([p[0], Math.min(plan.depth, p[1] + 1)]); } }, 'Hoekpunt toevoegen')),
  ].filter(Boolean), {
    onSave: () => saveStrip({ id: strip?.id, name: name.value.trim(), device: device.value || null, z: Number(z.value), points: [...list.children].map((r) => r.read()) }),
  });
}

/** Schuifregelaar in graden voor pan of tilt. */
function angleRow(label, range, value, onChange) {
  const max = range / 2;
  const input = h('input', { type: 'range', min: -max, max, step: 0.1, value, 'aria-label': label });
  const num = h('input', { type: 'number', min: -max, max, step: 0.1, value: Math.round(value * 10) / 10, 'aria-label': `${label}, graden` });
  const apply = (from, to) => {
    const v = Math.max(-max, Math.min(max, Number(from.value) || 0));
    to.value = v;
    onChange(v);
  };
  input.addEventListener('input', () => apply(input, num));
  num.addEventListener('input', () => apply(num, input));
  const row = h('div', { className: 'channel' }, h('span', {}, `${label} (°)`), input, num);
  row.show = (v) => {
    if (row.contains(document.activeElement)) return;
    input.value = v;
    num.value = Math.round(v * 10) / 10;
  };
  return row;
}

const sendValues = (f, values) => {
  data.state.values[f.id] = values;
  sendRaw(values.map((v, i) => [f.universe, f.address + i, v]));
};

function angleRows(f) {
  const p = profileOf(f);
  const now = () => Aim.read(p, placeOf(f), data.state.values[f.id]);
  const r = Aim.ranges(p);
  const rows = ['pan', 'tilt'].map((type) => angleRow(type === 'pan' ? 'Pan' : 'Tilt', r[type], now()[type],
    (v) => { sendValues(f, Aim.write(p, placeOf(f), data.state.values[f.id], { ...now(), [type]: v })); mainPlan.draw(); }));
  return { rows, refresh: () => rows.forEach((row, i) => row.show(now()[['pan', 'tilt'][i]])) };
}

function calibrate(f) {
  const to = Aim.spot(placeOf(f), Aim.read(profileOf(f), placeOf(f), data.state.values[f.id]), aimHeight());
  const x = numberInput(round2(Math.max(0, Math.min(data.plan.width, to.x))), 0, data.plan.width);
  const y = numberInput(round2(Math.max(0, Math.min(data.plan.depth, to.y))), 0, data.plan.depth);
  openForm('#d-plan', `"${f.name}" kalibreren`, [
    h('p', {}, '1. Kies een plek op de vloer die je in de ruimte kunt aanwijzen, minstens een meter naast de head.'),
    pair(h('label', {}, 'Van links (m)', x), h('label', {}, 'Van boven (m)', y)),
    h('p', {}, '2. Draai tot de straal echt op die plek staat.'),
    h('div', { className: 'angles' }, angleRows(f).rows),
    h('p', { className: 'hint' }, 'Beweegt de head daarna gespiegeld als je hem op het plan richt? Vink dan "Pan omkeren" aan bij Plaatsen en kalibreer opnieuw.'),
  ], {
    save: 'Straal staat op de plek',
    onSave: async () => {
      const point = [Number(x.value), Number(y.value)];
      if (Math.hypot(point[0] - placeOf(f).x, point[1] - placeOf(f).y) < 0.3) throw new Error('Kies een plek verder van de head: recht eronder is de richting niet te bepalen');
      await savePlace(f, Aim.calibrate(placeOf(f), Aim.read(profileOf(f), placeOf(f), data.state.values[f.id]), point));
      toast(`"${f.name}" gekalibreerd`);
    },
  });
}

// ---- tab Plattegrond ----
const planSelected = new Set();
let planMode = 'place';
let mainPlan;
let angles = null; // { id, refresh } van de head waarvan de regelaars getoond worden
const aimHeight = () => Number($('#aim-height').value) || 0;

function renderAngles() {
  const [f, ...more] = mainPlan.chosen();
  const key = planMode === 'aim' && f && !more.length ? `${f.id} ${JSON.stringify(placeOf(f))} ${f.profileId}` : null;
  if (key && angles?.key === key) return angles.refresh();
  const box = $('#plan-angles');
  if (!key) {
    angles = null;
    box.replaceChildren();
    return;
  }
  angles = { key, ...angleRows(f) };
  box.replaceChildren(h('strong', {}, f.name), ...angles.rows, h('div', {}, btn('Kalibreren', () => calibrate(f))));
}

function renderPlan() {
  const { plan, fixtures } = data;
  const loose = fixtures.filter((f) => !placeOf(f));
  const heads = mainPlan.heads();
  for (const id of planSelected) if (!heads.some((f) => f.id === id)) planSelected.delete(id);
  document.querySelectorAll('[data-plan-mode]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.planMode === planMode));
  $('#plan-place').hidden = planMode !== 'place';
  $('#plan-aim').hidden = planMode !== 'aim';
  $('#plan-all').disabled = !heads.length;
  $('#plan-hint').textContent = planMode === 'place'
    ? 'Sleep lampen en ledstrips naar hun plek. Klik erop voor hoogte, montage en andere gegevens.'
    : heads.length
      ? 'Kies één of meer moving heads (Shift voor meerdere) en klik of sleep op de vloer. De spots volgen meteen.'
      : 'Er staan nog geen moving heads op het plan. Een armatuur kan richten als zijn profiel een pan- en een tiltkanaal heeft.';
  $('#plan-loose').hidden = planMode !== 'place' || !loose.length;
  $('#plan-loose').replaceChildren('Nog niet geplaatst: ', ...loose.map((f) => btn(f.name, () => editPlace(f))));
  tables.strips.clear().rows.add(plan.strips).draw(false);
  mainPlan.draw();
  renderAngles();
}

function renderPlanState() {
  mainPlan.draw();
  renderAngles();
}

function initPlan() {
  makeTable('strips', 'Nog geen ledstrips op het plan.', [
    { title: 'Ledstrip', render: text((x) => x.name) },
    { title: 'WLED-toestel', render: text((x) => (x.device ? wledOf(x.device)?.name ?? `${x.device} (niet gevonden)` : 'Niet gekoppeld')) },
    { title: 'Nu', render: text((x) => { const d = wledOf(x.device); return !d ? '' : !d.online ? 'Offline' : d.active === 'None' ? 'Geen preset' : d.active; }) },
    { title: 'Lengte op plan', render: (d, type, x) => (type === 'display' ? metres(stripLength(x)) : stripLength(x)) },
    { title: '', orderable: false, render: node((x) => acts(
      btn('Bewerk', () => editStrip(x)),
      btn('Verwijder', () => confirmDelete(`Ledstrip "${x.name}"`, `plan/strips/${x.id}`), 'danger'),
    )) },
  ], [[0, 'asc']]);
  mainPlan = planView($('#plan'), {
    mode: () => planMode, valuesOf: (f) => data.state.values[f.id], selected: planSelected, aimZ: () => aimHeight(),
    onAim(list, point) {
      for (const f of list) sendValues(f, Aim.aim(profileOf(f), placeOf(f), data.state.values[f.id], [...point, aimHeight()]));
      renderAngles();
    },
  });
  document.querySelectorAll('[data-plan-mode]').forEach((b) => (b.onclick = () => {
    planMode = b.dataset.planMode;
    if (planMode === 'aim' && !planSelected.size) mainPlan.heads().forEach((f) => planSelected.add(f.id));
    renderPlan();
  }));
  $('#plan-all').onclick = () => {
    mainPlan.heads().forEach((f) => planSelected.add(f.id));
    renderPlan();
  };
  $('#aim-height').oninput = () => mainPlan.draw();
  $('#plan-room').onclick = editRoom;
  $('#new-strip').onclick = () => editStrip();
  $('#plan-scene').onclick = run(() => editScene());
}
