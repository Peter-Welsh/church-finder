'use strict';

const MAPLIBRE = 'https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist/';
const STYLE = 'https://tiles.openfreemap.org/styles/liberty';

const $ = (id) => document.getElementById(id);
const app = document.querySelector('.app');
const form = $('search');
const zipInput = $('zip');
const denBtn = $('den');
const denPanel = $('den-panel');
const denText = $('den-text');
const hideBtn = $('hide-panel');
const showBtn = $('show-panel');
const statusEl = $('status');
const listEl = $('list');
const radSelect = $('rad');
const clearBtn = $('clear');
const randomBtn = $('random');
const MAX_RESULTS = 999;

const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const scrollBehavior = calm ? 'auto' : 'smooth';
const duration = calm ? 0 : 600;
const homeView = () => ({ center: [-98.5, 39.5], zoom: innerWidth < 800 ? 2.2 : 3.4 });

const shards = new Map();          // zip3 -> Promise of shard JSON (or null)
const labels = { other: 'Place of worship' };
let current = null;                // { zip, rows, den }
let searchId = 0;
let mapPromise = null;
let map = null;
let markers = [];
let centerMarker = null;
let pinDropped = false;           // true after the first pin drop; reset on Reset

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

/* ---------- Denomination picker: checkboxes built from data/taxonomy.json ---------- */

function collect(node) {
  labels[node.key] = node.label;
  (node.children || []).forEach(collect);
}

const UNSPEC = 'Non-denominational / not listed';
const leaves = {};                 // leaf key -> node
const checkboxes = new Map();      // node key -> checkbox
const selected = new Set();        // selected leaf keys; empty means all denominations
let uiTree = [];
let allBox = null;

// UI nodes: { key, label, plain, match (leaves) or children (groups) }
function toUi(n) {
  if (!n.children) return { key: n.key, label: n.label, plain: n.label, match: [n.key] };
  const kids = n.children.map(toUi);
  if (n.key === 'protestant') kids.push({ key: 'protestant', label: 'Other Protestant', plain: 'Other Protestant', match: ['protestant'] });
  if (n.key === 'christian') kids.push({ key: 'unspecified', label: UNSPEC, plain: UNSPEC, match: ['christian'] });
  return { key: n.key + ':all', label: n.label + ' (all)', plain: n.label, children: kids };
}

const leafKeys = (node) => (node.children ? node.children.flatMap(leafKeys) : [node.key]);

// Short names for what is selected, e.g. ["Baptist", "Methodist"] or ["Christian"].
function parts() {
  const out = [];
  const walk = (node) => {
    const keys = leafKeys(node);
    const n = keys.filter((k) => selected.has(k)).length;
    if (n === keys.length) out.push(node.plain);
    else if (n > 0) node.children.forEach(walk);
  };
  uiTree.forEach(walk);
  return out;
}

function syncBoxes() {
  const walk = (node) => {
    const keys = leafKeys(node);
    const n = keys.filter((k) => selected.has(k)).length;
    const box = checkboxes.get(node.key);
    box.checked = n === keys.length;
    box.indeterminate = n > 0 && n < keys.length;
    (node.children || []).forEach(walk);
  };
  uiTree.forEach(walk);
  allBox.checked = selected.size === 0;
  const p = parts();
  denText.textContent = !p.length ? 'All denominations' : p.length <= 2 ? p.join(', ') : `${p.length} selected`;
}

function onPick() {
  if (!current || !current.rows.length) return;
  current.den = [...selected];
  syncUrl();
  render();
}

function addNode(node, depth) {
  const row = el('label', 'opt');
  row.style.setProperty('--depth', depth);
  const box = document.createElement('input');
  box.type = 'checkbox';
  checkboxes.set(node.key, box);
  if (!node.children) leaves[node.key] = node;
  box.addEventListener('change', () => {
    for (const k of leafKeys(node)) (box.checked ? selected.add(k) : selected.delete(k));
    syncBoxes();
    onPick();
  });
  row.append(box, node.label);
  denPanel.append(row);
  (node.children || []).forEach((c) => addNode(c, depth + 1));
}

function buildPicker(tree) {
  uiTree = [
    toUi(tree.find((n) => n.children)),
    { key: 'faiths:all', label: 'Other faiths (all)', plain: 'Other faiths', children: tree.filter((n) => !n.children).map(toUi) },
  ];
  const all = el('label', 'opt');
  allBox = document.createElement('input');
  allBox.type = 'checkbox';
  allBox.addEventListener('change', () => { selected.clear(); syncBoxes(); onPick(); });
  all.append(allBox, 'All denominations');
  denPanel.append(all);
  for (const root of uiTree) {
    denPanel.append(el('div', 'grp', root.plain));
    addNode(root, 0);
  }
  syncBoxes();
}

async function loadTaxonomy() {
  const res = await fetch('data/taxonomy.json');
  const tree = await res.json();
  tree.forEach(collect);
  buildPicker(tree);
}

const denField = denBtn.parentElement;
function setOpen(open) {
  denPanel.hidden = !open;
  denBtn.setAttribute('aria-expanded', String(open));
}
denBtn.addEventListener('click', () => setOpen(denPanel.hidden));
document.addEventListener('click', (e) => { if (!denPanel.hidden && !denField.contains(e.target)) setOpen(false); });
document.addEventListener('focusin', (e) => { if (!denPanel.hidden && !denField.contains(e.target)) setOpen(false); });
denField.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !denPanel.hidden) { setOpen(false); denBtn.focus(); }
});

function setCollapsed(on) {
  app.classList.toggle('collapsed', on);
  hideBtn.setAttribute('aria-expanded', String(!on));
  showBtn.setAttribute('aria-expanded', String(!on));
  if (map) setTimeout(() => map.resize(), 50);
}
hideBtn.addEventListener('click', () => { setCollapsed(true); showBtn.focus(); });
showBtn.addEventListener('click', () => { setCollapsed(false); hideBtn.focus(); });

/* ---------- Data: one small file per 3-digit ZIP prefix ---------- */

function loadShard(zip3) {
  if (!shards.has(zip3)) {
    const p = fetch(`data/zip3/${zip3}.json`).then((r) => {
      const isJson = (r.headers.get('content-type') || '').includes('json');
      if (r.status === 404 || !isJson) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    });
    p.catch(() => shards.delete(zip3));
    shards.set(zip3, p);
  }
  return shards.get(zip3);
}

const rowsOf = ({ fields, rows }) => rows.map((r) => Object.fromEntries(fields.map((f, i) => [f, r[i]])));

// Which shards hold places in each 0.25-degree map cell (built by build_index.py).
let indexPromise = null;
function loadIndex() {
  if (!indexPromise) {
    indexPromise = fetch('data/index.json')
      .then((r) => r.json())
      .then(({ shards: byShard }) => {
        const byCell = new Map();
        for (const [zip3, ids] of Object.entries(byShard)) {
          for (const id of ids) {
            if (!byCell.has(id)) byCell.set(id, []);
            byCell.get(id).push(zip3);
          }
        }
        byCell.zip3s = Object.keys(byShard);
        return byCell;
      })
      .catch(() => { indexPromise = null; return null; });   // fall back to the home file only
  }
  return indexPromise;
}

function miles(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(a));
}

// Middle of the ZIP's listed places, or null if the ZIP has none.
async function locateZip(zip) {
  const home = await loadShard(zip.slice(0, 3));
  const inZip = home ? rowsOf(home).filter((r) => r.zip === zip) : [];
  if (!inZip.length) return null;
  return {
    lat: inZip.reduce((s, r) => s + r.lat, 0) / inZip.length,
    lon: inZip.reduce((s, r) => s + r.lon, 0) / inZip.length,
  };
}

// Places within `radius` miles of a point. `zip3` adds that ZIP's own file.
async function placesAround({ lat, lon }, radius, zip3) {
  const byCell = await loadIndex();
  const needed = new Set(zip3 ? [zip3] : []);
  if (byCell) {
    const dLat = radius / 69;
    const dLon = radius / (69 * Math.cos((lat * Math.PI) / 180));
    for (let i = Math.floor((lat - dLat) * 4); i <= Math.floor((lat + dLat) * 4); i++) {
      for (let j = Math.floor((lon - dLon) * 4); j <= Math.floor((lon + dLon) * 4); j++) {
        (byCell.get(i * 10000 + j) || []).forEach((z) => needed.add(z));
      }
    }
  }
  const loaded = await Promise.all([...needed].map((z) => loadShard(z).catch(() => null)));
  const rows = [];
  for (const shard of loaded) {
    if (!shard) continue;
    for (const r of rowsOf(shard)) {
      const dist = miles(lat, lon, r.lat, r.lon);
      if (dist <= radius) rows.push({ ...r, dist });
    }
  }
  return rows;
}

/* ---------- Rendering ---------- */

const isSolid = (r) => r.d !== 'christian' && r.d !== 'other';

function safeUrl(u) {
  try {
    const url = new URL(/^https?:\/\//i.test(u) ? u : 'https://' + u);
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function badge(r) {
  let text = labels[r.d] || 'Place of worship';
  if (r.d === 'christian') text = 'Christian, denomination not listed';
  if (r.d === 'other') text = 'Place of worship, type not listed';
  return el('span', 'badge' + (isSolid(r) ? '' : ' hollow'), text);
}

function card(r, i) {
  const li = el('li', 'card');
  const pin = el('button', 'pin' + (isSolid(r) ? '' : ' hollow'), String(i + 1));
  pin.type = 'button';
  pin.setAttribute('aria-label', `Show ${r.name} on the map`);
  pin.addEventListener('click', () => showOnMap(r));

  const address = [r.street, r.city, [r.state, r.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const links = el('div', 'links');
  const site = r.website && safeUrl(r.website);
  if (site) {
    const a = el('a', null, 'Website');
    a.href = site;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    links.append(a);
  } else {
    links.append(el('span', 'none', 'No website listed'));
  }
  if (r.phone) {
    const a = el('a', null, r.phone);
    a.href = 'tel:' + r.phone.replace(/[^\d+]/g, '');
    links.append(a);
  }

  const body = el('div', 'body');
  const meta = el('div', 'meta');
  meta.append(badge(r), el('span', 'dist', `${r.dist.toFixed(1)} mi`));
  body.append(el('h3', null, r.name), meta, el('span', 'addr', address), links);
  li.append(pin, body);
  return li;
}

function say(text, isError) {
  statusEl.replaceChildren();
  statusEl.className = isError ? 'error' : '';
  statusEl.textContent = text;
}

function render(view) {
  const { where, rows, den, radius, center } = current;
  const keys = new Set(den.flatMap((k) => leaves[k].match));
  const matched = den.length ? rows.filter((r) => keys.has(r.d)) : rows;
  const shown = [...matched].sort((a, b) => a.dist - b.dist).slice(0, MAX_RESULTS);

  const one = matched.length === 1;
  const names = parts();
  const kind = names.length === 1 ? (names[0] === UNSPEC ? 'non-denominational or unlisted' : names[0]) : '';
  const noun = den.length ? `${kind} ${one ? 'congregation' : 'congregations'}`.trim() : one ? 'place of worship' : 'places of worship';
  statusEl.replaceChildren();
  statusEl.className = '';
  const area = `within ${radius} ${radius === 1 ? 'mile' : 'miles'} of ${where}`;
  statusEl.append(el('h2', null, matched.length ? `${matched.length.toLocaleString()} ${noun} ${area}` : `No ${noun} found ${area}`));
  if (names.length > 1) statusEl.append(el('p', null, names.length > 3 ? `${names.length} denominations selected.` : names.join(', ') + '.'));
  if (matched.length > MAX_RESULTS) {
    statusEl.append(el('p', null, `Showing the nearest ${MAX_RESULTS}. Choose a denomination or a smaller distance to see fewer.`));
  }

  listEl.replaceChildren(...shown.map(card));
  showPins(shown, center, ++searchId, view || (current.zip ? 'fit' : 'keep'));
}

/* ---------- Map: loaded after first paint, never blocks the form ---------- */

function ensureMap() {
  if (!mapPromise) {
    mapPromise = new Promise((resolve, reject) => {
      const css = el('link');
      css.rel = 'stylesheet';
      css.href = MAPLIBRE + 'maplibre-gl.css';
      document.head.append(css);
      const js = el('script');
      js.src = MAPLIBRE + 'maplibre-gl.js';
      js.onerror = () => { mapPromise = null; reject(new Error('map library failed to load')); };
      js.onload = () => {
        try {
          map = new maplibregl.Map({
            container: 'map',
            style: STYLE,
            ...homeView(),
            renderWorldCopies: false,
          });
          map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: false }), 'top-right');
          map.getCanvas().style.cursor = 'crosshair';
          map.on('click', (e) => search({ lat: e.lngLat.lat, lon: e.lngLat.lng, drop: true }));
          map.on('styleimagemissing', (e) => {   // quiet warnings about unused style icons
            if (!map.hasImage(e.id)) map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
          });
          map.once('load', () => resolve(map));
        } catch (err) {                       // e.g. WebGL is turned off in this browser
          map = null;
          const box = $('map');
          box.className = 'nomap';
          box.textContent = 'The map needs WebGL, which is turned off in this browser. The list of results still works.';
          reject(err);
        }
      };
      document.head.append(js);
    });
  }
  return mapPromise;
}

async function showPins(shown, center, id, view) {
  let m;
  try { m = await ensureMap(); } catch { return; }   // the list still works without a map
  if (id !== searchId) return;                        // a newer search replaced this one
  markers.forEach((k) => k.remove());
  markers = [];
  if (centerMarker) centerMarker.remove();
  centerMarker = center ? new maplibregl.Marker({ element: el('div', 'center') }).setLngLat([center.lon, center.lat]).addTo(m) : null;
  const bounds = new maplibregl.LngLatBounds();
  shown.forEach((r, i) => {
    const b = el('button', 'marker' + (isSolid(r) ? '' : ' hollow'), String(i + 1));
    b.type = 'button';
    b.setAttribute('aria-label', r.name);
    b.addEventListener('click', (e) => { e.stopPropagation(); highlightCard(i); });
    markers.push(new maplibregl.Marker({ element: b }).setLngLat([r.lon, r.lat]).addTo(m));
  });
  if (view === 'keep') return;                        // leave the map where it is
  if (view === 'pan') {                               // later pin drops: keep the zoom, center on the pin
    if (center) m.easeTo({ center: [center.lon, center.lat], duration });
    return;
  }
  if (!shown.length) {
    if (center) m.easeTo({ center: [center.lon, center.lat], zoom: Math.max(m.getZoom(), 9), duration });
    return;
  }
  shown.forEach((r) => bounds.extend([r.lon, r.lat]));
  if (center) bounds.extend([center.lon, center.lat]);
  m.fitBounds(bounds, { padding: 60, maxZoom: 15, duration });
}

function highlightCard(i) {
  const li = listEl.children[i];
  if (!li) return;
  li.scrollIntoView({ block: 'nearest', behavior: scrollBehavior });
  li.classList.add('on');
  setTimeout(() => li.classList.remove('on'), 1600);
}

function showOnMap(r) {
  if (!map) return;
  map.easeTo({ center: [r.lon, r.lat], zoom: 15, duration });
  $('map').scrollIntoView({ block: 'nearest', behavior: scrollBehavior });
}

/* ---------- Events ---------- */

function syncUrl() {
  const p = new URLSearchParams(current.zip ? { zip: current.zip } : { lat: current.center.lat.toFixed(4), lon: current.center.lon.toFixed(4) });
  if (current.den.length) p.set('d', current.den.join(','));
  if (current.radius !== 5) p.set('r', current.radius);
  history.replaceState(null, '', '?' + p);
}

const isZip = (z) => /^\d{5}$/.test(z) && z !== '00000';

// target is { zip } or { lat, lon } (a spot clicked on the map).
async function search(target) {
  const id = ++searchId;
  const radius = Number(radSelect.value);
  app.classList.add('searched');
  say('Searching…');
  listEl.replaceChildren();
  try {
    const zip = target.zip;
    const center = zip ? await locateZip(zip) : { lat: target.lat, lon: target.lon };
    if (id !== searchId) return;
    const where = zip || 'the pin';
    let mode = 'fit';                                   // ZIP searches zoom to the results
    if (!zip) {
      mode = target.drop ? (pinDropped ? 'pan' : 'fit') : 'keep';   // first pin zooms; later pins just recenter
      if (target.drop) pinDropped = true;
    }
    current = { zip, where, rows: [], den: [...selected], radius, center };
    if (!center) {
      say(`We have no places of worship listed in ${zip}, so we can't place it on the map. Try a nearby ZIP code.`);
      showPins([], null, ++searchId);
      return;
    }
    syncUrl();
    current.rows = await placesAround(center, radius, zip && zip.slice(0, 3));
    if (id !== searchId) return;
    if (!zip) {                                   // pin: show the ZIP of the nearest listed place
      const nearest = current.rows.reduce((a, b) => (!a || b.dist < a.dist ? b : a), null);
      zipInput.value = nearest ? nearest.zip : '';
    }
    if (!current.rows.length) {
      say(`No places of worship within ${radius} ${radius === 1 ? 'mile' : 'miles'} of ${where}. Church Finder covers the United States, so try a wider distance or another spot.`);
      showPins([], center, ++searchId, mode);
      return;
    }
    render(mode);
  } catch {
    if (id === searchId) say('Could not load results. Check your connection and try again.', true);
  }
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const zip = zipInput.value.trim();
  if (!isZip(zip)) {
    say('Enter a valid 5-digit ZIP code.', true);
    zipInput.focus();
    return;
  }
  search({ zip });
});

// Back to how the page looks on first load: no results, no pin, default fields and map view.
function clearAll() {
  searchId++;
  current = null;
  pinDropped = false;
  app.classList.remove('searched');
  setCollapsed(false);
  form.reset();
  selected.clear();
  if (allBox) syncBoxes();
  setOpen(false);
  statusEl.replaceChildren();
  statusEl.className = '';
  listEl.replaceChildren();
  markers.forEach((k) => k.remove());
  markers = [];
  if (centerMarker) centerMarker.remove();
  centerMarker = null;
  history.replaceState(null, '', location.pathname);
  if (map) map.easeTo({ ...homeView(), bearing: 0, pitch: 0, duration });
  zipInput.focus();
}

// Pick a random ZIP that has places; keeps the distance and denomination as they are.
async function randomSearch() {
  const byCell = await loadIndex();
  if (!byCell) return say('Could not load results. Check your connection and try again.', true);
  try {
    for (let tries = 0; tries < 8; tries++) {
      const zip3 = byCell.zip3s[Math.floor(Math.random() * byCell.zip3s.length)];
      const shard = await loadShard(zip3);
      if (!shard) continue;
      const zi = shard.fields.indexOf('zip');
      const zips = [...new Set(shard.rows.map((r) => r[zi]))].filter(isZip);
      if (!zips.length) continue;
      zipInput.value = zips[Math.floor(Math.random() * zips.length)];
      return search({ zip: zipInput.value });
    }
  } catch { /* fall through */ }
  say('Could not pick a random ZIP code. Try again.', true);
}

radSelect.addEventListener('change', () => {
  if (!current) return;
  search(current.zip ? { zip: current.zip } : { lat: current.center.lat, lon: current.center.lon });
});
clearBtn.addEventListener('click', clearAll);
randomBtn.addEventListener('click', randomSearch);

// Load the map after the page is usable, not before.
addEventListener('load', () => {
  const start = () => ensureMap().catch(() => {});
  'requestIdleCallback' in window ? requestIdleCallback(start) : setTimeout(start, 300);
});

// Support links like ?zip=94124&d=baptist.
loadTaxonomy()
  .catch(console.error)
  .finally(() => {
    const p = new URLSearchParams(location.search);
    const lat = parseFloat(p.get('lat'));
    const lon = parseFloat(p.get('lon'));
    const byPoint = Number.isFinite(lat) && Number.isFinite(lon);
    if (!byPoint && !isZip(p.get('zip') || '')) return;
    (p.get('d') || '').split(',').filter((k) => leaves[k]).forEach((k) => selected.add(k));
    if (allBox) syncBoxes();
    if ([...radSelect.options].some((o) => o.value === p.get('r'))) radSelect.value = p.get('r');
    if (byPoint) return search({ lat, lon, drop: true });
    zipInput.value = p.get('zip');
    form.requestSubmit();
  });
