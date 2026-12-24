'use strict';
const $ = (sel, root = document) => root.querySelector(sel);

/** Bouwt een element; tekst gaat altijd via textContent, dus namen kunnen geen HTML injecteren. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style' || k.startsWith('aria-') || k === 'list') el.setAttribute(k, v);
    else if (v !== undefined) el[k] = v;
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined));
  return el;
}

let data; // volledige configuratie van de server
let ws;

async function api(method, url, body) {
  const res = await fetch(`api/${url}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.message || `Fout ${res.status}`);
  return out;
}

let toastTimer;
function toast(message, bad = false) {
  const el = $('#toast');
  el.textContent = message;
  el.className = bad ? 'bad' : '';
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), bad ? 6000 : 2500);
}
const run = (fn) => async (...args) => {
  try {
    await fn(...args);
  } catch (err) {
    toast(err.message, true);
  }
};

const profileOf = (f) => data.profiles.find((p) => p.id === f.profileId);
const sceneById = (id) => data.scenes.find((s) => s.id === id);

// ---- kleuren ----
const byType = (profile, type) => profile.channels.findIndex((c) => c.type === type);
const hex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(Math.min(255, v)).toString(16).padStart(2, '0')).join('');

/** Benadering van de kleur die een spot toont, voor de kleurvakjes. */
function cssColor(profile, values) {
  const v = (type) => values[byType(profile, type)] ?? 0;
  const dim = byType(profile, 'dimmer') < 0 ? 1 : v('dimmer') / 255;
  const mono = !profile.channels.some((c) => ['red', 'green', 'blue', 'white', 'amber', 'uv', 'warm', 'cool'].includes(c.type));
  if (mono) return hex(255 * dim, 214 * dim, 160 * dim);
  const w = v('white'), a = v('amber'), ww = v('warm'), cw = v('cool'), uv = v('uv');
  return hex(
    (v('red') + w + a + ww + cw * 0.85 + uv * 0.4) * dim,
    (v('green') + w * 0.95 + a * 0.6 + ww * 0.75 + cw * 0.92) * dim,
    (v('blue') + w * 0.9 + ww * 0.45 + cw + uv) * dim,
  );
}
const swatch = (color, title) => h('span', { className: 'swatch', style: `background:${color}`, title });

// ---- schuifregelaar voor één kanaal ----
function channelRow(label, value, onChange, ranges) {
  const range = h('input', { type: 'range', min: 0, max: 255, value, 'aria-label': label });
  const num = h('input', { type: 'number', min: 0, max: 255, value, 'aria-label': `${label}, waarde` });
  const pickRange = (v) => ranges.findLastIndex((r) => v >= r.from);
  const select = ranges?.length
    ? h('select', { 'aria-label': `${label}, functie`, onchange: () => apply(ranges[select.value].from) },
      ranges.map((r, i) => h('option', { value: i }, r.label)))
    : null;
  const show = (v) => {
    range.value = v;
    if (document.activeElement !== num) num.value = v;
    if (select) select.value = pickRange(v);
  };
  const apply = (v) => {
    v = Math.max(0, Math.min(255, Math.round(Number(v) || 0)));
    show(v);
    onChange(v);
  };
  range.addEventListener('input', () => apply(range.value));
  num.addEventListener('input', () => apply(num.value));
  num.addEventListener('blur', () => (num.value = range.value));
  show(value);
  const row = h('div', { className: 'channel' }, h('span', { title: label }, label), range, num, select);
  row.show = show;
  return row;
}

const sendRaw = (channels) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'set', channels }));

// ---- modals ----
/** Opent een formulier in een modal. onSave mag een fout gooien: die verschijnt in de modal. */
function openForm(id, title, body, { save = 'Opslaan', onSave, onCancel, danger, extra }) {
  const dialog = $(id);
  const form = $('form', dialog);
  const error = h('span', { className: 'error', role: 'alert' });
  const submit = h('button', { className: danger ? 'danger' : 'primary', value: 'save' }, save);
  let saved = false;
  form.replaceChildren(
    h('h2', {}, title),
    h('div', { className: 'body' }, body),
    h('div', { className: 'foot' }, extra, error, h('span', { className: 'gap' }),
      h('button', { type: 'button', onclick: () => dialog.close() }, 'Annuleren'), submit),
  );
  form.onsubmit = async (e) => {
    e.preventDefault();
    submit.disabled = true;
    error.textContent = '';
    try {
      await onSave();
      saved = true;
      dialog.close();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  };
  dialog.onclose = () => {
    if (!saved) onCancel?.();
  };
  dialog.showModal();
}

const confirmDelete = (what, url) =>
  openForm('#d-confirm', 'Verwijderen', h('p', {}, `${what} verwijderen? Dit kan niet ongedaan gemaakt worden.`), {
    save: 'Verwijderen', danger: true, onSave: () => api('DELETE', url),
  });

// ---- scene-editor ----
function startValues(fixture) {
  const p = profileOf(fixture);
  const current = [...data.state.values[fixture.id]];
  if (cssColor(p, current) !== '#000000') return current;
  // De spot staat uit: begin met een zichtbare, warme kleur in plaats van zwart.
  const start = { dimmer: 255, red: 255, green: 170, blue: 90, warm: 255 };
  return p.channels.map((c) => start[c.type] ?? c.default);
}

async function editScene(scene, isCopy = false) {
  const isNew = !scene || isCopy;
  const before = await api('GET', 'snapshot');
  const name = h('input', { required: true, maxLength: 60, value: isCopy ? `${scene.name} kopie` : scene?.name ?? '' });
  const icon = h('input', { value: scene?.icon || 'mdi:spotlight-beam', pattern: 'mdi:[a-z0-9\\-]+', title: 'Bijvoorbeeld mdi:spotlight-beam' });
  const fade = h('input', { type: 'number', min: 0, max: 600, step: 0.1, required: true, value: scene?.fade ?? data.settings.defaultFade });
  const live = h('input', { type: 'checkbox', checked: true });

  const cards = data.fixtures.map((f) => {
    const p = profileOf(f);
    const stored = scene?.values[f.id];
    const values = stored ? p.channels.map((c, i) => stored[i] ?? c.default) : startValues(f);
    const include = h('input', { type: 'checkbox', checked: !scene || !!stored });
    const preview = swatch(cssColor(p, values), 'Kleur');
    const rgb = ['red', 'green', 'blue'].map((t) => byType(p, t));
    const picker = rgb.every((i) => i >= 0)
      ? h('input', { type: 'color', 'aria-label': `Kleur van ${f.name}`, oninput: () => pick(picker.value) })
      : null;

    const push = (idx) => live.checked && include.checked && sendRaw(idx.map((i) => [f.universe, f.address + i, values[i]]));
    const refresh = () => {
      preview.style.background = cssColor(p, values);
      if (picker) picker.value = hex(...rgb.map((i) => values[i]));
    };
    const change = (idx, vals) => {
      idx.forEach((i, n) => (values[i] = vals[n]));
      refresh();
      push(idx);
    };
    const rows = p.channels.map((c, i) => channelRow(c.name, values[i], (v) => change([i], [v]), c.ranges));
    const pick = (color) => {
      const idx = [...rgb];
      const vals = [1, 3, 5].map((n) => parseInt(color.slice(n, n + 2), 16));
      const dim = byType(p, 'dimmer');
      if (dim >= 0 && values[dim] === 0) {
        idx.push(dim);
        vals.push(255);
      }
      change(idx, vals);
      idx.forEach((i) => rows[i].show(values[i]));
    };
    const channels = h('div', { className: 'channels' }, rows);
    const toggle = () => {
      channels.hidden = !include.checked;
      if (picker) picker.disabled = !include.checked;
    };
    include.addEventListener('change', () => {
      toggle();
      if (include.checked) pushAll();
      else if (live.checked) {
        const old = before.values[f.universe];
        sendRaw(values.map((_, i) => [f.universe, f.address + i, old?.[f.address + i - 1] ?? 0]));
      }
    });
    const pushAll = () => push(values.map((_, i) => i));
    toggle();
    refresh();
    const el = h('div', { className: 'fixture' },
      h('div', { className: 'fixture-head' }, preview, h('label', { className: 'switch' }, include, f.name), picker), channels);
    return { f, el, include, values, pushAll };
  });

  const undo = () => api('POST', 'snapshot', before);
  live.addEventListener('change', run(async () => {
    if (live.checked) cards.forEach((c) => c.pushAll());
    else await undo();
  }));

  const body = [
    h('div', { className: 'cols' }, h('label', {}, 'Naam', name), h('label', {}, 'Pictogram in Home Assistant', icon), h('label', {}, 'Fade (seconden)', fade)),
    h('p', { className: 'hint' }, 'Uitgevinkte armaturen blijven zoals ze zijn wanneer je de scene oproept.'),
    ...cards.map((c) => c.el),
  ];
  openForm('#d-scene', isNew ? 'Nieuwe scene' : `Scene "${scene.name}"`, body, {
    extra: h('label', { className: 'switch' }, live, 'Live op de spots'),
    onCancel: run(undo),
    onSave: async () => {
      const values = Object.fromEntries(cards.filter((c) => c.include.checked).map((c) => [c.f.id, c.values]));
      if (!Object.keys(values).length) throw new Error('Kies minstens één armatuur');
      const payload = { name: name.value.trim(), icon: icon.value, fade: Number(fade.value), values };
      const query = live.checked ? '?activate=1' : '';
      await (isNew ? api('POST', `scenes${query}`, payload) : api('PUT', `scenes/${scene.id}${query}`, payload));
      toast('Scene opgeslagen');
    },
  });
  cards.forEach((c) => c.pushAll());
  if (isNew) name.select();
}

// ---- armatuur ----
function editFixture(f) {
  const next = () => {
    const used = data.fixtures.filter((x) => x.universe === 0).map((x) => x.address + profileOf(x).channels.length);
    return Math.min(512, Math.max(1, ...used));
  };
  const name = h('input', { required: true, maxLength: 60, value: f?.name ?? `Spot ${data.fixtures.length + 1}` });
  const profile = h('select', {}, data.profiles.map((p) => h('option', { value: p.id }, p.name)));
  profile.value = f?.profileId ?? data.fixtures.at(-1)?.profileId ?? data.profiles[0].id;
  const universe = h('input', { type: 'number', min: 0, max: 32767, required: true, value: f?.universe ?? 0 });
  const address = h('input', { type: 'number', min: 1, max: 512, required: true, value: f?.address ?? next() });
  const info = h('p', { className: 'hint' });
  const update = () => {
    const n = data.profiles.find((p) => p.id === profile.value).channels.length;
    const a = Number(address.value);
    info.textContent = `Gebruikt kanaal ${a} tot en met ${a + n - 1}. Stel op de spot zelf hetzelfde DMX-adres in.`;
  };
  profile.addEventListener('change', update);
  address.addEventListener('input', update);
  update();
  openForm('#d-fixture', f ? `Armatuur "${f.name}"` : 'Nieuw armatuur', [
    h('label', {}, 'Naam', name),
    h('label', {}, 'Profiel', profile),
    h('label', {}, 'Universe (de eerste is 0)', universe),
    h('label', {}, 'DMX-startadres', address),
    info,
  ], {
    onSave: () => {
      const payload = { name: name.value.trim(), profileId: profile.value, universe: Number(universe.value), address: Number(address.value) };
      return f ? api('PUT', `fixtures/${f.id}`, payload) : api('POST', 'fixtures', payload);
    },
  });
}

// ---- profiel ----
const rangesToText = (ranges = []) => ranges.map((r) => `${r.from} ${r.label}`).join('; ');
function textToRanges(text, channel) {
  const list = text.split(';').map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = s.match(/^(\d{1,3})\s+(.+)$/);
    if (!m || Number(m[1]) > 255) throw new Error(`Functies van "${channel}": schrijf bv. "0 Uit; 128 Strobe"`);
    return { from: Number(m[1]), label: m[2] };
  }).sort((a, b) => a.from - b.from);
  if (list.length && list[0].from !== 0) list.unshift({ from: 0, label: 'Standaard' });
  return list;
}

function editProfile(p, isCopy = false) {
  const name = h('input', { required: true, maxLength: 60, value: p ? (isCopy ? `${p.name} kopie` : p.name) : '' });
  const list = h('div', { className: 'body', style: 'padding:0' });
  const renumber = () => [...list.children].forEach((r, i) => ($('.nr', r).textContent = i + 1));
  const addRow = (c = { name: '', type: 'other', default: 0 }) => {
    const cname = h('input', { required: true, maxLength: 60, value: c.name, 'aria-label': 'Kanaalnaam' });
    const type = h('select', {
      'aria-label': 'Soort',
      onchange: () => { if (!cname.value) cname.value = data.channelTypes[type.value]; },
    }, Object.entries(data.channelTypes).map(([k, v]) => h('option', { value: k }, v)));
    type.value = c.type;
    const def = h('input', { type: 'number', min: 0, max: 255, required: true, value: c.default, 'aria-label': 'Ruststand' });
    const ranges = h('input', { value: rangesToText(c.ranges), placeholder: '0 Uit; 128 Strobe', 'aria-label': 'Functies' });
    const row = h('div', { className: 'prow' }, h('span', { className: 'nr' }), cname, type, def, ranges,
      h('button', { type: 'button', 'aria-label': 'Kanaal verwijderen', onclick: () => { row.remove(); renumber(); } }, 'Verwijder'));
    row.read = () => {
      const r = textToRanges(ranges.value, cname.value);
      return { name: cname.value.trim(), type: type.value, default: Number(def.value), ...(r.length ? { ranges: r } : {}) };
    };
    list.append(row);
    renumber();
  };
  (p?.channels ?? [undefined]).forEach((c) => addRow(c));
  openForm('#d-profile', p && !isCopy ? `Profiel "${p.name}"` : 'Nieuw profiel', [
    h('label', {}, 'Naam', name),
    h('div', { className: 'prow phead' }, ...['Nr', 'Kanaalnaam', 'Soort', 'Ruststand', 'Functies (optioneel)', ''].map((t) => h('span', {}, t))),
    list,
    h('div', {}, h('button', { type: 'button', onclick: () => addRow() }, 'Kanaal toevoegen')),
  ], {
    onSave: () => {
      const channels = [...list.children].map((r) => r.read());
      if (!channels.length) throw new Error('Voeg minstens één kanaal toe');
      const payload = { name: name.value.trim(), channels };
      return p && !isCopy ? api('PUT', `profiles/${p.id}`, payload) : api('POST', 'profiles', payload);
    },
  });
}

// ---- tabellen ----
const LANG = {
  search: 'Zoeken:', zeroRecords: 'Niets gevonden',
};
const text = (fn) => (row, type, r) => (type === 'display' ? document.createTextNode(fn(r)) : fn(r));
const node = (fn) => (row, type, r) => (type === 'display' ? fn(r) : '');
const acts = (...buttons) => h('div', { className: 'acts' }, buttons);
const btn = (label, onclick, className = '') => h('button', { type: 'button', className, onclick: run(onclick) }, label);

const tables = {};
function makeTable(id, empty, columns, order) {
  tables[id] = new DataTable(`#t-${id}`, {
    data: [], columns: columns.map((c) => ({ data: null, ...c })), order, rowId: 'id', autoWidth: false, paging: false, info: false,
    layout: { topStart: null, topEnd: 'search', bottomStart: null, bottomEnd: null },
    language: { ...LANG, emptyTable: empty },
  });
}
function initTables() {
  makeTable('scenes', 'Nog geen scenes. Maak er een met "Nieuwe scene".', [
    { title: 'Kleuren', orderable: false, render: node((s) => h('div', { className: 'swatches' }, data.fixtures.filter((f) => s.values[f.id])
      .map((f) => swatch(cssColor(profileOf(f), s.values[f.id]), f.name)))) },
    { title: 'Naam', render: text((s) => s.name) },
    { title: 'Fade', render: (d, type, s) => (type === 'display' ? `${String(s.fade).replace('.', ',')} s` : s.fade) },
    { title: '', orderable: false, render: node((s) => acts(
      btn('Activeer', () => api('POST', `scenes/${s.id}/activate`, {}), 'primary'),
      btn('Bewerk', () => editScene(s)),
      btn('Kopieer', () => editScene(s, true)),
      btn('Verwijder', () => confirmDelete(`Scene "${s.name}"`, `scenes/${s.id}`), 'danger'),
    )) },
  ], [[1, 'asc']]);
  makeTable('fixtures', 'Nog geen armaturen.', [
    { title: 'Nu', orderable: false, render: node((f) => swatch(cssColor(profileOf(f), data.state.values[f.id]), 'Huidige kleur')) },
    { title: 'Naam', render: text((f) => f.name) },
    { title: 'Profiel', render: text((f) => profileOf(f).name) },
    { title: 'Universe', render: (d, t, f) => f.universe },
    { title: 'Kanalen', render: (d, type, f) => (type === 'display' ? `${f.address} – ${f.address + profileOf(f).channels.length - 1}` : f.address) },
    { title: '', orderable: false, render: node((f) => acts(
      btn('Bewerk', () => editFixture(f)),
      btn('Verwijder', () => confirmDelete(`Armatuur "${f.name}"`, `fixtures/${f.id}`), 'danger'),
    )) },
  ], [[3, 'asc'], [4, 'asc']]);
  makeTable('profiles', 'Nog geen profielen.', [
    { title: 'Naam', render: text((p) => p.name) },
    { title: 'Kanalen', render: text((p) => p.channels.map((c) => c.name).join(', ')) },
    { title: '', orderable: false, render: node((p) => acts(
      btn('Bewerk', () => editProfile(p)),
      btn('Kopieer', () => editProfile(p, true)),
      btn('Verwijder', () => confirmDelete(`Profiel "${p.name}"`, `profiles/${p.id}`), 'danger'),
    )) },
  ], [[0, 'asc']]);
}

// ---- kanaaltester ----
let testerBefore = null;
async function renderTester() {
  const u = Number($('#tester-universe').value);
  const start = Math.max(1, Math.min(512, Number($('#tester-start').value) || 1));
  const snap = await api('GET', 'snapshot');
  testerBefore ??= snap;
  const values = snap.values[u] ?? [];
  $('#tester-faders').replaceChildren(...Array.from({ length: Math.min(16, 513 - start) }, (_, n) => {
    const addr = start + n;
    return channelRow(`Kanaal ${addr}`, values[addr - 1] ?? 0, (v) => sendRaw([[u, addr, v]]));
  }));
}

// ---- weergave ----
function renderState() {
  const { active, master, values } = data.state;
  tables.scenes.rows().every(function () {
    this.node()?.classList.toggle('active', this.data().id === active);
  });
  tables.fixtures.rows().every(function () {
    const f = this.data();
    const el = this.node() && $('.swatch', this.node());
    if (el && values[f.id]) el.style.background = cssColor(profileOf(f), values[f.id]);
  });
  $('#master-on').checked = master.on;
  if (document.activeElement !== $('#master-level') || !draggingMaster) $('#master-level').value = master.level;
  $('#master-out').textContent = `${Math.round((master.level / 255) * 100)}%`;
}

function renderStatus() {
  const { artnet, mqtt, version } = data.status;
  const chip = (ok, label) => h('span', { className: `chip ${ok ? 'ok' : ''}` }, label);
  $('#chips').replaceChildren(
    chip(artnet.host && !artnet.error, artnet.host ? `Controller ${artnet.host}` : 'Geen controller'),
    chip(mqtt.connected, mqtt.connected ? 'Home Assistant gekoppeld' : 'Home Assistant niet gekoppeld'),
  );
  const notes = [];
  if (!artnet.host) notes.push(h('p', {}, 'Stel eerst het IP-adres van je Art-Net-controller in. ', btn('Naar instellingen', () => showTab('settings'))));
  else if (artnet.error) notes.push(h('p', {}, `De controller op ${artnet.host} is niet bereikbaar: ${artnet.error}`));
  if (!mqtt.connected) notes.push(h('p', {}, `Scenes zijn nog niet beschikbaar in Home Assistant. ${mqtt.error ?? 'Verbinden met MQTT…'}`));
  $('#notice').replaceChildren(...notes);
  $('#notice').hidden = !notes.length;
  $('#version').textContent = `Versie ${version}`;
}

function renderData() {
  for (const id of ['scenes', 'fixtures', 'profiles']) tables[id].clear().rows.add(data[id]).draw(false);
  const form = $('#settings-form');
  if (!form.contains(document.activeElement)) {
    form.host.value = data.settings.host;
    form.defaultFade.value = data.settings.defaultFade;
    form.restoreOnStart.checked = data.settings.restoreOnStart;
  }
  renderStatus();
  renderState();
}

async function load() {
  data = await api('GET', 'data');
  renderData();
}

function connect() {
  const url = new URL('ws', location.href);
  url.protocol = url.protocol.replace('http', 'ws');
  ws = new WebSocket(url);
  ws.onopen = run(load);
  ws.onmessage = run(async (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'data') return load();
    Object.assign(data, msg.type === 'state' ? { state: msg.state } : { status: msg.status });
    if (msg.type === 'state') renderState();
    else renderStatus();
  });
  ws.onclose = () => setTimeout(connect, 2000);
}

function showTab(name) {
  document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === name));
  document.querySelectorAll('[data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== name));
  if (name === 'tester') run(renderTester)();
  else testerBefore = null;
}

// ---- bediening ----
let draggingMaster = false;
$('#tabs').addEventListener('click', (e) => e.target.dataset.tab && showTab(e.target.dataset.tab));
$('#new-scene').onclick = run(async () => {
  if (!data.fixtures.length) throw new Error('Voeg eerst een armatuur toe');
  await editScene();
});
$('#new-fixture').onclick = () => editFixture();
$('#new-profile').onclick = () => editProfile();
$('#all-off').onclick = run(() => api('POST', 'off', {}));
$('#master-on').onchange = run((e) => api('POST', 'master', { on: e.target.checked }));
$('#master-level').oninput = run((e) => {
  draggingMaster = true;
  return api('POST', 'master', { level: Number(e.target.value) });
});
$('#master-level').onchange = () => (draggingMaster = false);
$('#tester-universe').onchange = run(renderTester);
$('#tester-start').onchange = run(renderTester);
$('#tester-reset').onclick = run(async () => {
  if (testerBefore) await api('POST', 'snapshot', testerBefore);
  await renderTester();
});
$('#settings-form').onsubmit = run(async (e) => {
  e.preventDefault();
  const f = e.target;
  await api('PUT', 'settings', { host: f.host.value.trim(), defaultFade: Number(f.defaultFade.value), restoreOnStart: f.restoreOnStart.checked });
  $('#found').replaceChildren();
  toast('Instellingen opgeslagen');
});
$('#discover').onclick = run(async (e) => {
  const button = e.target;
  button.disabled = true;
  button.textContent = 'Zoeken…';
  try {
    const nodes = await api('POST', 'discover');
    $('#found').replaceChildren(...(nodes.length
      ? nodes.map((n) => h('button', { type: 'button', onclick: () => ($('#settings-form').host.value = n.ip) },
        `${n.ip} – ${n.longName || n.shortName || 'Art-Net-node'}${n.universes.length ? ` (universe ${n.universes.join(', ')})` : ''}`))
      : [h('p', { className: 'hint' }, 'Geen controller gevonden. Vul het IP-adres zelf in; je vindt het in je router.')]));
  } finally {
    button.disabled = false;
    button.textContent = 'Zoek controllers';
  }
});

initTables();
showTab('scenes');
connect();
