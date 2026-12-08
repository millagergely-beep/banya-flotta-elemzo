'use strict';

const DEFAULT_API_URL = 'https://script.google.com/macros/s/AKfycbw8xs-ORxj1NuhASJYfMnzYG2a6X4y0-z6zUJzP2qCrkEYOBYZjHcBYpADRpqsOOlw8HA/exec';
const LS_URL_KEY = 'mpk_flotta_api_url';
const LS_CACHE_KEY = 'mpk_flotta_cache_v1';
const LS_WATCHED_KEY = 'mpk_flotta_watched_ids_v1';
const LS_ONLY_WATCHED_KEY = 'mpk_flotta_only_watched_v1';
const GPS_OFFLINE_DAYS = 3;

const TABS = [
  ['attekintes', 'Áttekintés & Riasztások'],
  ['gepek', 'Géppark & Szerviz'],
  ['korrekciok', 'Korrekciók'],
  ['fogyasztas', 'Üzemanyag & Fogyasztás'],
  ['raktar', 'Raktári fogyások']
];

function loadWatchedSet() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_WATCHED_KEY) || '[]');
    return new Set(Array.isArray(raw) ? raw.map(String) : []);
  } catch (_) {
    return new Set();
  }
}

function saveWatchedSet(set) {
  localStorage.setItem(LS_WATCHED_KEY, JSON.stringify([...set]));
}

const STATE = {
  tab: 'gepek',
  site: 'ALL',
  q: '',
  statusFilter: 'ALL',
  onlyWatched: localStorage.getItem(LS_ONLY_WATCHED_KEY) === '1',
  watchedIds: loadWatchedSet(),
  sortCol: 'default',
  sortDir: 'asc',
  fuelFrom: '',
  fuelTo: '',
  fuelPreset: 'ALL',
  fuelMachineFilter: 'ALL',
  apiUrl: localStorage.getItem(LS_URL_KEY) || DEFAULT_API_URL,
  updatedAt: '',
  gepek: [],
  korrekciok: [],
  fogyasztasok: [],
  raktar: []
};

const $ = s => document.querySelector(s);

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toast(msg) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.style.display = 'none'; }, 3500);
}

function fmtNum(val, unit) {
  const isKm = String(unit || '').toLowerCase() === 'km';
  return Number(val || 0).toLocaleString('hu-HU', {
    minimumFractionDigits: isKm ? 0 : 1,
    maximumFractionDigits: isKm ? 0 : 1
  });
}

function fmtSignedNum(val, unit) {
  const n = Number(val) || 0;
  const sign = n > 0 ? '+' : '';
  return sign + fmtNum(n, unit) + ' ' + (unit || 'üó');
}

function fmtFuel(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '-';
  return n.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' l';
}

function fmtFt(val) {
  return Math.round(Number(val || 0)).toLocaleString('hu-HU') + ' Ft';
}

function fmtDateShort(v) {
  if (!v) return '';
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  if (isNaN(d.getTime())) return s;
  return toLocalIsoDate(d);
}

function toLocalIsoDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function countInclusiveDays(fromStr, toStr, fallbackDates) {
  if (fromStr && toStr) {
    const a = new Date(fromStr + 'T00:00:00');
    const b = new Date(toStr + 'T00:00:00');
    if (!isNaN(a.getTime()) && !isNaN(b.getTime()) && b >= a) {
      return Math.max(1, Math.round((b - a) / 86400000) + 1);
    }
  }
  const valid = (fallbackDates || []).filter(Boolean).sort();
  if (valid.length >= 2) {
    const a = new Date(valid[0] + 'T00:00:00');
    const b = new Date(valid[valid.length - 1] + 'T00:00:00');
    if (!isNaN(a.getTime()) && !isNaN(b.getTime()) && b >= a) {
      return Math.max(1, Math.round((b - a) / 86400000) + 1);
    }
  }
  return Math.max(1, new Set(valid).size || 1);
}

function extractFuelRowDate(r) {
  const raw = String(r.datum || r.ido || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const msg = String(r.megjegyzes || '');
  const isoMatch = msg.match(/(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const dotMatch = msg.match(/(\d{4})\.(\d{2})\.(\d{2})/);
  if (dotMatch) return `${dotMatch[1]}-${dotMatch[2]}-${dotMatch[3]}`;
  const mdMatch = msg.match(/\((\d{2})\.(\d{2})\s+\d{2}:\d{2}\)/);
  if (mdMatch) {
    const year = /^\d{4}/.test(String(r.honap || '')) ? String(r.honap).slice(0, 4) : String(new Date().getFullYear());
    return `${year}-${mdMatch[1]}-${mdMatch[2]}`;
  }
  const h = String(r.honap || '').trim();
  if (/^\d{4}-\d{2}$/.test(h)) return `${h}-01`;
  return '';
}

function gpsOfflineDays(utolsoGps) {
  if (!utolsoGps) return 0;
  const d = new Date(utolsoGps);
  if (isNaN(d.getTime())) return 0;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
}

function buildRefuelSeriesForMachine(m) {
  const rows = STATE.fogyasztasok
    .filter(r =>
      (r.gep_id && String(r.gep_id) === String(m.id)) ||
      (r.gep_nev && String(r.gep_nev).trim().toLowerCase() === String(m.nev).trim().toLowerCase())
    )
    .map(r => ({
      honap: String(r.honap || ''),
      work: Number(r.munkamennyiseg) || 0,
      liter: Number(r.liter) || 0,
      megjegyzes: String(r.megjegyzes || '')
    }))
    .filter(r => r.liter > 0);

  const refuels = rows.filter(r => !/tankszint csökkenés|szint csökkenés/i.test(r.megjegyzes));
  const unit = String(m.mertekegyseg || '').toLowerCase() === 'km' ? 'km' : 'üó';

  const validWorkRows = refuels.filter(r => r.work > 0 && r.liter > 0);
  const sumWork = validWorkRows.reduce((s, r) => s + r.work, 0);
  const sumLiter = validWorkRows.reduce((s, r) => s + r.liter, 0);
  const specificAvg = sumWork > 0 ? Number((sumLiter / sumWork).toFixed(2)) : null;

  const last5 = refuels.slice(-5);
  const points = last5.map(r => {
    const specific = r.work > 0 ? Number((r.liter / r.work).toFixed(2)) : r.liter;
    const isSpecific = r.work > 0;
    return {
      value: specific,
      isSpecific,
      label: isSpecific
        ? `${specific.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 2 })} l/${unit} (${r.liter} l / ${r.work} ${unit})`
        : `${r.liter.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} l`
    };
  });

  if (points.length < 2) {
    return {
      points,
      direction: points.length === 1 ? 'Stagnáló' : null,
      deltaPct: null,
      unit,
      specificAvg
    };
  }

  const firstVal = points[0].value;
  const lastVal = points[points.length - 1].value;
  const prevAvg = points.slice(0, -1).reduce((s, p) => s + p.value, 0) / (points.length - 1);
  const base = prevAvg > 0 ? prevAvg : (firstVal > 0 ? firstVal : 1);
  const deltaPct = Number((((lastVal - base) / base) * 100).toFixed(1));

  let direction = 'Stagnáló';
  if (deltaPct > 5) direction = 'Emelkedő';
  else if (deltaPct < -5) direction = 'Csökkenő';

  return { points, direction, deltaPct, unit, specificAvg };
}

function renderRefuelCurveSvg(series) {
  if (!series || !series.points || !series.points.length) {
    return '<span class="muted">-</span>';
  }

  const pts = series.points;
  const w = 52;
  const h = 16;
  const padX = 4;
  const padY = 3;

  const vals = pts.map(p => p.value);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = maxV - minV;

  const coords = pts.map((p, idx) => {
    const x = pts.length === 1
      ? w / 2
      : padX + (idx * (w - 2 * padX)) / (pts.length - 1);
    const norm = span > 0 ? (p.value - minV) / span : 0.5;
    const y = h - padY - norm * (h - 2 * padY);
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), p };
  });

  const lineColor = series.direction === 'Emelkedő'
    ? '#ef4444'
    : series.direction === 'Csökkenő'
      ? '#22c55e'
      : '#eab308';

  const polylinePts = coords.map(c => `${c.x},${c.y}`).join(' ');
  const dotsHtml = coords.map(c =>
    `<circle cx="${c.x}" cy="${c.y}" r="2.2" fill="${lineColor}"><title>${esc(c.p.label)}</title></circle>`
  ).join('');

  const arrow = series.direction === 'Emelkedő' ? '↗' : series.direction === 'Csökkenő' ? '↘' : '→';
  const pctText = series.deltaPct != null ? ` ${series.deltaPct > 0 ? '+' : ''}${series.deltaPct}%` : '';
  const titleSummary = `Utolsó ${pts.length} tankolás (${series.direction}${pctText}): ` + pts.map(p => p.label).join(' → ');

  return `
    <div style="display:inline-flex;align-items:center;gap:4px;max-width:100%" title="${esc(titleSummary)}">
      <svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="overflow:visible;display:block;flex-shrink:0">
        ${coords.length > 1 ? `<polyline fill="none" stroke="${lineColor}" stroke-width="1.4" points="${polylinePts}" />` : ''}
        ${dotsHtml}
      </svg>
      <span style="font-size:10.5px;font-weight:700;color:${lineColor};white-space:nowrap">${arrow}${esc(pctText || ' ' + series.direction)}</span>
    </div>
  `;
}

function normalizeMachine(r) {
  const cur = Number(r.aktualis_allas) || 0;
  const isKm = String(r.mertekegyseg || '').toLowerCase() === 'km';
  const cycle = Number(r.ciklus) || (isKm ? 15000 : 500);
  const oilReading = r.olajcsere_allas !== '' && r.olajcsere_allas != null ? Number(r.olajcsere_allas) : null;
  const rawNext = Number(r.kovetkezo_szerviz);
  const next = (oilReading !== null && oilReading > 0)
    ? (oilReading + cycle)
    : (Number.isFinite(rawNext) && rawNext > 0 ? rawNext : 0);

  return {
    id: String(r.id || ''),
    nev: String(r.nev || ''),
    telephely: String(r.telephely || ''),
    mertekegyseg: String(r.mertekegyseg || 'üó'),
    aktualis_allas: cur,
    korrekcio: Number(r.korrekcio) || 0,
    olajcsere_datum: fmtDateShort(r.olajcsere_datum),
    olajcsere_allas: oilReading,
    kovetkezo_szerviz: next,
    ciklus: cycle,
    sarga_kuszob: Number(r.sarga_kuszob) || (isKm ? 5000 : 50),
    piros_kuszob: Number(r.piros_kuszob) || (isKm ? 1000 : 10),
    itrack_id: String(r.itrack_id || ''),
    megjegyzes: String(r.megjegyzes || ''),
    utolso_gps: r.utolso_gps ? String(r.utolso_gps) : '',
    uzemanyag_szint: r.uzemanyag_szint !== '' && r.uzemanyag_szint != null && Number.isFinite(Number(r.uzemanyag_szint))
      ? Number(r.uzemanyag_szint) : null,
    fogyasztas_trend: r.fogyasztas_trend !== '' && r.fogyasztas_trend != null && Number.isFinite(Number(r.fogyasztas_trend))
      ? Number(r.fogyasztas_trend) : null,
    kiemelt: r.kiemelt === true || String(r.kiemelt).toUpperCase() === 'TRUE',
    ora_forras: String(r.ora_forras || ''),
    szerviz_allapot: String(r.szerviz_allapot || '')
  };
}

function isMachineWatched(m) {
  return m.kiemelt || STATE.watchedIds.has(String(m.id));
}

function hasValidServiceLimit(m) {
  if (!(m.kovetkezo_szerviz > 0)) return false;
  if (m.olajcsere_allas !== null && m.olajcsere_allas > 0) return true;
  if (m.aktualis_allas > 0 && m.kovetkezo_szerviz <= m.aktualis_allas) return false;
  if (m.szerviz_allapot === 'Szervizhatár ellenőrzendő') return false;
  return true;
}

function enrichMachines(list) {
  return list.map(m => {
    const validLimit = hasValidServiceLimit(m);
    const remaining = validLimit ? (m.kovetkezo_szerviz - m.aktualis_allas) : null;
    const offlineDays = gpsOfflineDays(m.utolso_gps);
    const refuelSeries = buildRefuelSeriesForMachine(m);
    const watched = isMachineWatched(m);
    let level = 'good';
    let sortKey = 4;

    if (watched) {
      level = 'pinned';
      sortKey = 0;
    } else if (!validLimit) {
      level = 'check';
      sortKey = 3;
    } else if (remaining <= m.piros_kuszob) {
      level = 'crit';
      sortKey = 1;
    } else if (remaining <= m.sarga_kuszob) {
      level = 'warn';
      sortKey = 2;
    } else if (offlineDays >= GPS_OFFLINE_DAYS) {
      level = 'gps';
      sortKey = 5;
    }

    return {
      ...m,
      watched,
      validLimit,
      remaining,
      offlineDays,
      refuelSeries,
      fajlagos: refuelSeries.specificAvg,
      level,
      sortKey
    };
  });
}

function sortMachines(list) {
  const dir = STATE.sortDir === 'desc' ? -1 : 1;
  const col = STATE.sortCol;

  return list.slice().sort((a, b) => {
    if (col === 'default') {
      if (a.sortKey !== b.sortKey) return a.sortKey - b.sortKey;
      if (a.remaining != null && b.remaining != null) return a.remaining - b.remaining;
      return a.nev.localeCompare(b.nev, 'hu');
    }
    if (col === 'allapot') return (a.sortKey - b.sortKey) * dir || a.nev.localeCompare(b.nev, 'hu');
    if (col === 'nev') return a.nev.localeCompare(b.nev, 'hu') * dir;
    if (col === 'aktualis_allas') return ((a.aktualis_allas || 0) - (b.aktualis_allas || 0)) * dir;
    if (col === 'olajcsere') {
      const da = a.olajcsere_datum || '';
      const db = b.olajcsere_datum || '';
      if (!da && !db) return 0;
      if (!da) return 1;
      if (!db) return -1;
      return da.localeCompare(db) * dir;
    }
    if (col === 'kovetkezo_szerviz') {
      const va = a.validLimit ? a.kovetkezo_szerviz : Number.POSITIVE_INFINITY;
      const vb = b.validLimit ? b.kovetkezo_szerviz : Number.POSITIVE_INFINITY;
      if (va === vb) return 0;
      if (!Number.isFinite(va)) return 1;
      if (!Number.isFinite(vb)) return -1;
      return (va - vb) * dir;
    }
    if (col === 'hatralevo') {
      if (a.remaining == null && b.remaining == null) return 0;
      if (a.remaining == null) return 1;
      if (b.remaining == null) return -1;
      return (a.remaining - b.remaining) * dir;
    }
    if (col === 'tankszint') {
      if (a.uzemanyag_szint == null && b.uzemanyag_szint == null) return 0;
      if (a.uzemanyag_szint == null) return 1;
      if (b.uzemanyag_szint == null) return -1;
      return (a.uzemanyag_szint - b.uzemanyag_szint) * dir;
    }
    if (col === 'fajlagos') {
      if (a.fajlagos == null && b.fajlagos == null) return 0;
      if (a.fajlagos == null) return 1;
      if (b.fajlagos == null) return -1;
      return (a.fajlagos - b.fajlagos) * dir;
    }
    if (col === 'trend') {
      const ta = a.refuelSeries?.deltaPct ?? null;
      const tb = b.refuelSeries?.deltaPct ?? null;
      if (ta == null && tb == null) return 0;
      if (ta == null) return 1;
      if (tb == null) return -1;
      return (ta - tb) * dir;
    }
    if (col === 'megjegyzes') return (a.megjegyzes || '').localeCompare(b.megjegyzes || '', 'hu') * dir;
    if (col === 'kiemelt') return ((b.watched ? 1 : 0) - (a.watched ? 1 : 0)) * dir || a.nev.localeCompare(b.nev, 'hu');
    return 0;
  });
}

function filteredMachines() {
  const all = enrichMachines(STATE.gepek);
  const filtered = all.filter(m => {
    if (STATE.onlyWatched && !m.watched) return false;
    if (STATE.site !== 'ALL' && m.telephely !== STATE.site) return false;
    if (STATE.statusFilter === 'URGENT' && (!m.validLimit || m.remaining > m.sarga_kuszob)) return false;
    if (STATE.statusFilter === 'CHECK' && m.validLimit) return false;
    if (STATE.statusFilter === 'GPS' && m.offlineDays < GPS_OFFLINE_DAYS) return false;
    if (STATE.statusFilter === 'PINNED' && !m.watched) return false;
    if (STATE.q) {
      const q = STATE.q.toLowerCase();
      if (!(m.nev.toLowerCase().includes(q) || m.megjegyzes.toLowerCase().includes(q) || m.ora_forras.toLowerCase().includes(q))) {
        return false;
      }
    }
    return true;
  });
  return sortMachines(filtered);
}

window.toggleSort = function(col) {
  if (STATE.sortCol === col) {
    STATE.sortDir = STATE.sortDir === 'asc' ? 'desc' : 'asc';
  } else {
    STATE.sortCol = col;
    STATE.sortDir = 'asc';
  }
  render();
};

function thSortable(col, label, extraClass = '') {
  const active = STATE.sortCol === col;
  const arrow = active ? (STATE.sortDir === 'asc' ? '▲' : '▼') : '⇅';
  return `<th class="${extraClass}" onclick="toggleSort('${col}')" style="cursor:pointer;user-select:none" title="Rendezés: ${esc(label)}">${esc(label)} <span style="opacity:${active ? '1' : '0.4'};font-size:9px">${arrow}</span></th>`;
}

async function apiGet(params = '') {
  const sep = STATE.apiUrl.includes('?') ? '&' : '?';
  const url = params ? `${STATE.apiUrl}${sep}${params}` : STATE.apiUrl;
  const resp = await fetch(url, { cache: 'no-store' });
  return await resp.json();
}

async function apiPost(payload) {
  const resp = await fetch(STATE.apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload)
  });
  return await resp.json();
}

async function loadData(showNotify = false, triggerSync = false) {
  const statusEl = $('#status-line');
  if (statusEl) statusEl.textContent = triggerSync ? 'Élő szinkronizálás (iTrack + termelési napló)…' : 'Adatok betöltése…';
  try {
    const data = await apiGet(triggerSync ? 'action=sync' : '');
    if (!data.ok) throw new Error(data.error || 'Szerverhiba');
    STATE.gepek = (data.gepek || []).map(normalizeMachine);
    STATE.korrekciok = data.korrekciok || [];
    STATE.fogyasztasok = data.fogyasztasok || [];
    STATE.raktar = data.raktar || [];
    STATE.updatedAt = data.updatedAt || '';
    localStorage.setItem(LS_CACHE_KEY, JSON.stringify({
      gepek: STATE.gepek,
      korrekciok: STATE.korrekciok,
      fogyasztasok: STATE.fogyasztasok,
      raktar: STATE.raktar,
      updatedAt: STATE.updatedAt
    }));
    syncSiteOptions();
    if (statusEl) statusEl.textContent = `Banya_Flotta_DB · Frissítve: ${STATE.updatedAt || 'most'}`;
    if (showNotify) toast('Élő adatok frissítve!');
  } catch (err) {
    const rawCache = localStorage.getItem(LS_CACHE_KEY);
    if (rawCache) {
      const c = JSON.parse(rawCache);
      STATE.gepek = (c.gepek || []).map(normalizeMachine);
      STATE.korrekciok = c.korrekciok || [];
      STATE.fogyasztasok = c.fogyasztasok || [];
      STATE.raktar = c.raktar || [];
      STATE.updatedAt = c.updatedAt || '';
      syncSiteOptions();
    }
    if (statusEl) statusEl.textContent = `Hiba: ${err.message}`;
    if (showNotify) toast('Hiba: ' + err.message);
  }
  render();
}

function syncSiteOptions() {
  const sel = $('#site-filter');
  if (!sel) return;
  const current = sel.value || 'ALL';
  const baseSites = ['Csúcsos-hegy', 'Polgárdi-Kőszárhegy'];
  const dynamicSites = STATE.gepek.map(m => m.telephely).filter(Boolean);
  const allSites = [...new Set([...baseSites, ...dynamicSites])];
  sel.innerHTML = '<option value="ALL">Minden telephely</option>' +
    allSites.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
  sel.value = allSites.includes(current) || current === 'ALL' ? current : 'ALL';
  STATE.site = sel.value;
}

function renderTabs() {
  const nav = $('#tabs');
  if (!nav) return;
  nav.innerHTML = TABS.map(([id, label]) =>
    `<a href="#${id}" data-tab="${id}" ${STATE.tab === id ? 'aria-current="page"' : ''}>${esc(label)}</a>`
  ).join('');
  nav.querySelectorAll('a').forEach(a => {
    a.addEventListener('click', e => {
      e.preventDefault();
      STATE.tab = a.dataset.tab;
      render();
    });
  });
}

function renderOverview(main) {
  const all = enrichMachines(STATE.gepek);
  const siteAll = all.filter(m => (!STATE.onlyWatched || m.watched) && (STATE.site === 'ALL' || m.telephely === STATE.site));
  const redList = siteAll.filter(m => m.validLimit && m.remaining <= m.piros_kuszob);
  const yellowList = siteAll.filter(m => m.validLimit && m.remaining > m.piros_kuszob && m.remaining <= m.sarga_kuszob);
  const checkList = siteAll.filter(m => !m.validLimit);
  const gpsList = siteAll.filter(m => m.offlineDays >= GPS_OFFLINE_DAYS);
  const urgentList = [...redList, ...yellowList].sort((a, b) => a.remaining - b.remaining);
  const whSum = STATE.raktar.reduce((s, r) => s + (Number(r.netto_ft) || 0), 0);

  main.innerHTML = `
    <div class="kpis">
      <div class="kpi">
        <div class="lbl">${STATE.onlyWatched ? 'Figyelt gépek' : 'Géppark'}</div>
        <div class="val">${siteAll.length} db</div>
        <div class="sub">Olajcsere rögzítésre vár: ${checkList.length} db</div>
      </div>
      <div class="kpi crit">
        <div class="lbl">🔴 Piros szervizriasztás</div>
        <div class="val">${redList.length} db</div>
        <div class="sub">Olajcsere ciklus végén</div>
      </div>
      <div class="kpi warn">
        <div class="lbl">🟡 Sárga figyelmeztetés</div>
        <div class="val">${yellowList.length} db</div>
        <div class="sub">Közelgő olajcsere</div>
      </div>
      <div class="kpi">
        <div class="lbl">📡 GPS stagnálás (3+ nap)</div>
        <div class="val">${gpsList.length} db</div>
        <div class="sub">Nincs frissülő jel</div>
      </div>
      <div class="kpi good">
        <div class="lbl">Raktári anyagköltség</div>
        <div class="val">${fmtFt(whSum)}</div>
        <div class="sub">${STATE.raktar.length} tétel rögzítve</div>
      </div>
    </div>

    ${urgentList.length ? `
      <div class="card">
        <div class="card-h">
          <h3>🚨 Esedékes olajcserék és szervizek</h3>
          <span class="muted">${urgentList.length} gép igényel figyelmet</span>
        </div>
        <div class="tw">
          <table>
            <thead>
              <tr>
                <th>Szint</th>
                <th>Gép / Rendszám</th>
                <th class="n">Aktuális</th>
                <th>Utolsó olajcsere</th>
                <th class="n">Köv. szerviz</th>
                <th class="n">Hátralévő</th>
                <th>Művelet</th>
              </tr>
            </thead>
            <tbody>
              ${urgentList.map(m => {
                const isRed = m.remaining <= m.piros_kuszob;
                return `
                  <tr>
                    <td><span class="pill ${isRed ? 'crit' : 'warn'}">${isRed ? 'PIROS' : 'SÁRGA'}</span></td>
                    <td><b>${esc(m.nev)}</b></td>
                    <td class="n">${fmtNum(m.aktualis_allas, m.mertekegyseg)} ${esc(m.mertekegyseg)}</td>
                    <td>${m.olajcsere_datum ? `${esc(m.olajcsere_datum)} (${fmtNum(m.olajcsere_allas, m.mertekegyseg)})` : '-'}</td>
                    <td class="n">${fmtNum(m.kovetkezo_szerviz, m.mertekegyseg)} ${esc(m.mertekegyseg)}</td>
                    <td class="n" style="color:${isRed ? 'var(--crit)' : 'var(--warn)'};font-weight:700">${fmtNum(m.remaining, m.mertekegyseg)} ${esc(m.mertekegyseg)}</td>
                    <td><button class="btn sm primary" onclick="openOilModal('${esc(m.id)}')">🛢️ Olajcsere</button></td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : `<div class="card"><span class="pill good">RENDBEN</span> Nincs esedékes olajcsere riasztás a kiválasztott gépeknél.</div>`}
  `;
}

function renderFleet(main) {
  const rows = filteredMachines();
  const watchedCount = enrichMachines(STATE.gepek).filter(m => m.watched).length;

  main.innerHTML = `
    <div class="card" style="padding:10px">
      <div class="card-h">
        <h3>📊 Géppark &amp; Szerviz (${rows.length} / ${STATE.gepek.length} gép)</h3>
        <div class="ctl-bar">
          <button class="btn sm ${STATE.onlyWatched ? 'primary' : ''}" id="btn-toggle-watched" title="Csak a rendszeresen figyelt / kiemelt gépek mutatása">
            ${STATE.onlyWatched ? `⭐ Figyelt gépek (${watchedCount})` : `☆ Minden gép (Figyelt: ${watchedCount})`}
          </button>
          <button class="btn sm" id="btn-watch-picker">🎯 Figyelt gépek kiválasztása</button>
          <input type="search" id="fleet-q" class="inp" style="width:165px" placeholder="Keresés…" value="${esc(STATE.q)}">
          <select id="fleet-st" class="sel">
            <option value="ALL" ${STATE.statusFilter === 'ALL' ? 'selected' : ''}>Minden állapot</option>
            <option value="URGENT" ${STATE.statusFilter === 'URGENT' ? 'selected' : ''}>Piros / Sárga</option>
            <option value="CHECK" ${STATE.statusFilter === 'CHECK' ? 'selected' : ''}>Ellenőrzendő</option>
            <option value="GPS" ${STATE.statusFilter === 'GPS' ? 'selected' : ''}>GPS 3+ nap</option>
            <option value="PINNED" ${STATE.statusFilter === 'PINNED' ? 'selected' : ''}>Csak figyelt</option>
          </select>
          ${STATE.sortCol !== 'default' ? `<button class="btn sm" onclick="STATE.sortCol='default';STATE.sortDir='asc';render()">Alap</button>` : ''}
          <button class="btn sm primary" id="btn-new-machine">+ Gép</button>
        </div>
      </div>

      <div id="watch-picker-panel" style="display:none;background:var(--sunk);padding:10px;border-radius:10px;margin-bottom:10px;border:1px solid var(--line)">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px">
          <b>Pipáld ki, mely gépeket szeretnéd rendszeresen látni a szűrt nézetben:</b>
          <div style="display:flex;gap:6px">
            <button class="btn sm" id="btn-watch-clear">Kijelölés törlése</button>
            <button class="btn sm primary" id="btn-watch-apply">Szűrés alkalmazása</button>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:6px;max-height:220px;overflow-y:auto;padding:4px">
          ${STATE.gepek.slice().sort((a, b) => a.nev.localeCompare(b.nev, 'hu')).map(g => {
            const checked = isMachineWatched(g);
            return `
              <label style="display:flex;align-items:center;gap:6px;font-size:12px;background:var(--surface);padding:4px 8px;border-radius:6px;border:1px solid var(--line);cursor:pointer">
                <input type="checkbox" class="watch-chk" data-id="${esc(g.id)}" ${checked ? 'checked' : ''}>
                <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(g.nev)}</span>
              </label>
            `;
          }).join('')}
        </div>
      </div>

      <div id="machine-editor" style="display:none;background:var(--sunk);padding:10px;border-radius:10px;margin-bottom:10px;border:1px solid var(--line)">
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
          <label>Meglévő gép
            <select id="ed-select" class="sel">
              <option value="">-- Új gép --</option>
              ${STATE.gepek.map(g => `<option value="${esc(g.id)}">${esc(g.nev)}</option>`).join('')}
            </select>
          </label>
          <label>Gép neve / Rendszám <input type="text" id="ed-nev" class="inp"></label>
          <label>Mértékegység
            <select id="ed-unit" class="sel">
              <option value="üó">üó</option>
              <option value="km">km</option>
            </select>
          </label>
          <label>Aktuális állás <input type="number" step="0.1" id="ed-cur" class="inp"></label>
          <label>Olajcsere dátuma <input type="date" id="ed-oil-date" class="inp"></label>
          <label>Olajcsere állás <input type="number" step="0.1" id="ed-oil-allas" class="inp"></label>
          <label>Ciklus <input type="number" id="ed-cyc" class="inp" value="500"></label>
          <label>Sárga (&lt;=) <input type="number" id="ed-yel" class="inp" value="50"></label>
          <label>Piros (&lt;=) <input type="number" id="ed-red" class="inp" value="10"></label>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button class="btn sm" id="btn-ed-cancel">Mégse</button>
          <button class="btn sm primary" id="btn-ed-save">Mentés</button>
        </div>
      </div>

      <div class="tw" style="overflow-x:hidden">
        <table class="fit-tbl">
          <colgroup>
            <col style="width:78px">
            <col style="width:18%">
            <col style="width:92px">
            <col style="width:86px">
            <col style="width:86px">
            <col style="width:84px">
            <col style="width:68px">
            <col style="width:74px">
            <col style="width:132px">
            <col style="width:128px">
            <col style="width:44px">
            <col style="width:42px">
          </colgroup>
          <thead>
            <tr>
              ${thSortable('allapot', 'Állapot')}
              ${thSortable('nev', 'Gép / Rendszám')}
              ${thSortable('aktualis_allas', 'Aktuális', 'n')}
              ${thSortable('olajcsere', 'Olajcsere')}
              ${thSortable('kovetkezo_szerviz', 'Köv. szerv.', 'n')}
              ${thSortable('hatralevo', 'Hátralévő', 'n')}
              ${thSortable('tankszint', 'Tank', 'n')}
              ${thSortable('fajlagos', 'Fajlagos', 'n')}
              ${thSortable('trend', '5 tankolás')}
              ${thSortable('megjegyzes', 'Megjegyzés')}
              ${thSortable('olajcsere', 'Olaj')}
              ${thSortable('kiemelt', '⭐')}
            </tr>
          </thead>
          <tbody>
            ${rows.length ? rows.map(m => {
              let badge = '<span class="pill good">OK</span>';
              if (m.watched) badge = '<span class="pill warn">FIGYELT</span>';
              else if (!m.validLimit) badge = '<span class="pill warn" title="Szervizhatár ellenőrzendő">Ellenőrz.</span>';
              else if (m.level === 'crit') badge = '<span class="pill crit">PIROS</span>';
              else if (m.level === 'warn') badge = '<span class="pill warn">SÁRGA</span>';
              else if (m.level === 'gps') badge = `<span class="pill warn">GPS ${m.offlineDays}n</span>`;

              const oilCell = m.olajcsere_datum
                ? `<div><b>${esc(m.olajcsere_datum.slice(5))}</b></div><div class="muted" style="font-size:10.5px">${fmtNum(m.olajcsere_allas, m.mertekegyseg)}</div>`
                : '<span class="muted">-</span>';

              const remHtml = !m.validLimit
                ? '<span class="muted">-</span>'
                : `<span style="font-weight:700;color:${m.level === 'crit' ? 'var(--crit)' : m.level === 'warn' ? 'var(--warn)' : 'var(--ink)'}">${fmtNum(m.remaining, m.mertekegyseg)}</span>`;

              const unitShort = String(m.mertekegyseg || '').toLowerCase() === 'km' ? 'km' : 'üó';
              const fajlagosHtml = m.fajlagos != null
                ? `<b>${m.fajlagos.toLocaleString('hu-HU', { minimumFractionDigits: unitShort === 'km' ? 2 : 1, maximumFractionDigits: 2 })}</b> <span class="muted">l/${unitShort}</span>`
                : '<span class="muted">-</span>';

              const curveHtml = renderRefuelCurveSvg(m.refuelSeries);

              return `
                <tr>
                  <td>${badge}</td>
                  <td style="overflow:hidden">
                    <div style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(m.nev)}">${esc(m.nev)}</div>
                    ${m.ora_forras ? `<div class="muted" style="font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(m.ora_forras)}">${esc(m.ora_forras)}</div>` : ''}
                  </td>
                  <td class="n"><b>${fmtNum(m.aktualis_allas, m.mertekegyseg)} ${esc(m.mertekegyseg)}</b></td>
                  <td>${oilCell}</td>
                  <td class="n muted">${m.validLimit ? fmtNum(m.kovetkezo_szerviz, m.mertekegyseg) : '-'}</td>
                  <td class="n">${remHtml}</td>
                  <td class="n">${m.uzemanyag_szint != null ? fmtFuel(m.uzemanyag_szint) : '<span class="muted">-</span>'}</td>
                  <td class="n">${fajlagosHtml}</td>
                  <td style="overflow:hidden">${curveHtml}</td>
                  <td>
                    <div style="display:flex;gap:3px">
                      <input type="text" class="inp" id="cmt-${esc(m.id)}" value="${esc(m.megjegyzes)}" style="padding:2px 5px;width:100%;min-width:0;font-size:11.5px" onkeydown="if(event.key==='Enter') saveComment('${esc(m.id)}')">
                      <button class="btn sm" style="padding:2px 5px" onclick="saveComment('${esc(m.id)}')" title="Mentés">💾</button>
                    </div>
                  </td>
                  <td style="text-align:center"><button class="btn sm primary" style="padding:2px 6px;font-size:11px" onclick="openOilModal('${esc(m.id)}')" title="Olajcsere rögzítése">🛢️</button></td>
                  <td style="text-align:center"><input type="checkbox" ${m.watched ? 'checked' : ''} onchange="togglePin('${esc(m.id)}', this.checked)" title="Figyelt gép"></td>
                </tr>
              `;
            }).join('') : `<tr><td colspan="12" class="muted" style="text-align:center;padding:20px">Nincs találat a jelenlegi szűrésre.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>

    <dialog id="dlg-oil">
      <h3 style="margin-top:0" id="oil-title">Olajcsere rögzítése</h3>
      <input type="hidden" id="oil-machine-id">
      <div class="form-grid">
        <label>Olajcsere dátuma <input type="date" id="oil-date" class="inp"></label>
        <label>Olajcsere-kori állás (<span id="oil-unit-lbl">üó</span>) <input type="number" step="0.1" id="oil-reading" class="inp"></label>
        <label>Csereciklus (<span id="oil-cyc-lbl">üó</span>) <input type="number" id="oil-cycle" class="inp"></label>
        <label>Következő esedékes szerviz <input type="text" id="oil-next-preview" class="inp" readonly></label>
      </div>
      <div style="display:flex;justify-content:space-between;margin-top:14px">
        <button class="btn" onclick="document.getElementById('dlg-oil').close()">Mégse</button>
        <button class="btn primary" id="btn-save-oil">Olajcsere mentése</button>
      </div>
    </dialog>
  `;

  $('#btn-toggle-watched')?.addEventListener('click', () => {
    STATE.onlyWatched = !STATE.onlyWatched;
    localStorage.setItem(LS_ONLY_WATCHED_KEY, STATE.onlyWatched ? '1' : '0');
    render();
  });

  const wp = $('#watch-picker-panel');
  $('#btn-watch-picker')?.addEventListener('click', () => {
    wp.style.display = wp.style.display === 'none' ? 'block' : 'none';
  });
  $('#btn-watch-clear')?.addEventListener('click', () => {
    document.querySelectorAll('.watch-chk').forEach(ch => { ch.checked = false; });
  });
  $('#btn-watch-apply')?.addEventListener('click', () => {
    const nextSet = new Set();
    document.querySelectorAll('.watch-chk:checked').forEach(ch => nextSet.add(String(ch.dataset.id)));
    STATE.watchedIds = nextSet;
    saveWatchedSet(nextSet);
    STATE.onlyWatched = nextSet.size > 0;
    localStorage.setItem(LS_ONLY_WATCHED_KEY, STATE.onlyWatched ? '1' : '0');
    wp.style.display = 'none';
    render();
    toast(`${nextSet.size} gép beállítva a rendszeresen figyelt listába!`);
  });

  $('#fleet-q')?.addEventListener('input', e => {
    STATE.q = e.target.value;
    render();
    const inp = $('#fleet-q');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  });
  $('#fleet-st')?.addEventListener('change', e => { STATE.statusFilter = e.target.value; render(); });

  const ed = $('#machine-editor');
  $('#btn-new-machine')?.addEventListener('click', () => { ed.style.display = ed.style.display === 'none' ? 'block' : 'none'; });
  $('#btn-ed-cancel')?.addEventListener('click', () => { ed.style.display = 'none'; });
  $('#ed-select')?.addEventListener('change', e => {
    const g = STATE.gepek.find(x => x.id === e.target.value);
    if (!g) {
      $('#ed-nev').value = '';
      $('#ed-cur').value = '';
      $('#ed-oil-date').value = '';
      $('#ed-oil-allas').value = '';
      $('#ed-cyc').value = 500;
      $('#ed-yel').value = 50;
      $('#ed-red').value = 10;
      return;
    }
    $('#ed-nev').value = g.nev;
    $('#ed-unit').value = g.mertekegyseg;
    $('#ed-cur').value = g.aktualis_allas;
    $('#ed-oil-date').value = g.olajcsere_datum || '';
    $('#ed-oil-allas').value = g.olajcsere_allas ?? '';
    $('#ed-cyc').value = g.ciklus;
    $('#ed-yel').value = g.sarga_kuszob;
    $('#ed-red').value = g.piros_kuszob;
  });
  $('#btn-ed-save')?.addEventListener('click', saveMachineEditor);

  const updateOilPreview = () => {
    const r = Number($('#oil-reading')?.value) || 0;
    const c = Number($('#oil-cycle')?.value) || 0;
    const u = $('#oil-unit-lbl')?.textContent || 'üó';
    const prev = $('#oil-next-preview');
    if (prev) prev.value = `${fmtNum(r + c, u)} ${u}`;
  };
  $('#oil-reading')?.addEventListener('input', updateOilPreview);
  $('#oil-cycle')?.addEventListener('input', updateOilPreview);
  $('#btn-save-oil')?.addEventListener('click', submitOilChange);
}

function renderCorrections(main) {
  const sortedMachines = STATE.gepek.slice().sort((a, b) => a.nev.localeCompare(b.nev, 'hu'));
  const machineMap = new Map(STATE.gepek.map(m => [String(m.id), m]));
  const nameMap = new Map(STATE.gepek.map(m => [String(m.nev || '').trim().toLowerCase(), m]));

  main.innerHTML = `
    <div class="card">
      <div class="card-h">
        <h3>🔧 Számlálócsere korrekció (üzemóra / km)</h3>
        <span class="muted">A korrekció hozzáadódik a gép óraállásához vagy km-éhez</span>
      </div>

      <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr));margin-bottom:12px">
        <label>Gép kiválasztása
          <select id="korr-machine" class="sel">
            ${sortedMachines.map(g => `<option value="${esc(g.id)}">${esc(g.nev)} (${esc(g.mertekegyseg)})</option>`).join('')}
          </select>
        </label>
        <label>Dátum <input type="date" id="korr-date" class="inp" value="${toLocalIsoDate(new Date())}"></label>
        <label>Korrekció (+ / - üó vagy km) <input type="number" step="0.1" id="korr-val" class="inp" placeholder="pl. -165.7 vagy 1200"></label>
        <label>Megjegyzés / Csere oka <input type="text" id="korr-note" class="inp" placeholder="pl. számlálócsere / bázis beállítás"></label>
      </div>
      <div style="display:flex;justify-content:flex-end;margin-bottom:16px">
        <button class="btn primary" id="btn-add-korr">+ Korrekció rögzítése</button>
      </div>

      <div class="tw">
        <table>
          <thead>
            <tr>
              <th>Dátum</th>
              <th>Gép</th>
              <th class="n">Korrekció</th>
              <th class="n">Korrigált aktuális állás</th>
              <th>Megjegyzés</th>
              <th>Művelet</th>
            </tr>
          </thead>
          <tbody>
            ${STATE.korrekciok.length ? STATE.korrekciok.slice().reverse().map(k => {
              const m = machineMap.get(String(k.gep_id)) || nameMap.get(String(k.gep_nev || '').trim().toLowerCase());
              const unit = m ? m.mertekegyseg : 'üó';
              const gName = m ? m.nev : (k.gep_nev || k.gep_id);
              const curVal = m ? `${fmtNum(m.aktualis_allas, unit)} ${esc(unit)}` : '-';
              return `
                <tr>
                  <td>${esc(fmtDateShort(k.datum))}</td>
                  <td><b>${esc(gName)}</b></td>
                  <td class="n" style="font-weight:700">${fmtSignedNum(k.korrekcio_ertek, unit)}</td>
                  <td class="n">${curVal}</td>
                  <td class="muted">${esc(k.megjegyzes || '-')}</td>
                  <td><button class="btn sm" onclick="deleteCorrection('${esc(k.id)}')">🗑️ Törlés</button></td>
                </tr>
              `;
            }).join('') : `<tr><td colspan="6" class="muted" style="text-align:center;padding:20px">Még nincs rögzített számláló-korrekció.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  $('#btn-add-korr')?.addEventListener('click', addCorrection);
}

async function addCorrection() {
  const gepId = $('#korr-machine')?.value;
  const datum = $('#korr-date')?.value || toLocalIsoDate(new Date());
  const rawVal = $('#korr-val')?.value;
  const corrVal = Number(String(rawVal || '').replace(',', '.'));
  const megjegyzes = $('#korr-note')?.value.trim() || 'Számlálócsere korrekció';
  const m = STATE.gepek.find(x => x.id === gepId);

  if (!m) { toast('Válassz ki egy gépet!'); return; }
  if (!Number.isFinite(corrVal) || corrVal === 0) { toast('Adj meg nem-nulla korrekciós értéket!'); return; }

  const tempId = 'k_' + Date.now();
  const rec = {
    id: tempId,
    datum,
    gep_id: m.id,
    gep_nev: m.nev,
    korrekcio_ertek: corrVal,
    megjegyzes
  };
  STATE.korrekciok.push(rec);
  m.korrekcio = Number(((m.korrekcio || 0) + corrVal).toFixed(2));
  m.aktualis_allas = Math.max(0, Number(((m.aktualis_allas || 0) + corrVal).toFixed(1)));
  render();

  const res = await apiPost({
    action: 'addCorrection',
    datum,
    gep_id: m.id,
    gep_nev: m.nev,
    korrekcio_ertek: corrVal,
    megjegyzes
  });
  toast(res.ok ? `${m.nev}: korrekció mentve (${fmtSignedNum(corrVal, m.mertekegyseg)})` : 'Hiba: ' + res.error);
}

window.deleteCorrection = async function(id) {
  const idx = STATE.korrekciok.findIndex(k => String(k.id) === String(id));
  if (idx < 0) return;
  const removed = STATE.korrekciok[idx];
  STATE.korrekciok.splice(idx, 1);
  const m = STATE.gepek.find(x => String(x.id) === String(removed.gep_id))
    || STATE.gepek.find(x => String(x.nev || '').trim().toLowerCase() === String(removed.gep_nev || '').trim().toLowerCase());
  if (m) {
    const corrVal = Number(removed.korrekcio_ertek) || 0;
    m.korrekcio = Number(((m.korrekcio || 0) - corrVal).toFixed(2));
    m.aktualis_allas = Math.max(0, Number(((m.aktualis_allas || 0) - corrVal).toFixed(1)));
  }
  render();
  const res = await apiPost({ action: 'deleteCorrection', id });
  toast(res.ok ? 'Korrekció törölve!' : 'Hiba: ' + res.error);
};

window.openOilModal = function(id) {
  const m = STATE.gepek.find(x => x.id === id);
  if (!m) return;
  const dlg = $('#dlg-oil');
  if (!dlg) return;
  $('#oil-machine-id').value = m.id;
  $('#oil-title').textContent = `🛢️ Olajcsere rögzítése – ${m.nev}`;
  $('#oil-date').value = m.olajcsere_datum || toLocalIsoDate(new Date());
  $('#oil-reading').value = m.aktualis_allas || m.olajcsere_allas || 0;
  $('#oil-cycle').value = m.ciklus || (m.mertekegyseg === 'km' ? 15000 : 500);
  $('#oil-unit-lbl').textContent = m.mertekegyseg;
  $('#oil-cyc-lbl').textContent = m.mertekegyseg;
  $('#oil-next-preview').value = `${fmtNum((Number($('#oil-reading').value) || 0) + (Number($('#oil-cycle').value) || 0), m.mertekegyseg)} ${m.mertekegyseg}`;
  dlg.showModal();
};

async function submitOilChange() {
  const id = $('#oil-machine-id').value;
  const oilDate = $('#oil-date').value;
  const oilReading = Number($('#oil-reading').value);
  const cycle = Number($('#oil-cycle').value) || 500;
  const m = STATE.gepek.find(x => x.id === id);
  if (!m) return;

  m.olajcsere_datum = oilDate;
  m.olajcsere_allas = oilReading;
  m.ciklus = cycle;
  m.kovetkezo_szerviz = oilReading + cycle;
  if (oilReading > m.aktualis_allas) m.aktualis_allas = oilReading;
  m.szerviz_allapot = 'OK';
  $('#dlg-oil')?.close();
  render();

  const res = await apiPost({
    action: 'recordOilChange',
    id,
    oilDate,
    oilReading,
    cycle
  });
  toast(res.ok ? `${m.nev}: olajcsere rögzítve, köv. szerviz: ${fmtNum(m.kovetkezo_szerviz, m.mertekegyseg)} ${m.mertekegyseg}` : 'Hiba: ' + res.error);
}

window.applyFuelPreset = function(preset) {
  const now = new Date();
  STATE.fuelPreset = preset;

  if (preset === 'ALL') {
    STATE.fuelFrom = '';
    STATE.fuelTo = '';
  } else if (preset === 'TODAY') {
    const s = toLocalIsoDate(now);
    STATE.fuelFrom = s;
    STATE.fuelTo = s;
  } else if (preset === 'YESTERDAY') {
    const d = new Date(now.getTime() - 86400000);
    const s = toLocalIsoDate(d);
    STATE.fuelFrom = s;
    STATE.fuelTo = s;
  } else if (preset === 'LAST_7') {
    STATE.fuelFrom = toLocalIsoDate(new Date(now.getTime() - 6 * 86400000));
    STATE.fuelTo = toLocalIsoDate(now);
  } else if (preset === 'LAST_30') {
    STATE.fuelFrom = toLocalIsoDate(new Date(now.getTime() - 29 * 86400000));
    STATE.fuelTo = toLocalIsoDate(now);
  } else if (preset === 'THIS_MONTH') {
    STATE.fuelFrom = toLocalIsoDate(new Date(now.getFullYear(), now.getMonth(), 1));
    STATE.fuelTo = toLocalIsoDate(now);
  } else if (preset === 'PREV_MONTH') {
    const firstPrev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastPrev = new Date(now.getFullYear(), now.getMonth(), 0);
    STATE.fuelFrom = toLocalIsoDate(firstPrev);
    STATE.fuelTo = toLocalIsoDate(lastPrev);
  }
  render();
};

function parseFuelRowsFromMatrix(matrix) {
  if (!Array.isArray(matrix) || matrix.length < 2) return [];
  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(10, matrix.length); i++) {
    const joined = matrix[i].map(c => String(c || '').toLowerCase()).join('|');
    if (joined.includes('mennyiség') || joined.includes('időpont') || joined.includes('rendszám')) {
      headerRowIdx = i;
      break;
    }
  }

  const headers = matrix[headerRowIdx].map(h => String(h || '').trim());
  const findCol = (...needles) => headers.findIndex(h => {
    const lh = h.toLowerCase();
    return needles.some(n => lh.includes(n.toLowerCase()));
  });

  const iId = findCol('id');
  const iTime = findCol('időpont', 'dátum');
  const iPlate = findCol('rendszám');
  const iVeh = findCol('gépjármű', 'gép');
  const iLiter = findCol('mennyiség', 'liter');
  const iTank = findCol('tartály');
  const iDriver = findCol('sofőr');

  const nameMap = new Map();
  for (const m of STATE.gepek) {
    if (m.nev) nameMap.set(String(m.nev).trim().toLowerCase(), m);
    if (m.itrack_id) nameMap.set(String(m.itrack_id).trim().toLowerCase(), m);
  }

  const out = [];
  for (let r = headerRowIdx + 1; r < matrix.length; r++) {
    const row = matrix[r];
    if (!row || !row.length) continue;

    const rawLiter = iLiter >= 0 ? row[iLiter] : '';
    const liter = Number(String(rawLiter ?? '').replace(/\s+/g, '').replace(',', '.'));
    if (!Number.isFinite(liter) || liter <= 0) continue;

    const plate = iPlate >= 0 ? String(row[iPlate] || '').trim() : '';
    const veh = iVeh >= 0 ? String(row[iVeh] || '').trim() : '';
    const rawName = plate || veh || 'Ismeretlen';
    const matched = nameMap.get(plate.toLowerCase()) || nameMap.get(veh.toLowerCase()) || nameMap.get(rawName.toLowerCase());

    let dtStr = iTime >= 0 ? row[iTime] : '';
    if (dtStr instanceof Date && !isNaN(dtStr.getTime())) {
      dtStr = `${toLocalIsoDate(dtStr)} ${String(dtStr.getHours()).padStart(2, '0')}:${String(dtStr.getMinutes()).padStart(2, '0')}`;
    } else {
      dtStr = String(dtStr || '').trim();
    }

    const ymMatch = dtStr.match(/(\d{4})[.\-\/](\d{2})/);
    const honap = ymMatch ? `${ymMatch[1]}-${ymMatch[2]}` : toLocalIsoDate(new Date()).slice(0, 7);
    const srcId = iId >= 0 ? String(row[iId] || '').trim() : '';
    const tank = iTank >= 0 ? String(row[iTank] || '').trim() : '';
    const driver = iDriver >= 0 ? String(row[iDriver] || '').trim() : '';
    const note = ['Kúti tankolás', dtStr, tank, driver].filter(Boolean).join(' · ');

    out.push({
      source_id: srcId,
      honap,
      gep_id: matched ? matched.id : '',
      gep_nev: matched ? matched.nev : rawName,
      munkamennyiseg: '',
      liter,
      megjegyzes: note
    });
  }
  return out;
}

window.handleFuelFileUpload = async function(file) {
  if (!file) return;
  try {
    let matrix = [];
    const nameLower = file.name.toLowerCase();
    if (nameLower.endsWith('.xlsx') || nameLower.endsWith('.xls')) {
      if (!window.XLSX) {
        toast('Az XLSX olvasó könyvtár (SheetJS) nem töltődött be. Próbáld CSV-ként.');
        return;
      }
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array', cellDates: true });
      const sheetName = wb.SheetNames.includes('Tankolások') ? 'Tankolások' : wb.SheetNames[0];
      matrix = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, raw: false });
    } else {
      const text = await file.text();
      const lines = text.split(/\r?\n/).filter(Boolean);
      if (lines.length < 2) { toast('Üres vagy nem olvasható fájl.'); return; }
      const sep = lines[0].includes(';') ? ';' : (lines[0].includes('\t') ? '\t' : ',');
      matrix = lines.map(line => line.split(sep).map(c => c.replace(/^"|"$/g, '').trim()));
    }

    const parsedRows = parseFuelRowsFromMatrix(matrix);
    if (!parsedRows.length) {
      toast('Nem találtam érvényes tankolási sort a fájlban.');
      return;
    }

    toast(`${parsedRows.length} tankolási tétel feltöltése folyamatban…`);
    const res = await apiPost({ action: 'importFuelList', rows: parsedRows });
    if (res.ok) {
      toast(`Kész! Új: ${res.added} db, duplikátum/kihagyva: ${res.skipped} db`);
      await loadData(false, false);
    } else {
      toast('Hiba a feltöltésnél: ' + (res.error || 'ismeretlen hiba'));
    }
  } catch (err) {
    toast('Fájlfeldolgozási hiba: ' + err.message);
  }
};

function renderFuel(main) {
  const machineMap = new Map(STATE.gepek.map(m => [String(m.id), m]));
  const nameMap = new Map(STATE.gepek.map(m => [String(m.nev || '').trim().toLowerCase(), m]));
  const sortedMachines = STATE.gepek.slice().sort((a, b) => a.nev.localeCompare(b.nev, 'hu'));

  const enrichedRows = STATE.fogyasztasok.map(r => {
    const m = machineMap.get(String(r.gep_id)) || nameMap.get(String(r.gep_nev || '').trim().toLowerCase()) || null;
    const unit = m && String(m.mertekegyseg || '').toLowerCase() === 'km' ? 'km' : 'üó';
    const dateStr = extractFuelRowDate(r);
    const work = Number(r.munkamennyiseg) || 0;
    const liter = Number(r.liter) || 0;
    const specific = work > 0 && liter > 0 ? Number((liter / work).toFixed(2)) : null;
    return { ...r, _machine: m, _date: dateStr, _unit: unit, _work: work, _liter: liter, _specific: specific };
  });

  const filtered = enrichedRows.filter(r => {
    if (STATE.onlyWatched && r._machine && !isMachineWatched(r._machine)) return false;
    if (STATE.fuelMachineFilter !== 'ALL' && String(r.gep_id) !== STATE.fuelMachineFilter && String(r.gep_nev) !== STATE.fuelMachineFilter) {
      return false;
    }
    if (STATE.fuelFrom && r._date && r._date < STATE.fuelFrom) return false;
    if (STATE.fuelFrom && !r._date) return false;
    if (STATE.fuelTo && r._date && r._date > STATE.fuelTo) return false;
    if (STATE.fuelTo && !r._date) return false;
    return true;
  });

  const daysCount = countInclusiveDays(STATE.fuelFrom, STATE.fuelTo, filtered.map(r => r._date));
  const totL = filtered.reduce((s, r) => s + r._liter, 0);
  const totWorkHours = filtered.filter(r => r._unit === 'üó').reduce((s, r) => s + r._work, 0);
  const totWorkKm = filtered.filter(r => r._unit === 'km').reduce((s, r) => s + r._work, 0);

  const dailyAvgL = totL / daysCount;
  const dailyAvgHours = totWorkHours / daysCount;
  const dailyAvgKm = totWorkKm / daysCount;

  const byMachineMap = new Map();
  for (const r of filtered) {
    const key = String(r.gep_id || r.gep_nev || 'ismeretlen');
    if (!byMachineMap.has(key)) {
      byMachineMap.set(key, {
        gep_nev: r._machine ? r._machine.nev : (r.gep_nev || key),
        unit: r._unit,
        liter: 0,
        work: 0,
        entries: 0
      });
    }
    const agg = byMachineMap.get(key);
    agg.liter += r._liter;
    agg.work += r._work;
    agg.entries += 1;
  }
  const machineDailyList = [...byMachineMap.values()].sort((a, b) => b.liter - a.liter);

  const presets = [
    ['TODAY', 'Ma'],
    ['YESTERDAY', 'Tegnap'],
    ['LAST_7', 'Elmúlt 7 nap'],
    ['LAST_30', 'Elmúlt 30 nap'],
    ['THIS_MONTH', 'Aktuális hónap'],
    ['PREV_MONTH', 'Előző hónap'],
    ['ALL', 'Összes']
  ];

  main.innerHTML = `
    <div class="card">
      <div class="card-h">
        <h3>⛽ Üzemanyag- és teljesítménynapló — Napi átlagok (${daysCount} napos időszak)</h3>
        <div class="ctl-bar">
          ${presets.map(([code, lbl]) =>
            `<button class="btn sm ${STATE.fuelPreset === code ? 'primary' : ''}" onclick="applyFuelPreset('${code}')">${esc(lbl)}</button>`
          ).join('')}
          <label class="btn sm primary" style="cursor:pointer" title="WBT_TankolasLista (.xlsx vagy .csv) feltöltése">
            📥 Tankoláslista feltöltése
            <input type="file" accept=".xlsx,.xls,.csv,.txt" style="display:none" onchange="handleFuelFileUpload(this.files[0]);this.value=''">
          </label>
        </div>
      </div>

      <div class="ctl-bar" style="margin-bottom:12px">
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted)">
          Időszak (-tól):
          <input type="date" id="fuel-from" class="inp" value="${esc(STATE.fuelFrom)}">
        </label>
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted)">
          (-ig):
          <input type="date" id="fuel-to" class="inp" value="${esc(STATE.fuelTo)}">
        </label>
        <select id="fuel-machine" class="sel">
          <option value="ALL">Minden gép</option>
          ${sortedMachines.map(g => `<option value="${esc(g.id)}" ${STATE.fuelMachineFilter === g.id ? 'selected' : ''}>${esc(g.nev)}</option>`).join('')}
        </select>
      </div>

      <div class="kpis" style="margin-bottom:14px">
        <div class="kpi">
          <div class="lbl">Napi átlag üzemanyag</div>
          <div class="val">${dailyAvgL.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} l/nap</div>
          <div class="sub">Összesen: ${totL.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} l (${daysCount} nap)</div>
        </div>
        <div class="kpi">
          <div class="lbl">Napi átlag üzemóra</div>
          <div class="val">${dailyAvgHours.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} üó/nap</div>
          <div class="sub">Összesen: ${totWorkHours.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} üó</div>
        </div>
        <div class="kpi">
          <div class="lbl">Napi átlag futásteljesítmény</div>
          <div class="val">${dailyAvgKm.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km/nap</div>
          <div class="sub">Összesen: ${Math.round(totWorkKm).toLocaleString('hu-HU')} km</div>
        </div>
      </div>

      <div class="tw" style="margin-bottom:14px">
        <table>
          <thead>
            <tr>
              <th>Gép (Gépenkénti napi átlagok)</th>
              <th class="n">Bejegyzések</th>
              <th class="n">Napi átlag üzemanyag</th>
              <th class="n">Napi átlag teljesítmény</th>
              <th class="n">Fajlagos átlag</th>
              <th class="n">Időszak összesen</th>
            </tr>
          </thead>
          <tbody>
            ${machineDailyList.length ? machineDailyList.map(a => {
              const dFuel = a.liter / daysCount;
              const dWork = a.work / daysCount;
              const spec = a.work > 0 ? (a.liter / a.work) : null;
              return `
                <tr>
                  <td><b>${esc(a.gep_nev)}</b></td>
                  <td class="n muted">${a.entries} db</td>
                  <td class="n"><b>${dFuel.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} l/nap</b></td>
                  <td class="n">${a.work > 0 ? `${dWork.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${esc(a.unit)}/nap` : '<span class="muted">-</span>'}</td>
                  <td class="n">${spec != null ? `<b>${spec.toLocaleString('hu-HU', { minimumFractionDigits: a.unit === 'km' ? 2 : 1, maximumFractionDigits: 2 })} l/${esc(a.unit)}</b>` : '<span class="muted">-</span>'}</td>
                  <td class="n muted">${a.liter.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} l${a.work > 0 ? ` · ${fmtNum(a.work, a.unit)} ${esc(a.unit)}` : ''}</td>
                </tr>
              `;
            }).join('') : `<tr><td colspan="6" class="muted" style="text-align:center;padding:16px">Nincs adat a kiválasztott időszakban.</td></tr>`}
          </tbody>
        </table>
      </div>

      <div class="tw">
        <table>
          <thead>
            <tr>
              <th>Dátum / Hónap</th>
              <th>Gép</th>
              <th class="n">Munkamennyiség</th>
              <th class="n">Üzemanyag (liter)</th>
              <th class="n">Fajlagos mutató</th>
              <th>Megjegyzés</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.length ? filtered.slice().reverse().map(r => `
              <tr>
                <td>${esc(r._date || r.honap)}</td>
                <td><b>${esc(r.gep_nev)}</b></td>
                <td class="n">${r._work > 0 ? (fmtNum(r._work, r._unit) + ' ' + esc(r._unit)) : '-'}</td>
                <td class="n">${r._liter.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} l</td>
                <td class="n">${r._specific != null ? `<b>${r._specific.toLocaleString('hu-HU', { minimumFractionDigits: r._unit === 'km' ? 2 : 1, maximumFractionDigits: 2 })} l/${esc(r._unit)}</b>` : '<span class="muted">-</span>'}</td>
                <td class="muted">${esc(r.megjegyzes || '-')}</td>
              </tr>
            `).join('') : `<tr><td colspan="6" class="muted" style="text-align:center;padding:16px">Nincs részletes bejegyzés a megadott időszakban.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  $('#fuel-from')?.addEventListener('change', e => {
    STATE.fuelFrom = e.target.value;
    STATE.fuelPreset = 'CUSTOM';
    render();
  });
  $('#fuel-to')?.addEventListener('change', e => {
    STATE.fuelTo = e.target.value;
    STATE.fuelPreset = 'CUSTOM';
    render();
  });
  $('#fuel-machine')?.addEventListener('change', e => {
    STATE.fuelMachineFilter = e.target.value;
    render();
  });
}

function renderWarehouse(main) {
  const rows = STATE.raktar;
  const sumFt = rows.reduce((s, r) => s + (Number(r.netto_ft) || 0), 0);
  main.innerHTML = `
    <div class="kpis">
      <div class="kpi good">
        <div class="lbl">Összes raktári felhasználás</div>
        <div class="val">${fmtFt(sumFt)}</div>
        <div class="sub">${rows.length} kiadási tétel</div>
      </div>
    </div>
    <div class="card">
      <div class="card-h"><h3>📦 Raktári alkatrész- és anyagfogyások</h3></div>
      <div class="tw">
        <table>
          <thead>
            <tr>
              <th>Dátum</th>
              <th>Gép</th>
              <th>Cikkszám</th>
              <th>Megnevezés</th>
              <th class="n">Mennyiség</th>
              <th class="n">Nettó érték</th>
            </tr>
          </thead>
          <tbody>
            ${rows.length ? rows.slice().reverse().map(r => `
              <tr>
                <td>${esc(r.datum)}</td>
                <td><b>${esc(r.gep_nev)}</b></td>
                <td class="muted">${esc(r.cikkszam || '-')}</td>
                <td>${esc(r.megnevezes)}</td>
                <td class="n">${Number(r.mennyiseg || 0).toLocaleString('hu-HU')} ${esc(r.me || '')}</td>
                <td class="n"><b>${fmtFt(r.netto_ft)}</b></td>
              </tr>
            `).join('') : `<tr><td colspan="6" class="muted" style="text-align:center;padding:20px">Még nincs adat a Raktar_fogyasok munkalapon.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function render() {
  renderTabs();
  const main = $('#main');
  if (!main) return;
  if (STATE.tab === 'attekintes') renderOverview(main);
  else if (STATE.tab === 'gepek') renderFleet(main);
  else if (STATE.tab === 'korrekciok') renderCorrections(main);
  else if (STATE.tab === 'fogyasztas') renderFuel(main);
  else if (STATE.tab === 'raktar') renderWarehouse(main);
}

async function saveMachineEditor() {
  const selId = $('#ed-select').value;
  const nev = $('#ed-nev').value.trim();
  if (!nev) { toast('Add meg a gép nevét!'); return; }
  const existing = selId ? STATE.gepek.find(g => g.id === selId) : null;
  const cur = Number($('#ed-cur').value) || 0;
  const cyc = Number($('#ed-cyc').value) || 500;
  const oilDate = $('#ed-oil-date').value;
  const oilAllas = $('#ed-oil-allas').value !== '' ? Number($('#ed-oil-allas').value) : null;
  const kovetkezo = (oilAllas !== null && oilAllas > 0) ? (oilAllas + cyc) : (existing ? existing.kovetkezo_szerviz : 0);

  const machine = {
    id: existing ? existing.id : 'g_' + Date.now(),
    nev,
    mertekegyseg: $('#ed-unit').value,
    aktualis_allas: cur,
    olajcsere_datum: oilDate,
    olajcsere_allas: oilAllas !== null ? oilAllas : '',
    ciklus: cyc,
    kovetkezo_szerviz: kovetkezo,
    sarga_kuszob: Number($('#ed-yel').value) || 50,
    piros_kuszob: Number($('#ed-red').value) || 10,
    megjegyzes: existing ? existing.megjegyzes : '',
    kiemelt: existing ? existing.kiemelt : false
  };
  if (existing) Object.assign(existing, normalizeMachine(machine));
  else STATE.gepek.push(normalizeMachine(machine));
  render();
  const res = await apiPost({ action: 'updateMachine', machine });
  toast(res.ok ? 'Gép adatai mentve!' : 'Hiba: ' + res.error);
}

window.saveComment = async function(id) {
  const m = STATE.gepek.find(x => x.id === id);
  const inp = $(`#cmt-${id}`);
  if (!m || !inp) return;
  m.megjegyzes = inp.value;
  const res = await apiPost({ action: 'updateMachine', machine: { id: m.id, megjegyzes: m.megjegyzes } });
  toast(res.ok ? 'Megjegyzés mentve!' : 'Mentési hiba');
};

window.togglePin = async function(id, checked) {
  const m = STATE.gepek.find(x => x.id === id);
  if (!m) return;
  m.kiemelt = checked;
  if (checked) STATE.watchedIds.add(String(id));
  else STATE.watchedIds.delete(String(id));
  saveWatchedSet(STATE.watchedIds);
  render();
  await apiPost({ action: 'updateMachine', machine: { id: m.id, kiemelt: checked } });
  toast(checked ? 'Gép hozzáadva a figyelt listához!' : 'Gép levéve a figyelt listáról');
};

function initEvents() {
  $('#site-filter')?.addEventListener('change', e => {
    STATE.site = e.target.value;
    render();
  });

  $('#btn-refresh')?.addEventListener('click', () => loadData(true, true));

  const dlg = $('#dlg-settings');
  $('#btn-settings')?.addEventListener('click', () => {
    $('#inp-api-url').value = STATE.apiUrl;
    dlg?.showModal();
  });

  $('#btn-save-url')?.addEventListener('click', () => {
    const val = $('#inp-api-url').value.trim();
    if (val) {
      STATE.apiUrl = val;
      localStorage.setItem(LS_URL_KEY, val);
    }
    dlg?.close();
    loadData(true, true);
  });
}

initEvents();
loadData(false, false);
