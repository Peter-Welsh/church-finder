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
const locateBtn = $('locate');
const MAX_RESULTS = 999;
const PHONE_PAGE = 10;             // cards drawn at a time on a phone
const ACCENT = '#0F766E';          // same as --accent in styles.css
const PIN_RADIUS = 15;             // drawn size of a map pin, in pixels
const INK = '#12202F';             // same as --ink in styles.css

const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const scrollBehavior = calm ? 'auto' : 'smooth';
const duration = calm ? 0 : 600;
const US48 = [[-125.5, 24], [-66, 50]];   // the lower 48 states: the map's first-load and Reset view
const wide = matchMedia('(min-width: 801px)');   // panel beside the map; styles.css uses the same width

const files = new Map();           // data path -> Promise of parsed JSON (null when the file does not exist)
const labels = new Map();          // taxonomy key -> label, for badges
let current = null;                // { zip, rows, den }
let searchId = 0;
let pinsRun = 0;
let mapPromise = null;
let map = null;
let shownRows = [];               // the places in the list and on the map, nearest first
let centerPoint = null;           // { lat, lon } searched around, marked on the map
let popup = null;                // the speech bubble above a clicked place
let pinDropped = false;           // true after the first pin drop; reset on Reset

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

/* ---------- Denomination picker: checkboxes built from data/taxonomy.json ---------- */

function collect(node) {
  labels.set(node.key, node.label);
  (node.children || []).forEach(collect);
}

const leaves = new Map();          // leaf key -> node
const checkboxes = new Map();      // node key -> checkbox
const selected = new Set();        // selected leaf keys; empty means all denominations
let uiTree = [];
let allBox = null;

// UI nodes built from taxonomy.json: { key, label, plain, noun?, match } for a leaf (`match` lists
// the place `d` values it covers) or { key, label, plain, children } for a group.
function toUi(n) {
  if (!n.children) return { key: n.key, label: n.label, plain: n.label, noun: n.noun, match: n.match || [n.key] };
  return { key: n.key + ':all', label: n.label + ' (all)', plain: n.label, children: n.children.map(toUi) };
}

const leafKeys = (node) => (node.children ? node.children.flatMap(leafKeys) : [node.key]);

// The nodes that are fully selected, e.g. Baptist and Methodist, or all of Christian.
function parts() {
  const out = [];
  const walk = (node) => {
    const keys = leafKeys(node);
    const n = keys.filter((k) => selected.has(k)).length;
    if (n === keys.length) out.push(node);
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
  denText.textContent = !p.length ? 'All faiths' : p.length <= 2 ? p.map((n) => n.plain).join(', ') : `${p.length} selected`;
}

function onPick() {
  if (!current || !current.rows.length) return;
  current.den = [...selected];
  syncUrl();
  render();
}

// The first faith picked (after first load or Reset) is a single choice that closes the picker, so
// people who don't know to click away aren't left with it covering the Search button. From then on
// it takes several and stays open.
let hasPicked = false;
const singlePick = () => !hasPicked;

function closeAfterPick() {
  setOpen(false);
  denBtn.focus();
}

function addNode(node, depth) {
  const row = el('label', 'opt');
  row.style.setProperty('--depth', depth);
  if (depth === 0 && !node.children) row.classList.add('solo');
  const box = document.createElement('input');
  box.type = 'checkbox';
  checkboxes.set(node.key, box);
  if (!node.children) leaves.set(node.key, node);
  box.addEventListener('change', () => {
    const single = singlePick();
    const add = single || box.checked;                // a single choice replaces what was there
    if (single) selected.clear();
    for (const k of leafKeys(node)) (add ? selected.add(k) : selected.delete(k));
    hasPicked = true;
    syncBoxes();
    onPick();
    if (single) closeAfterPick();
  });
  row.append(box, node.label);
  denPanel.append(row);
  (node.children || []).forEach((c) => addNode(c, depth + 1));
}

function buildPicker(tree) {
  uiTree = tree.map(toUi);
  const all = el('label', 'opt');
  allBox = document.createElement('input');
  allBox.type = 'checkbox';
  allBox.addEventListener('change', () => {          // "All faiths" is not a pick of a faith
    selected.clear();
    syncBoxes();
    onPick();
    closeAfterPick();                                // nothing left to add to "All faiths"
  });
  all.append(allBox, 'All faiths');
  denPanel.append(all);
  for (const root of uiTree) {
    if (root.children) denPanel.append(el('div', 'grp', root.plain));   // a lone entry gets no heading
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
  denPanel.classList.toggle('single', singlePick());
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

// One data file, cached. Resolves to null when the file does not exist.
function loadData(path) {
  if (!files.has(path)) {
    const p = fetch(`data/${path}`).then((r) => {
      const isJson = (r.headers.get('content-type') || '').includes('json');
      if (r.status === 404 || !isJson) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    });
    p.catch(() => files.delete(path));
    files.set(path, p);
  }
  return files.get(path);
}

const loadShard = (zip3) => loadData(`zip3/${zip3}.json`);

const toRow = (fields, r) => Object.fromEntries(fields.map((f, i) => [f, r[i]]));

// Which shards hold places in each map cell (built by build_index.py).
let indexPromise = null;
function loadIndex() {
  if (!indexPromise) {
    indexPromise = fetch('data/index.json')
      .then((r) => r.json())
      .then(({ cellsPerDegree = 4, stride = 10000, shards: byShard }) => {
        const byCell = new Map();
        for (const [zip3, ids] of Object.entries(byShard)) {
          for (const id of ids) {
            if (!byCell.has(id)) byCell.set(id, []);
            byCell.get(id).push(zip3);
          }
        }
        return { byCell, zip3s: Object.keys(byShard), cellsPerDegree, stride };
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
  if (!home) return null;
  const zi = home.fields.indexOf('zip');
  const la = home.fields.indexOf('lat');
  const lo = home.fields.indexOf('lon');
  let n = 0, lat = 0, lon = 0;
  for (const r of home.rows) {
    if (r[zi] !== zip) continue;
    n++;
    lat += r[la];
    lon += r[lo];
  }
  return n ? { lat: lat / n, lon: lon / n } : null;
}

// Places within `radius` miles of a point. `zip3` adds that ZIP's own file.
async function placesAround({ lat, lon }, radius, zip3) {
  const index = await loadIndex();
  const needed = new Set(zip3 ? [zip3] : []);
  if (index) {
    const { byCell, cellsPerDegree: n, stride } = index;
    const dLat = radius / 69;
    const dLon = radius / (69 * Math.cos((lat * Math.PI) / 180));
    for (let i = Math.floor((lat - dLat) * n); i <= Math.floor((lat + dLat) * n); i++) {
      for (let j = Math.floor((lon - dLon) * n); j <= Math.floor((lon + dLon) * n); j++) {
        (byCell.get(i * stride + j) || []).forEach((z) => needed.add(z));
      }
    }
  }
  const loaded = await Promise.all([...needed].map((z) => loadShard(z).catch(() => null)));
  const rows = [];
  for (const shard of loaded) {
    if (!shard) continue;
    const { fields } = shard;
    const la = fields.indexOf('lat');
    const lo = fields.indexOf('lon');
    for (const r of shard.rows) {
      const dist = miles(lat, lon, r[la], r[lo]);
      if (dist <= radius) rows.push({ ...toRow(fields, r), dist });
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
  let text = labels.get(r.d) || 'Place of worship';
  if (r.d === 'christian') text = 'Christian, denomination not listed';
  if (r.d === 'other') text = 'Place of worship, type not listed';
  return el('span', 'badge' + (isSolid(r) ? '' : ' hollow'), text);
}

// What the list card and the map bubble both show: name, badge, distance, address and links.
function details(r) {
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
  const go = el('a', null, 'Directions');      // Google Maps picks the starting point; nothing is sent until it is tapped
  go.href = `https://www.google.com/maps/dir/?api=1&destination=${r.lat},${r.lon}`;
  go.target = '_blank';
  go.rel = 'noopener noreferrer';
  go.setAttribute('aria-label', `Directions to ${r.name}`);
  links.append(go);

  const body = el('div', 'body');
  const meta = el('div', 'meta');
  meta.append(badge(r), el('span', 'dist', `${r.dist.toFixed(1)} mi`));
  body.append(el('h3', null, r.name), meta, el('span', 'addr', address), links);
  return body;
}

function card(r, i) {
  const li = el('li', 'card');
  const pin = el('button', 'pin' + (isSolid(r) ? '' : ' hollow'), String(i + 1));
  pin.type = 'button';
  pin.setAttribute('aria-label', `Show ${r.name} on the map`);
  pin.addEventListener('click', () => showOnMap(r));
  li.append(pin, details(r));
  return li;
}

// Draws cards up to `count`. Anything left over waits behind a "Show more" button.
function drawCards(count) {
  const more = listEl.querySelector('.more');
  if (more) more.remove();
  const have = listEl.children.length;
  listEl.append(...shownRows.slice(have, count).map((r, k) => card(r, have + k)));
  const drawn = listEl.children.length;
  if (drawn >= shownRows.length) return;
  const li = el('li', 'more');
  const btn = el('button', 'secondary', `Show ${Math.min(PHONE_PAGE, shownRows.length - drawn)} more`);
  btn.type = 'button';
  btn.addEventListener('click', () => {
    drawCards(drawn + PHONE_PAGE);
    listEl.children[drawn].querySelector('.pin').focus({ preventScroll: true });
  });
  li.append(btn);
  listEl.append(li);
}

function say(text, isError) {
  statusEl.className = isError ? 'error' : '';
  statusEl.textContent = text;
}

function render(view) {
  const { zip, rows, den, radius, center, target } = current;
  const where = zip || target.label || 'the pin';
  const keys = new Set(den.flatMap((k) => leaves.get(k).match));
  const matched = den.length ? rows.filter((r) => keys.has(r.d)) : rows;
  const shown = [...matched].sort((a, b) => a.dist - b.dist).slice(0, MAX_RESULTS);

  const one = matched.length === 1;
  const names = parts();
  const kind = names.length === 1 ? names[0].noun || names[0].plain : '';
  const noun = den.length ? `${kind} ${one ? 'congregation' : 'congregations'}`.trim() : one ? 'place of worship' : 'places of worship';
  statusEl.replaceChildren();
  statusEl.className = '';
  const area = `within ${radius} ${radius === 1 ? 'mile' : 'miles'} of ${where}`;
  statusEl.append(el('h2', null, matched.length ? `${matched.length.toLocaleString()} ${noun} ${area}` : `No ${noun} found ${area}`));
  if (names.length > 1) statusEl.append(el('p', null, names.length > 3 ? `${names.length} faiths selected.` : names.map((n) => n.plain).join(', ') + '.'));
  if (matched.length > MAX_RESULTS) {
    statusEl.append(el('p', null, `Showing the nearest ${MAX_RESULTS}. Choose a faith or a smaller distance to see fewer.`));
  }

  shownRows = shown;
  listEl.replaceChildren();
  drawCards(wide.matches ? shown.length : PHONE_PAGE);   // hundreds of cards at once stall a phone
  showPins(shown, center, view || (current.zip ? 'fit' : 'keep'));
}

/* ---------- Map: loaded after first paint, never blocks the form ---------- */

// Padding that centers the lower 48 in the part of the map on the first screen. On a phone the
// map sits under the panel, so its bottom can be out of sight. At least 140px is always used.
function homePadding() {
  const box = $('map').getBoundingClientRect();
  const hidden = Math.max(0, box.bottom + scrollY - innerHeight);
  return { top: 20, right: 20, left: 20, bottom: 20 + Math.min(hidden, Math.max(0, box.height - 140)) };
}

// Pins are drawn on one plain canvas laid over the map, not one page element each, so hundreds of
// them stay smooth on a phone. Each pin is drawn once, kept, and stamped into place on every frame.
const pinArt = new Map();          // number + style -> small canvas holding that pin
const pinLayer = el('canvas', 'pins');
const pinPen = pinLayer.getContext('2d');

function pinSprite(number, solid, ratio) {
  const key = `${number} ${solid} ${ratio}`;
  if (!pinArt.has(key)) {
    const mid = PIN_RADIUS + 1;
    const art = el('canvas');
    art.width = art.height = Math.round(mid * 2 * ratio);
    const pen = art.getContext('2d');
    pen.scale(ratio, ratio);
    pen.beginPath();
    pen.arc(mid, mid, PIN_RADIUS - 1, 0, Math.PI * 2);
    pen.fillStyle = solid ? ACCENT : '#fff';
    pen.fill();
    pen.lineWidth = 2;
    pen.strokeStyle = ACCENT;
    pen.stroke();
    pen.fillStyle = solid ? '#fff' : ACCENT;
    pen.font = '600 12px system-ui, sans-serif';
    pen.textAlign = 'center';
    pen.textBaseline = 'middle';
    pen.fillText(String(number), mid, mid + 0.5);
    pinArt.set(key, art);
  }
  return pinArt.get(key);
}

// Marks the searched spot, under the pins so it never hides a number. It is a dot; when a pin covers it,
// a ring shows around the pin too, and the dot still peeks out if the pin is only partly over it.
function paintCenter(ratio) {
  if (!centerPoint) return;
  const { x, y } = map.project([centerPoint.lon, centerPoint.lat]);
  const covered = shownRows.some((r) => {
    const at = map.project([r.lon, r.lat]);
    return Math.hypot(at.x - x, at.y - y) < PIN_RADIUS;
  });
  const rings = covered ? [[PIN_RADIUS + 5, INK], [PIN_RADIUS + 2, '#fff'], [6, INK]] : [[11, INK], [9, '#fff'], [6, INK]];
  for (const [radius, color] of rings) {
    pinPen.beginPath();
    pinPen.arc(x * ratio, y * ratio, radius * ratio, 0, Math.PI * 2);
    pinPen.fillStyle = color;
    pinPen.fill();
  }
}

// Redraws every pin where the map now is. The farthest go first, so the nearest end up on top.
function paintPins() {
  if (!map) return;
  const { clientWidth: width, clientHeight: height } = map.getCanvas();
  const ratio = window.devicePixelRatio || 1;
  if (pinLayer.width !== Math.round(width * ratio) || pinLayer.height !== Math.round(height * ratio)) {
    pinLayer.width = Math.round(width * ratio);
    pinLayer.height = Math.round(height * ratio);
    pinLayer.style.width = `${width}px`;
    pinLayer.style.height = `${height}px`;
  }
  pinPen.clearRect(0, 0, pinLayer.width, pinLayer.height);
  paintCenter(ratio);
  const size = PIN_RADIUS * 2 + 2;
  for (let i = shownRows.length - 1; i >= 0; i--) {
    const r = shownRows[i];
    const { x, y } = map.project([r.lon, r.lat]);
    if (x < -size || y < -size || x > width + size || y > height + size) continue;   // out of view
    pinPen.drawImage(pinSprite(i + 1, isSolid(r), ratio), Math.round((x - size / 2) * ratio), Math.round((y - size / 2) * ratio));
  }
}

// Index of the pin at a screen point, or null. Where pins overlap, the one on top (the nearest
// place) wins; a tap just outside a pin still counts, for fingers.
function pinAt(point) {
  let best = null;
  let bestOff = PIN_RADIUS + 4;
  for (let i = 0; i < shownRows.length; i++) {
    const at = map.project([shownRows[i].lon, shownRows[i].lat]);
    const off = Math.hypot(at.x - point.x, at.y - point.y);
    if (off <= PIN_RADIUS) return i;
    if (off <= bestOff) { best = i; bestOff = off; }
  }
  return best;
}

function addPinLayer(m) {
  m.getCanvasContainer().append(pinLayer);
  m.on('render', paintPins);                          // keeps the pins in step with panning and zooming
  m.on('mousemove', (e) => { m.getCanvas().style.cursor = pinAt(e.point) === null ? 'crosshair' : 'pointer'; });
  paintPins();
}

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
            style: mapStyle(),
            bounds: US48,
            fitBoundsOptions: { padding: homePadding() },
            renderWorldCopies: false,
          });
          map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: false }), 'top-right');
          map.getCanvas().style.cursor = 'crosshair';
          map.on('click', (e) => {
            const i = pinAt(e.point);
            if (i === null) return search({ lat: e.lngLat.lat, lon: e.lngLat.lng, drop: true });
            openPopup(shownRows[i]);
            if (listVisible()) highlightCard(i);
          });
          map.on('styleimagemissing', (e) => {   // quiet warnings about unused style icons
            if (!map.hasImage(e.id)) map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
          });
          map.once('load', () => { addPinLayer(map); resolve(map); });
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

async function showPins(shown, center, view) {
  const run = ++pinsRun;
  let m;
  try { m = await ensureMap(); } catch { return; }   // the list still works without a map
  if (run !== pinsRun) return;                        // newer pins replaced these, or Reset was pressed
  closePopup();
  centerPoint = center;
  m.resize();                                         // the map's height on a phone changes after a search
  shownRows = shown;
  paintPins();
  const bounds = new maplibregl.LngLatBounds();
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

// The list can only be seen next to the map, with the side panel open.
const listVisible = () => !app.classList.contains('collapsed') && wide.matches;

function closePopup() {
  if (popup) popup.remove();
  popup = null;
}

// A speech bubble above a place on the map, with the same details as its list card.
function openPopup(r) {
  if (!map) return;
  closePopup();
  popup = new maplibregl.Popup({ offset: 20, maxWidth: '300px', closeOnClick: false, className: 'place-popup' })
    .setLngLat([r.lon, r.lat])
    .setDOMContent(details(r))
    .addTo(map);
}

function highlightCard(i) {
  const drawn = listEl.querySelectorAll('.card').length;
  if (drawn) drawCards(Math.max(i + 1, drawn));       // e.g. after rotating a phone; never refill a cleared list
  const li = listEl.children[i];
  if (!li) return;
  // Cards far from view are drawn lazily (content-visibility), so their positions are only estimates
  // until they are drawn, and a long smooth scroll lands in the wrong place. Jump to far cards and
  // glide to near ones.
  const gap = Math.abs(li.getBoundingClientRect().top - listEl.getBoundingClientRect().top);
  const far = gap > Math.min(listEl.clientHeight, innerHeight) * 2;
  li.scrollIntoView({ block: 'nearest', behavior: far ? 'auto' : scrollBehavior });
  li.classList.add('on');
  setTimeout(() => li.classList.remove('on'), 1600);
}

function showOnMap(r) {
  if (!map) return;
  map.easeTo({ center: [r.lon, r.lat], zoom: 15, duration });
  openPopup(r);
  $('map').scrollIntoView({ block: 'nearest', behavior: scrollBehavior });
}

/* ---------- City search ---------- */

const CITY_WORDS = new Map([['st', 'saint'], ['ste', 'sainte'], ['mt', 'mount'], ['ft', 'fort']]);

// Lookup key for a city name. extract.py has the same rules (norm_city), so change them together.
function normCity(name) {
  const text = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/['\u2019\u2018`.]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  return text.split(' ').map((w) => CITY_WORDS.get(w) || w).join(' ');
}

// Cities named `name` (an exact match, else names that start with it), optionally in `state`.
async function matchCities(name, state) {
  const q = normCity(name);
  if (!q) return [];
  const file = await loadData(`cities/${/^[a-z]/.test(q) ? q[0] : '_'}.json`);
  if (!file) return [];
  const all = file.rows.map((r) => toRow(file.fields, r)).filter((c) => !state || c.state === state);
  let hits = all.filter((c) => c.key === q);
  if (!hits.length) hits = all.filter((c) => c.key.startsWith(q));
  return hits.sort((a, b) => b.n - a.n);
}

// "Tucson", "Tucson, AZ" or "Tucson AZ" as [name, state] guesses, best first. A state that
// matches nothing is ignored (the last guess for "Tucson, Arizona" drops it).
function cityGuesses(text) {
  const [first, second] = text.split(',').map((s) => s.trim());
  const guesses = second === undefined ? [[text, '']] : [[first, second.toUpperCase()], [first, '']];
  const m = second === undefined && text.match(/^(.+)\s+([a-z]{2})$/i);
  if (m) guesses.push([m[1], m[2].toUpperCase()]);
  return guesses;
}

async function lookupCities(text) {
  for (const [name, state] of cityGuesses(text)) {
    const hits = await matchCities(name, state);
    if (hits.length) return hits;
  }
  return [];
}

// Edit distance between two strings: insertions, deletions, substitutions and swaps of
// neighbouring letters count as one edit each. Anything farther than `max` returns max + 1.
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let older = null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (older && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, older[j - 2] + 1);
      row.push(d);
    }
    older = prev;
    prev = row;
  }
  return Math.min(prev[b.length], max + 1);
}

// Spellings close to `name`, e.g. "tucsom" -> Tucson. This only searches the file for the typed
// first letter, so a typo in the first letter is not caught.
async function closeCities(name, state) {
  const q = normCity(name);
  const max = q.length < 4 ? 0 : q.length < 8 ? 1 : q.length < 12 ? 2 : 3;
  if (!max) return [];
  const file = await loadData(`cities/${/^[a-z]/.test(q) ? q[0] : '_'}.json`);
  if (!file) return [];
  const iKey = file.fields.indexOf('key');
  const iState = file.fields.indexOf('state');
  const close = [];
  for (const r of file.rows) {
    if (state && r[iState] !== state) continue;
    const d = editDistance(q, r[iKey], max);
    if (d <= max) close.push({ ...toRow(file.fields, r), d });
  }
  return close.sort((a, b) => a.d - b.d || b.n - a.n).slice(0, 5);
}

async function suggestCities(text) {
  for (const [name, state] of cityGuesses(text)) {
    const close = await closeCities(name, state);
    if (close.length) return close;
  }
  return [];
}

const cityLabel = (c) => (c.state ? `${c.name}, ${c.state}` : c.name);
const pickCity = (c) => {
  zipInput.value = cityLabel(c);
  return search({ lat: c.lat, lon: c.lon, label: cityLabel(c) });
};

async function searchCity(text) {
  const id = ++searchId;
  current = null;
  app.classList.add('searched');
  say('Searching…');
  listEl.replaceChildren();
  try {
    const hits = await lookupCities(text);
    if (id !== searchId) return;
    if (hits.length === 1) return pickCity(hits[0]);
    if (hits.length) return showChoices(`Which "${text}" do you mean?`, hits);
    const close = await suggestCities(text);
    if (id !== searchId) return;
    if (close.length) {
      showChoices('Did you mean…?', close, `We couldn't find a city called "${text}".`);
    } else {
      say(`We couldn't find a city called "${text}". Check the spelling, add a state like "Tucson, AZ", or try a ZIP code.`, true);
      showPins([], null);
    }
  } catch {
    if (id === searchId) say('Could not load results. Check your connection and try again.', true);
  }
}

// A list of cities to choose from: several share the name (Springfield, Franklin, ...), or the
// typed name was close to them.
function showChoices(title, hits, note) {
  statusEl.replaceChildren();
  statusEl.className = '';
  statusEl.append(el('h2', null, title));
  if (note) statusEl.append(el('p', null, note));
  const list = el('ul', 'choices');
  for (const c of hits.slice(0, 12)) {
    const li = el('li');
    const btn = el('button', 'choice', cityLabel(c));
    btn.type = 'button';
    btn.append(el('span', null, `${c.n.toLocaleString()} ${c.n === 1 ? 'place' : 'places'}`));
    btn.addEventListener('click', () => pickCity(c));
    li.append(btn);
    list.append(li);
  }
  statusEl.append(list);
  if (hits.length > 12) statusEl.append(el('p', null, 'Add a state, like "Springfield, MO", to narrow the list.'));
  showPins([], null);
}

/* ---------- Events ---------- */

const MY_LOCATION = 'your location';

function syncUrl() {
  // A person's position stays out of the address bar and history. The cost: these searches can't be shared.
  if (current.target.label === MY_LOCATION) return history.replaceState(null, '', location.pathname);
  const p = new URLSearchParams(current.zip ? { zip: current.zip } : { lat: current.center.lat.toFixed(4), lon: current.center.lon.toFixed(4) });
  if (current.den.length) p.set('d', current.den.join(','));
  if (current.radius !== 5) p.set('r', current.radius);
  if (current.target.label) p.set('label', current.target.label);
  history.replaceState(null, '', '?' + p);
}

const isZip = (z) => /^\d{5}$/.test(z) && z !== '00000';

// target is { zip }, { lat, lon, drop } (a spot clicked on the map) or { lat, lon, label } (a city).
// `view` overrides what the map does with the results (see showPins).
async function search(target, view) {
  const id = ++searchId;
  const radius = Number(radSelect.value);
  app.classList.add('searched');
  say('Searching…');
  listEl.replaceChildren();
  try {
    const zip = target.zip;
    const center = zip ? await locateZip(zip) : { lat: target.lat, lon: target.lon };
    if (id !== searchId) return;
    const where = zip || target.label || 'the pin';
    let mode = 'fit';                                   // ZIP searches zoom to the results
    if (!zip) {
      mode = target.drop ? (pinDropped ? 'pan' : 'fit') : target.label ? 'fit' : 'keep';   // first pin zooms; later pins just recenter
      if (target.drop) pinDropped = true;
    }
    if (view) mode = view;
    current = { zip, rows: [], den: [...selected], radius, center, target: { zip, lat: target.lat, lon: target.lon, label: target.label } };
    if (!center) {
      say(`We have no places of worship listed in ${zip}, so we can't place it on the map. Try a nearby ZIP code.`);
      showPins([], null);
      return;
    }
    syncUrl();
    current.rows = await placesAround(center, radius, zip && zip.slice(0, 3));
    if (id !== searchId) return;
    if (!zip && !target.label) {                                   // pin: show the ZIP of the nearest listed place
      const nearest = current.rows.reduce((a, b) => (!a || b.dist < a.dist ? b : a), null);
      zipInput.value = nearest ? nearest.zip : '';
    }
    if (!current.rows.length) {
      say(`No places of worship within ${radius} ${radius === 1 ? 'mile' : 'miles'} of ${where}. Church Finder covers the United States, so try a wider distance or another spot.`);
      showPins([], center, mode);
      return;
    }
    render(mode);
  } catch {
    if (id === searchId) say('Could not load results. Check your connection and try again.', true);
  }
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = zipInput.value.trim();
  const zip = text.match(/^(\d{5})(-\d{4})?$/);
  if (!text || (/^\d+(-\d+)?$/.test(text) && !(zip && isZip(zip[1])))) {
    say(text ? 'Enter a valid 5-digit ZIP code.' : 'Enter a ZIP code or a city.', true);
    zipInput.focus();
  } else if (zip) {
    search({ zip: zip[1] });
  } else {
    searchCity(text);
  }
});

// Frame the lower 48 in the space the map has, north up and flat.
function goHome() {
  map.resize();                                       // the panel has just changed size
  const view = map.cameraForBounds(US48, { padding: homePadding() });
  if (view) map.easeTo({ ...view, bearing: 0, pitch: 0, duration });
}

// Back to how the page looks on first load: no results, no pin, default fields and map view.
function clearAll() {
  searchId++;
  pinsRun++;
  current = null;
  pinDropped = false;
  app.classList.remove('searched');
  setCollapsed(false);
  form.reset();
  selected.clear();
  hasPicked = false;
  if (allBox) syncBoxes();
  setOpen(false);
  statusEl.replaceChildren();
  statusEl.className = '';
  listEl.replaceChildren();
  shownRows = [];
  centerPoint = null;
  paintPins();
  closePopup();
  history.replaceState(null, '', location.pathname);
  if (map) goHome();
  zipInput.focus();
}

// Pick a random ZIP that has places; keeps the distance and denomination as they are.
async function randomSearch() {
  const run = searchId;
  const index = await loadIndex();
  if (!index) return say('Could not load results. Check your connection and try again.', true);
  try {
    for (let tries = 0; tries < 8; tries++) {
      const zip3 = index.zip3s[Math.floor(Math.random() * index.zip3s.length)];
      const shard = await loadShard(zip3);
      if (run !== searchId) return;                     // Reset or another search happened meanwhile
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
  search(current.target, 'fit');                      // zoom in or out to the new set of results
});
clearBtn.addEventListener('click', clearAll);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePopup(); });
randomBtn.addEventListener('click', randomSearch);

locateBtn.addEventListener('click', () => {
  const asked = searchId;
  const fail = (message) => { if (asked === searchId) say(message, true); };
  if (!navigator.geolocation) return fail("This browser can't share your location. Enter a ZIP code or city.");
  say('Finding your location…');
  navigator.geolocation.getCurrentPosition(
    (p) => {
      if (asked !== searchId) return;                 // Reset or another search happened meanwhile
      zipInput.value = '';
      search({ lat: p.coords.latitude, lon: p.coords.longitude, label: MY_LOCATION });
    },
    (err) => fail(err.code === 1
      ? 'Location is turned off for this site. Enter a ZIP code or city, or tap the map.'
      : "Couldn't get your location. Enter a ZIP code or city, or tap the map."),
    { timeout: 10000, maximumAge: 60000 }
  );
});

// Load the map after the page is usable, not before.
addEventListener('load', () => {
  const start = () => { ensureMap().catch(() => {}); loadIndex(); };
  'requestIdleCallback' in window ? requestIdleCallback(start) : setTimeout(start, 300);
});

// Support links like ?zip=94124&d=baptist, or ?lat=32.22&lon=-110.97&label=Tucson, AZ.
loadTaxonomy()
  .catch(console.error)
  .finally(() => {
    const p = new URLSearchParams(location.search);
    const lat = parseFloat(p.get('lat'));
    const lon = parseFloat(p.get('lon'));
    const byPoint = Math.abs(lat) <= 90 && Math.abs(lon) <= 180;   // false for NaN too
    if (!byPoint && !isZip(p.get('zip') || '')) return;
    (p.get('d') || '').split(',').filter((k) => leaves.has(k)).forEach((k) => selected.add(k));
    hasPicked = selected.size > 0;                    // a shared link with faiths counts as picked
    if (allBox) syncBoxes();
    if ([...radSelect.options].some((o) => o.value === p.get('r'))) radSelect.value = p.get('r');
    if (byPoint) {
      const label = (p.get('label') || '').slice(0, 60);
      if (label) zipInput.value = label;
      return search(label ? { lat, lon, label } : { lat, lon, drop: true });
    }
    zipInput.value = p.get('zip');
    form.requestSubmit();
  });
