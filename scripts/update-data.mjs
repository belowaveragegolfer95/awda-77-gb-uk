// Clubhouse dashboard: data updater (runs in GitHub Actions, Node 20+, no dependencies)
// Writes:
//   data/fuel.json  - diesel prices for forecourts within FUEL_STORE_MILES of Debden + daily local history
//   data/rates.json - Bank of England Bank Rate + change history (keeps your "forecasts" block untouched)
//
// Fuel source: the government's Fuel Finder open data (Open Government Licence v3.0) as republished
// daily-by-station by fuelpricetoday.co.uk. The official Fuel Finder API only answers UK IP addresses,
// and GitHub's runners are not in the UK, so a mirror is used. Override any URL with repo variables.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

const env = (k, d) => (process.env[k] && process.env[k].trim()) || d;
const CENTRE = { lat: +env('FUEL_LAT', '51.6455'), lon: +env('FUEL_LON', '0.0838'), name: env('FUEL_PLACE', 'Debden') };
const STORE_MILES = +env('FUEL_STORE_MILES', '15');     // keep stations this close (the app filters further)
const HISTORY_MILES = +env('FUEL_HISTORY_MILES', '5');  // radius used for the daily local trend
const BASE = env('FUEL_BASE_URL', 'https://fuelpricetoday.co.uk/data');
const STATIONS_URL = env('FUEL_STATIONS_URL', `${BASE}/stations.csv`);
const HISTORY_URL = env('FUEL_HISTORY_URL', `${BASE}/history-{YYYY-MM}.csv.gz`);
const UK_DAILY_URL = env('FUEL_UK_DAILY_URL', `${BASE}/uk-daily.csv`);
const WIDE_CSV_URL = env('FUEL_CSV_URL', '');          // optional: one-row-per-forecourt CSV (official Fuel Finder layout)
const BOE_URL = env('BOE_URL', 'https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp?csv.x=yes&Datefrom=01/Dec/2021&Dateto=now&SeriesCodes=IUDBEDR&CSVF=TN&UsingCodes=Y&VPD=Y&VFD=N');
const UA = 'Mozilla/5.0 (compatible; ClubhouseDashboard/1.6; +https://github.com)';

const log = (...a) => console.log(...a);
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

async function fetchBuf(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, redirect: 'follow' });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  let b = Buffer.from(await r.arrayBuffer());
  if (b[0] === 0x1f && b[1] === 0x8b) b = gunzipSync(b);
  return b.toString('utf8');
}
async function readJson(path) { try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; } }

/* ---------- CSV ---------- */
function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); f = ''; if (row.length > 1 || row[0] !== '') rows.push(row); row = []; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows;
}
function table(text) {
  const rows = parseCsv(text).filter(r => !(r.length === 1 && /^\s*#/.test(r[0])));
  const head = (rows.shift() || []).map(h => h.trim());
  return { head, rows };
}
const norm = h => h.toLowerCase().replace(/^forecourts\./, '').replace(/[^a-z0-9]+/g, '_');
function col(head, ...cands) {
  const n = head.map(norm);
  for (const c of cands) { const i = n.indexOf(c); if (i >= 0) return i; }
  for (const c of cands) { const i = n.findIndex(h => h.endsWith('_' + c) || h.startsWith(c + '_')); if (i >= 0) return i; }
  return -1;
}
const truthy = v => /^(true|yes|y|1)$/i.test(String(v || '').trim());
function pence(v) {
  let p = parseFloat(String(v || '').replace(/[^\d.]/g, ''));
  if (!Number.isFinite(p) || p <= 0) return null;
  if (p < 10) p *= 100;          // typed in pounds
  else if (p > 1000) p /= 10;    // tenths of a penny
  return p >= 100 && p <= 300 ? Math.round(p * 10) / 10 : null;
}
function when(v) {
  if (!v) return null;
  const s = String(v).replace(/\s*\(.*\)\s*$/, '').trim();   // "Sat Mar 07 2026 15:34:42 GMT+0000 (Coordinated Universal Time)"
  const d = new Date(s); return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
function miles(a, b, c, d) { const r = Math.PI / 180, x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2; return 2 * 3958.8 * Math.asin(Math.min(1, Math.sqrt(x))); }
const isDiesel = f => /^(b7|b7_standard|diesel|standard_diesel)$/i.test(String(f).trim());
const isPremium = f => /b7_premium|premium/i.test(String(f));

/* ---------- Stations ---------- */
function readStations(text) {
  const { head, rows } = table(text);
  const c = {
    id: col(head, 'node_id', 'site_id', 'station_id', 'id'),
    name: col(head, 'trading_name', 'name', 'station_name', 'site_name'),
    brand: col(head, 'brand', 'brand_name'),
    a1: col(head, 'address_line_1', 'address', 'street'),
    town: col(head, 'town', 'city', 'locality'),
    pc: col(head, 'postcode', 'post_code'),
    lat: col(head, 'latitude', 'lat'),
    lon: col(head, 'longitude', 'lon', 'lng'),
    mway: col(head, 'is_motorway_service_station', 'motorway', 'is_motorway'),
    smkt: col(head, 'is_supermarket_service_station', 'supermarket', 'is_supermarket'),
    type: col(head, 'type', 'station_type', 'site_type'),
    closed: col(head, 'permanent_closure', 'closed')
  };
  if (c.id < 0 || c.lat < 0 || c.lon < 0) throw new Error(`Station file: couldn't find id/latitude/longitude columns in: ${head.join(', ')}`);
  const map = new Map();
  for (const r of rows) {
    const lat = parseFloat(r[c.lat]), lon = parseFloat(r[c.lon]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (c.closed >= 0 && truthy(r[c.closed])) continue;
    const type = c.type >= 0 ? String(r[c.type] || '') : '';
    const brand = c.brand >= 0 ? (r[c.brand] || '').trim() : '';
    let name = c.name >= 0 ? (r[c.name] || '').trim() : '';
    if (brand && name && !name.toLowerCase().includes(brand.toLowerCase())) name = `${brand} · ${name}`;
    map.set(r[c.id], {
      id: r[c.id], name: name || brand || 'Filling station', brand,
      addr: c.a1 >= 0 ? (r[c.a1] || '').trim() : '', town: c.town >= 0 ? (r[c.town] || '').trim() : '', postcode: c.pc >= 0 ? (r[c.pc] || '').trim() : '',
      lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5,
      mway: (c.mway >= 0 && truthy(r[c.mway])) || /motorway/i.test(type),
      smkt: (c.smkt >= 0 && truthy(r[c.smkt])) || /supermarket/i.test(type),
      mi: miles(CENTRE.lat, CENTRE.lon, lat, lon)
    });
  }
  return map;
}

/* ---------- Long history (one row per station, fuel and day) ---------- */
function readHistory(text, stations) {
  const { head, rows } = table(text);
  const c = {
    id: col(head, 'node_id', 'site_id', 'station_id', 'id'),
    fuel: col(head, 'fuel', 'fuel_type', 'grade', 'fuel_grade'),
    price: col(head, 'price_ppl', 'price', 'ppl', 'pence_per_litre', 'price_pence'),
    date: col(head, 'date', 'day', 'observed', 'observation_date'),
    upd: col(head, 'price_last_updated', 'last_updated', 'price_change_effective_timestamp', 'updated', 'timestamp')
  };
  if (c.id < 0 || c.fuel < 0 || c.price < 0 || c.date < 0) throw new Error(`History file: couldn't find id/fuel/price/date columns in: ${head.join(', ')}`);
  const latest = new Map(), latestPrem = new Map(), byDay = new Map();
  for (const r of rows) {
    const st = stations.get(r[c.id]); if (!st || st.mi > STORE_MILES) continue;
    const f = r[c.fuel], p = pence(r[c.price]), d = String(r[c.date] || '').slice(0, 10);
    if (p == null || !/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    const rec = { p, d, at: c.upd >= 0 ? when(r[c.upd]) : null };
    if (isDiesel(f)) {
      const cur = latest.get(st.id); if (!cur || d >= cur.d) latest.set(st.id, rec);
      if (st.mi <= HISTORY_MILES && !st.mway) { if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(p); }
    } else if (isPremium(f)) {
      const cur = latestPrem.get(st.id); if (!cur || d >= cur.d) latestPrem.set(st.id, rec);
    }
  }
  return { latest, latestPrem, byDay };
}

/* ---------- Wide CSV (official Fuel Finder layout: one row per forecourt) ---------- */
function readWide(text) {
  const { head, rows } = table(text);
  const n = head.map(norm);
  const pi = n.findIndex(h => /fuel_price_b7(_standard)?$/.test(h) || h === 'diesel' || h === 'diesel_price');
  const ti = n.findIndex(h => /price_change_effective_timestamp_b7(_standard)?$/.test(h)) >= 0 ? n.findIndex(h => /price_change_effective_timestamp_b7(_standard)?$/.test(h)) : n.findIndex(h => /price_submission_timestamp_b7(_standard)?$/.test(h));
  const qi = n.findIndex(h => /fuel_price_b7_premium$/.test(h));
  if (pi < 0) throw new Error(`Wide CSV: couldn't find a diesel price column in: ${head.join(', ')}`);
  const stations = readStations(text), latest = new Map(), latestPrem = new Map(), byDay = new Map(), today = ymd(new Date());
  const idc = col(head, 'node_id', 'site_id', 'station_id', 'id');
  for (const r of rows) {
    const st = stations.get(r[idc]); if (!st || st.mi > STORE_MILES) continue;
    const p = pence(r[pi]); if (p == null) continue;
    latest.set(st.id, { p, d: today, at: ti >= 0 ? when(r[ti]) : null });
    if (qi >= 0) { const q = pence(r[qi]); if (q != null) latestPrem.set(st.id, { p: q, d: today, at: null }); }
    if (st.mi <= HISTORY_MILES && !st.mway) { if (!byDay.has(today)) byDay.set(today, []); byDay.get(today).push(p); }
  }
  return { stations, latest, latestPrem, byDay };
}

/* ---------- Fuel ---------- */
async function buildFuel() {
  const prev = await readJson('data/fuel.json');
  let stations, latest, latestPrem, byDay, source;
  if (WIDE_CSV_URL) {
    ({ stations, latest, latestPrem, byDay } = readWide(await fetchBuf(WIDE_CSV_URL)));
    source = 'GOV.UK Fuel Finder';
  } else {
    stations = readStations(await fetchBuf(STATIONS_URL));
    log(`Stations: ${stations.size} in file, ${[...stations.values()].filter(s => s.mi <= STORE_MILES).length} within ${STORE_MILES} mi`);
    const now = new Date(), months = [ymd(now).slice(0, 7)];
    if (now.getUTCDate() <= 3) months.unshift(ymd(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))).slice(0, 7));
    latest = new Map(); latestPrem = new Map(); byDay = new Map();
    for (const m of months) {
      const url = HISTORY_URL.replace('{YYYY-MM}', m);
      try {
        const h = readHistory(await fetchBuf(url), stations);
        for (const [k, v] of h.latest) { const c = latest.get(k); if (!c || v.d >= c.d) latest.set(k, v); }
        for (const [k, v] of h.latestPrem) { const c = latestPrem.get(k); if (!c || v.d >= c.d) latestPrem.set(k, v); }
        for (const [k, v] of h.byDay) byDay.set(k, v);
        log(`History ${m}: ${h.latest.size} local diesel prices`);
      } catch (e) { log(`History ${m}: ${e.message}`); if (m === months[months.length - 1]) throw e; }
    }
    source = 'GOV.UK Fuel Finder via fuelpricetoday.co.uk';
  }
  const out = [];
  for (const [id, v] of latest) {
    const s = stations.get(id); if (!s) continue;
    out.push({ id: s.id, name: s.name, brand: s.brand, addr: s.addr, town: s.town, postcode: s.postcode, lat: s.lat, lon: s.lon, mway: s.mway, smkt: s.smkt,
      diesel: { p: v.p, at: v.at || `${v.d}T12:00:00Z`, seen: v.d }, ...(latestPrem.has(id) ? { premium: { p: latestPrem.get(id).p } } : {}) });
  }
  out.sort((a, b) => a.diesel.p - b.diesel.p);
  if (!out.length) throw new Error('No diesel prices found near the centre point. Check the source URLs/columns in the log.');

  // daily local history (merge with what we already had; keep 120 days)
  const hist = new Map((prev && Array.isArray(prev.history) ? prev.history : []).map(h => [h.d, h]));
  for (const [d, ps] of byDay) {
    if (!ps.length) continue;
    const s = [...ps].sort((a, b) => a - b), med = s[Math.floor(s.length / 2)];
    const clean = s.filter(p => Math.abs(p - med) <= 25);
    hist.set(d, { d, min: clean[0], avg: Math.round(clean.reduce((a, b) => a + b, 0) / clean.length * 10) / 10, n: clean.length });
  }
  const history = [...hist.values()].sort((a, b) => a.d < b.d ? -1 : 1).slice(-120);

  // UK average
  let uk = prev && prev.uk ? prev.uk : null;
  try {
    const { head, rows } = table(await fetchBuf(UK_DAILY_URL));
    const di = col(head, 'diesel_avg_ppl', 'diesel_average', 'diesel'), dd = col(head, 'date');
    const last = rows.filter(r => pence(r[di]) != null).pop();
    if (last) uk = { diesel: pence(last[di]), date: last[dd] };
  } catch (e) { log(`UK average: ${e.message}`); }

  return { generatedAt: new Date().toISOString(), source, licence: 'Open Government Licence v3.0', centre: CENTRE, storeMiles: STORE_MILES, historyRadius: HISTORY_MILES, uk, stations: out, history };
}

/* ---------- Bank Rate ---------- */
const MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
async function buildRates() {
  const prev = (await readJson('data/rates.json')) || {};
  const text = await fetchBuf(BOE_URL);
  const pts = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*"?(\d{1,2}) (\w{3}) (\d{4})"?\s*,\s*"?([\d.]+)"?/.exec(line);
    if (m && MON[m[2]] != null) pts.push([`${m[3]}-${pad(MON[m[2]] + 1)}-${pad(+m[1])}`, parseFloat(m[4])]);
  }
  if (!pts.length) throw new Error('Bank Rate: no rows parsed (the Bank may have blocked the request or changed the format).');
  pts.sort((a, b) => a[0] < b[0] ? -1 : 1);
  const changes = [];
  for (const [d, v] of pts) if (!changes.length || changes[changes.length - 1][1] !== v) changes.push([d, v]);
  // the first row is the start of the window, not a real change: keep only if it matches a known change
  const prevChanges = Array.isArray(prev.changes) ? prev.changes : [];
  const merged = new Map(prevChanges.map(c => [c[0], c[1]]));
  changes.slice(1).forEach(([d, v]) => merged.set(d, v));
  const all = [...merged.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1);
  const last = changes[changes.length - 1];
  return { ...prev, bankRate: last[1], since: changes.length > 1 ? last[0] : (prev.since || last[0]), changes: all.length ? all : changes, fetchedAt: new Date().toISOString(), source: 'Bank of England database, series IUDBEDR' };
}

/* ---------- main ---------- */
await mkdir('data', { recursive: true });
let failed = 0;
try { const f = await buildFuel(); await writeFile('data/fuel.json', JSON.stringify(f)); log(`fuel.json: ${f.stations.length} stations, cheapest ${f.stations[0].diesel.p}p (${f.stations[0].name})`); }
catch (e) { failed++; console.error('FUEL FAILED:', e.message); }
try { const r = await buildRates(); await writeFile('data/rates.json', JSON.stringify(r, null, 1)); log(`rates.json: Bank Rate ${r.bankRate}% since ${r.since}`); }
catch (e) { failed++; console.error('RATES FAILED:', e.message); }
if (failed === 2) process.exit(1);
