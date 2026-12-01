'use strict';

const DEFAULT_API_URL = 'https://script.google.com/macros/s/AKfycbw8xs-ORxj1NuhASJYfMnzYG2a6X4y0-z6zUJzP2qCrkEYOBYZjHcBYpADRpqsOOlw8HA/exec';
const LS_URL_KEY = 'mpk_flotta_api_url';
const LS_CACHE_KEY = 'mpk_flotta_cache_v1';
const GPS_OFFLINE_DAYS = 3;

const TABS = [
  ['attekintes', 'Áttekintés & Riasztások'],
  ['gepek', 'Géppark & Szerviz'],
  ['korrekciok', 'Korrekciók'],
  ['fogyasztas', 'Üzemanyag & Fogyasztás'],
  ['raktar', 'Raktári fogyások']
];

const STATE = {
  tab: 'gepek',
  site: 'ALL',
  q: '',
  statusFilter: 'ALL',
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
  el._t = setTimeout(() => { el.style.display = 'none'; }, 3000);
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

function extractFuelRowDate(r) {
  const raw = String(r.datum || r.ido || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const msg = String(r.megjegyzes || '');
  const isoMatch = msg.match(/(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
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

  // Összesített fajlagos mutató (l/üó vagy l/km) az összes használható (munkamennyiség > 0 és liter > 0) sorból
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
  const w = 62;
  const h = 18;
  const padX = 5;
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
    `<circle cx="${c.x}" cy="${c.y}" r="2.5" fill="${lineColor}"><title>${esc(c.p.label)}</title></circle>`
  ).join('');

  const arrow = series.direction === 'Emelkedő' ? '↗' : series.direction === 'Csökkenő' ? '↘' : '→';
  const pctText = series.deltaPct != null ? ` ${series.deltaPct > 0 ? '+' : ''}${series.deltaPct}%` : '';
  const titleSummary = `Utolsó ${pts.length} tankolás (${series.direction}${pctText}): ` + pts.map(p => p.label).join(' → ');

  return `
    <div style="display:inline-flex;align-items:center;gap:5px" title="${esc(titleSummary)}">
      <svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="overflow:visible;display:block;flex-shrink:0">
        ${coords.length > 1 ? `<polyline fill="none" stroke="${lineColor}" stroke-width="1.5" points="${polylinePts}" />` : ''}
        ${dotsHtml}
      </svg>
      <span style="font-size:11px;font-weight:700;color:${lineColor};white-space:nowrap">${arrow} ${esc(series.direction)}${esc(pctText)}</span>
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
    let level = 'good';
    let sortKey = 4;

    if (m.kiemelt) {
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
    if (col === 'allapot') {
      return (a.sortKey - b.sortKey) * dir || a.nev.localeCompare(b.nev, 'hu');
    }
    if (col === 'nev') {
      return a.nev.localeCompare(b.nev, 'hu') * dir;
    }
    if (col === 'aktualis_allas') {
      return ((a.aktualis_allas || 0) - (b.aktualis_allas || 0)) * dir;
    }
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
    if (col === 'megjegyzes') {
      return (a.megjegyzes || '').localeCompare(b.megjegyzes || '', 'hu') * dir;
    }
    if (col === 'kiemelt') {
      return ((b.kiemelt ? 1 : 0) - (a.kiemelt ? 1 : 0)) * dir || a.nev.localeCompare(b.nev, 'hu');
    }
    return 0;
  });
}

function filteredMachines() {
  const all = enrichMachines(STATE.gepek);
  const filtered = all.filter(m => {
    if (STATE.site !== 'ALL' && m.telephely !== STATE.site) return false;
    if (STATE.statusFilter === 'URGENT' && (!m.validLimit || m.remaining > m.sarga_kuszob)) return false;
    if (STATE.statusFilter === 'CHECK' && m.validLimit) return false;
    if (STATE.statusFilter === 'GPS' && m.offlineDays < GPS_OFFLINE_DAYS) return false;
    if (STATE.statusFilter === 'PINNED' && !m.kiemelt) return false;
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
  const arrow = active ? (STATE.sortDir === 'asc' ? ' ▲' : ' ▼') : ' ⇅';
  return `<th class="${extraClass}" onclick="toggleSort('${col}')" style="cursor:pointer;user-select:none" title="Rendezés: ${esc(label)}">${esc(label)}<span style="opacity:${active ? '1' : '0.45'};font-size:10px">${arrow}</span></th>`;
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
  const siteAll = enrichMachines(STATE.gepek).filter(m => STATE.site === 'ALL' || m.telephely === STATE.site);
  const redList = siteAll.filter(m => m.validLimit && m.remaining <= m.piros_kuszob);
  const yellowList = siteAll.filter(m => m.validLimit && m.remaining > m.piros_kuszob && m.remaining <= m.sarga_kuszob);
  const checkList = siteAll.filter(m => !m.validLimit);
  const gpsList = siteAll.filter(m => m.offlineDays >= GPS_OFFLINE_DAYS);
  const urgentList = [...redList, ...yellowList].sort((a, b) => a.remaining - b.remaining);
  const whSum = STATE.raktar.reduce((s, r) => s + (Number(r.netto_ft) || 0), 0);

  main.innerHTML = `
    <div class="kpis">
      <div class="kpi">
        <div class="lbl">Géppark</div>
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
    ` : `<div class="card"><span class="pill good">RENDBEN</span> Nincs esedékes olajcsere riasztás a rögzített szervizhatárok alapján.</div>`}
  `;
}

function renderFleet(main) {
  const rows = filteredMachines();
  main.innerHTML = `
    <div class="card" style="padding:12px">
      <div class="card-h">
        <h3>📊 Géppark &amp; Szerviz (${rows.length} gép)</h3>
        <div class="ctl-bar">
          <input type="search" id="fleet-q" class="inp" placeholder="Keresés névre, forrásra…" value="${esc(STATE.q)}">
          <select id="fleet-st" class="sel">
            <option value="ALL" ${STATE.statusFilter === 'ALL' ? 'selected' : ''}>Minden állapot</option>
            <option value="URGENT" ${STATE.statusFilter === 'URGENT' ? 'selected' : ''}>Piros / Sárga riasztás</option>
            <option value="CHECK" ${STATE.statusFilter === 'CHECK' ? 'selected' : ''}>Szervizhatár ellenőrzendő</option>
            <option value="GPS" ${STATE.statusFilter === 'GPS' ? 'selected' : ''}>GPS stagnálás (3+ nap)</option>
            <option value="PINNED" ${STATE.statusFilter === 'PINNED' ? 'selected' : ''}>Kiemelt gépek</option>
          </select>
          ${STATE.sortCol !== 'default' ? `<button class="btn sm" onclick="STATE.sortCol='default';STATE.sortDir='asc';render()">Alap sorrend</button>` : ''}
          <button class="btn primary" id="btn-new-machine">+ Új gép / Szerkesztés</button>
        </div>
      </div>

      <div id="machine-editor" style="display:none;background:var(--sunk);padding:12px;border-radius:10px;margin-bottom:12px;border:1px solid var(--line)">
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr))">
          <label>Meglévő gép választása
            <select id="ed-select" class="sel">
              <option value="">-- Új gép felvétele --</option>
              ${STATE.gepek.map(g => `<option value="${esc(g.id)}">${esc(g.nev)}</option>`).join('')}
            </select>
          </label>
          <label>Gép neve / Rendszám <input type="text" id="ed-nev" class="inp" placeholder="pl. L180 VOLVO"></label>
          <label>Mértékegység
            <select id="ed-unit" class="sel">
              <option value="üó">üó</option>
              <option value="km">km</option>
            </select>
          </label>
          <label>Aktuális állás <input type="number" step="0.1" id="ed-cur" class="inp"></label>
          <label>Utolsó olajcsere dátuma <input type="date" id="ed-oil-date" class="inp"></label>
          <label>Olajcsere-kori állás <input type="number" step="0.1" id="ed-oil-allas" class="inp"></label>
          <label>Olajcsere ciklus <input type="number" id="ed-cyc" class="inp" value="500"></label>
          <label>Sárga küszöb (&lt;=) <input type="number" id="ed-yel" class="inp" value="50"></label>
          <label>Piros küszöb (&lt;=) <input type="number" id="ed-red" class="inp" value="10"></label>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button class="btn" id="btn-ed-cancel">Mégse</button>
          <button class="btn primary" id="btn-ed-save">Mentés</button>
        </div>
      </div>

      <div class="tw">
        <table class="compact-tbl">
          <thead>
            <tr>
              ${thSortable('allapot', 'Állapot')}
              ${thSortable('nev', 'Gép / Rendszám')}
              ${thSortable('aktualis_allas', 'Aktuális állás', 'n')}
              ${thSortable('olajcsere', 'Utolsó olajcsere')}
              ${thSortable('kovetkezo_szerviz', 'Köv. szerviz', 'n')}
              ${thSortable('hatralevo', 'Hátralévő', 'n')}
              ${thSortable('tankszint', 'Tankszint', 'n')}
              ${thSortable('fajlagos', 'Fajlagos', 'n')}
              ${thSortable('trend', '5 tankolás görbe & trend')}
              ${thSortable('megjegyzes', 'Megjegyzés')}
              ${thSortable('olajcsere', 'Olajcsere')}
              ${thSortable('kiemelt', 'Kiemel')}
            </tr>
          </thead>
          <tbody>
            ${rows.length ? rows.map(m => {
              let badge = '<span class="pill good">OK</span>';
              if (m.level === 'pinned') badge = '<span class="pill warn">KIEMELT</span>';
              else if (!m.validLimit) badge = '<span class="pill warn" title="Szervizhatár ellenőrzendő">Ellenőrzendő</span>';
              else if (m.level === 'crit') badge = '<span class="pill crit">PIROS</span>';
              else if (m.level === 'warn') badge = '<span class="pill warn">SÁRGA</span>';
              else if (m.level === 'gps') badge = `<span class="pill warn">GPS ${m.offlineDays}n</span>`;

              const oilCell = m.olajcsere_datum
                ? `<div style="white-space:nowrap"><b>${esc(m.olajcsere_datum)}</b></div><div class="muted" style="font-size:11px;white-space:nowrap">${fmtNum(m.olajcsere_allas, m.mertekegyseg)} ${esc(m.mertekegyseg)}</div>`
                : '<span class="muted">-</span>';

              const remHtml = !m.validLimit
                ? '<span class="muted">Ellenőrzendő</span>'
                : `<span style="font-weight:700;color:${m.level === 'crit' ? 'var(--crit)' : m.level === 'warn' ? 'var(--warn)' : 'var(--ink)'}">${fmtNum(m.remaining, m.mertekegyseg)} ${esc(m.mertekegyseg)}</span>`;

              const unitShort = String(m.mertekegyseg || '').toLowerCase() === 'km' ? 'km' : 'üó';
              const fajlagosHtml = m.fajlagos != null
                ? `<b>${m.fajlagos.toLocaleString('hu-HU', { minimumFractionDigits: unitShort === 'km' ? 2 : 1, maximumFractionDigits: 2 })}</b> <span class="muted">l/${unitShort}</span>`
                : '<span class="muted">-</span>';

              const curveHtml = renderRefuelCurveSvg(m.refuelSeries);

              return `
                <tr>
                  <td>${badge}</td>
                  <td style="max-width:210px">
                    <div style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(m.nev)}">${esc(m.nev)}</div>
                    ${m.ora_forras ? `<div class="muted" style="font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(m.ora_forras)}">${esc(m.ora_forras)}</div>` : ''}
                  </td>
                  <td class="n"><b>${fmtNum(m.aktualis_allas, m.mertekegyseg)} ${esc(m.mertekegyseg)}</b></td>
                  <td>${oilCell}</td>
                  <td class="n muted">${m.validLimit ? (fmtNum(m.kovetkezo_szerviz, m.mertekegyseg) + ' ' + esc(m.mertekegyseg)) : '-'}</td>
                  <td class="n">${remHtml}</td>
                  <td class="n">${m.uzemanyag_szint != null ? fmtFuel(m.uzemanyag_szint) : '<span class="muted">-</span>'}</td>
                  <td class="n">${fajlagosHtml}</td>
                  <td>${curveHtml}</td>
                  <td>
                    <div style="display:flex;gap:4px">
                      <input type="text" class="inp" id="cmt-${esc(m.id)}" value="${esc(m.megjegyzes)}" style="padding:3px 6px;width:105px;font-size:12px" onkeydown="if(event.key==='Enter') saveComment('${esc(m.id)}')">
                      <button class="btn sm" style="padding:3px 6px" onclick="saveComment('${esc(m.id)}')" title="Mentés">💾</button>
                    </div>
                  </td>
                  <td><button class="btn sm primary" style="padding:3px 7px;font-size:11.5px" onclick="openOilModal('${esc(m.id)}')">🛢️</button></td>
                  <td style="text-align:center"><input type="checkbox" ${m.kiemelt ? 'checked' : ''} onchange="togglePin('${esc(m.id)}', this.checked)"></td>
                </tr>
              `;
            }).join('') : `<tr><td colspan="12" class="muted" style="text-align:center;padding:20px">Nincs találat.</td></tr>`}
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
        <label>Korrekció (+ / - üó vagy km) <input type="number" step="0.1" id="korr-val" class="inp" placeholder="pl. 1200 vagy -50"></label>
        <label>Megjegyzés / Csere oka <input type="text" id="korr-note" class="inp" placeholder="pl. számlálócsere"></label>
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
    return { ...r, _date: dateStr, _unit: unit, _work: work, _liter: liter, _specific: specific };
  });

  const filtered = enrichedRows.filter(r => {
    if (STATE.fuelMachineFilter !== 'ALL' && String(r.gep_id) !== STATE.fuelMachineFilter && String(r.gep_nev) !== STATE.fuelMachineFilter) {
      return false;
    }
    if (STATE.fuelFrom && r._date && r._date < STATE.fuelFrom) return false;
    if (STATE.fuelFrom && !r._date) return false;
    if (STATE.fuelTo && r._date && r._date > STATE.fuelTo) return false;
    if (STATE.fuelTo && !r._date) return false;
    return true;
  });

  const totL = filtered.reduce((s, r) => s + r._liter, 0);
  const totWorkHours = filtered.filter(r => r._unit === 'üó').reduce((s, r) => s + r._work, 0);
  const totWorkKm = filtered.filter(r => r._unit === 'km').reduce((s, r) => s + r._work, 0);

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
        <h3>⛽ Üzemanyag- és teljesítménynapló</h3>
        <div class="ctl-bar">
          ${presets.map(([code, lbl]) =>
            `<button class="btn sm ${STATE.fuelPreset === code ? 'primary' : ''}" onclick="applyFuelPreset('${code}')">${esc(lbl)}</button>`
          ).join('')}
        </div>
      </div>

      <div class="ctl-bar" style="margin-bottom:12px">
        <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;color:var(--muted)">
          Időszak (-tól):
          <input type="date" id="fuel-from" class="inp" value="${esc(STATE.fuelFrom)}">
        </label>
        <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;color:var(--muted)">
          (-ig):
          <input type="date" id="fuel-to" class="inp" value="${esc(STATE.fuelTo)}">
        </label>
        <select id="fuel-machine" class="sel">
          <option value="ALL">Minden gép</option>
          ${sortedMachines.map(g => `<option value="${esc(g.id)}" ${STATE.fuelMachineFilter === g.id ? 'selected' : ''}>${esc(g.nev)}</option>`).join('')}
        </select>
      </div>

      <div class="kpis" style="margin-bottom:12px">
        <div class="kpi">
          <div class="lbl">Szűrt üzemanyag összesen</div>
          <div class="val">${totL.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} l</div>
          <div class="sub">${filtered.length} bejegyzés a kiválasztott időszakban</div>
        </div>
        <div class="kpi">
          <div class="lbl">Munkagépek teljesítménye</div>
          <div class="val">${totWorkHours.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} üó</div>
          <div class="sub">Üzemórás gépek összmunkája</div>
        </div>
        <div class="kpi">
          <div class="lbl">Járművek futásteljesítménye</div>
          <div class="val">${Math.round(totWorkKm).toLocaleString('hu-HU')} km</div>
          <div class="sub">Km-alapú járművek összútja</div>
        </div>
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
            `).join('') : `<tr><td colspan="6" class="muted" style="text-align:center;padding:20px">Nincs fogyasztási adat a megadott időszakban.</td></tr>`}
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
  render();
  await apiPost({ action: 'updateMachine', machine: { id: m.id, kiemelt: checked } });
  toast(checked ? 'Gép kiemelve!' : 'Kiemelés levéve');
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
