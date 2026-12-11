'use strict';

const DEFAULT_API_URL = 'https://script.google.com/macros/s/AKfycbwy-RZ59_Y_63TwrV__atrzRWGOmRhgchwouJqANdcwQRs7eT8J93J_n2gw6VNlD-6i/exec';
const LS_URL_KEY = 'mpk_flotta_api_url';
const LS_CACHE_KEY = 'mpk_flotta_cache_v3';
const LS_WATCHED_KEY = 'mpk_flotta_watched_ids_v1';
const LS_ONLY_WATCHED_KEY = 'mpk_flotta_only_watched_v1';
const GPS_OFFLINE_DAYS = 3;

const TABS = [
  ['attekintes', 'Áttekintés & Riasztások'],
  ['gepek', 'Géppark & Szerviz'],
  ['geplista', 'Géplista'],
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
  listFilter: 'ALL',
  listQ: '',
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
  olajcsereNaplo: [],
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
  el._t = setTimeout(() => { el.style.display = 'none'; }, 3600);
}

function numOrNull(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).trim().replace(/\s+/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function fmtNum(val, unit) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return '';
  const isKm = String(unit || '').toLowerCase() === 'km';
  return Number(val).toLocaleString('hu-HU', {
    minimumFractionDigits: isKm ? 0 : 1,
    maximumFractionDigits: isKm ? 0 : 1
  });
}

function fmtSignedNum(val, unit) {
  const n = Number(val) || 0;
  return (n > 0 ? '+' : '') + fmtNum(n, unit) + ' ' + (unit || 'üó');
}

function fmtFt(val) {
  return Math.round(Number(val || 0)).toLocaleString('hu-HU') + ' Ft';
}

function toLocalIsoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fmtDateShort(v) {
  if (!v) return '';
  const s = String(v).trim();
  const m = s.match(/^(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/);
  if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  const d = new Date(s);
  return isNaN(d.getTime()) ? s : toLocalIsoDate(d);
}

function parseUtolsoOlajcsere(str) {
  const s = String(str || '').trim();
  if (!s) return { datum: '', allas: null };
  const dm = s.match(/(\d{4}[.\-\/]\d{1,2}[.\-\/]\d{1,2})/);
  const vm = s.match(/\(([\d\s.,]+)/);
  return {
    datum: dm ? fmtDateShort(dm[1]) : '',
    allas: vm ? numOrNull(vm[1]) : null
  };
}

function parseOracsereJson(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch (_) {
    return null;
  }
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

function normalizeMachine(r) {
  const nev = String(r.nev || '').trim();
  const itrackId = String(r.itrack_id ?? '').trim();
  const id = String(r.id || '').trim() || (itrackId ? 'it_' + itrackId : 'g_' + nev.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
  const unit = String(r.mertekegyseg || 'üó');
  const isKm = unit.toLowerCase() === 'km';
  const cycle = numOrNull(r.ciklus) || (isKm ? 15000 : 500);

  const indexeltAllas = numOrNull(r.indexelt_allas) ?? numOrNull(r.indexalt_km) ?? numOrNull(r.aktualis_allas);
  const valosAllas = numOrNull(r.valos_allas) ?? numOrNull(r.valos_km);
  const indexeltStagnal = r.indexelt_stagnal === true || String(r.indexelt_stagnal).toUpperCase() === 'TRUE';

  let aktivForras = 'indexalt';
  let tartalekOk = '';
  if (indexeltAllas === null) {
    if (valosAllas !== null) { aktivForras = 'valos'; tartalekOk = 'Indexált érték hiányzik'; }
  } else if (indexeltAllas <= 0) {
    if (valosAllas !== null && valosAllas > 0) { aktivForras = 'valos'; tartalekOk = 'Indexált érték nullázódott'; }
  } else if (indexeltStagnal) {
    if (valosAllas !== null) { aktivForras = 'valos'; tartalekOk = 'Indexált érték stagnál'; }
  }

  const activeReading = aktivForras === 'valos' ? valosAllas : indexeltAllas;

  const parsedOil = parseUtolsoOlajcsere(r.utolso_olajcsere);
  const oilIndexVal = numOrNull(r.olajcsere_index_allas) ?? numOrNull(r.olajcsere_index_km) ?? parsedOil.allas;
  const oilActualVal = numOrNull(r.olajcsere_valos_allas) ?? numOrNull(r.olajcsere_valos_km);
  const rawNext = numOrNull(r.kovetkezo_szerviz);

  let nextService = null;
  if (aktivForras === 'valos' && oilActualVal !== null) {
    nextService = Number((oilActualVal + cycle).toFixed(1));
  } else if (aktivForras === 'indexalt' && oilIndexVal !== null && numOrNull(r.olajcsere_index_allas) !== null) {
    nextService = Number((oilIndexVal + cycle).toFixed(1));
  } else if (rawNext !== null && rawNext > 0) {
    nextService = rawNext;
  } else if (oilIndexVal !== null) {
    nextService = Number((oilIndexVal + cycle).toFixed(1));
  }

  const driveVal = numOrNull(r.drive_ora_km);
  const fmsVal = numOrNull(r.itrack_fms);
  const oracsere = parseOracsereJson(r.oracsere_json);

  return {
    id,
    nev,
    kategoria: String(r.kategoria || ''),
    telephely: String(r.telephely || ''),
    mertekegyseg: unit,
    itrack_id: itrackId,
    allapot: String(r.allapot || 'aktiv').toLowerCase() === 'hatterben' ? 'hatterben' : 'aktiv',
    hatter_ok: String(r.hatter_ok || ''),
    hatter_datum: fmtDateShort(r.hatter_datum),

    indexelt_allas: indexeltAllas,
    valos_allas: valosAllas,
    indexelt_stagnal: indexeltStagnal,
    aktiv_forras: aktivForras,
    tartalek_ok: tartalekOk,
    aktualis_allas: activeReading !== null ? activeReading : 0,
    has_active_reading: activeReading !== null,

    korrekcio: numOrNull(r.korrekcio) || 0,
    napi_atlag: numOrNull(r.napi_atlag),
    oracsere,

    drive_ora_km: (driveVal !== null && driveVal > 0) ? driveVal : null,
    drive_ora_forras: String(r.drive_ora_forras || ''),
    drive_ora_datum: String(r.drive_ora_datum || ''),
    itrack_fms: (fmsVal !== null && fmsVal > 0) ? fmsVal : null,
    itrack_fms_datum: String(r.itrack_fms_datum || ''),

    utolso_olajcsere: String(r.utolso_olajcsere || ''),
    olajcsere_datum: fmtDateShort(r.olajcsere_datum) || parsedOil.datum,
    olajcsere_tipus: String(r.olajcsere_tipus || 'Motorolaj + szűrők'),
    olajcsere_index_allas: oilIndexVal,
    olajcsere_valos_allas: oilActualVal,
    kovetkezo_szerviz: nextService,
    ciklus: cycle,
    piros_kuszob: numOrNull(r.piros_kuszob) ?? (isKm ? 1000 : 50),
    sarga_kuszob: numOrNull(r.sarga_kuszob) ?? (isKm ? 5000 : 100),

    utolso_gps: r.utolso_gps ? String(r.utolso_gps) : '',
    megjegyzes: String(r.megjegyzes || ''),
    kiemelt: r.kiemelt === true || String(r.kiemelt).toUpperCase() === 'TRUE',
    ora_forras: String(r.ora_forras || '')
  };
}

function isMachineWatched(m) {
  return m.kiemelt || STATE.watchedIds.has(String(m.id));
}

function enrichMachines(list, includeArchived = false) {
  return list
    .filter(m => includeArchived || m.allapot !== 'hatterben')
    .map(m => {
      const validLimit = m.kovetkezo_szerviz !== null && m.kovetkezo_szerviz > 0 && m.has_active_reading;
      const remaining = validLimit ? Number((m.kovetkezo_szerviz - m.aktualis_allas).toFixed(1)) : null;
      const overrun = (validLimit && remaining < 0) ? Number(Math.abs(remaining).toFixed(1)) : null;
      const offlineDays = gpsOfflineDays(m.utolso_gps);
      const watched = isMachineWatched(m);

      let serviceLevel = 'good';
      if (!validLimit) serviceLevel = 'check';
      else if (remaining <= m.piros_kuszob) serviceLevel = 'crit';
      else if (remaining <= m.sarga_kuszob) serviceLevel = 'warn';

      let sortKey = 4;
      if (serviceLevel === 'crit') sortKey = 0;
      else if (serviceLevel === 'warn') sortKey = 1;
      else if (watched) sortKey = 2;
      else if (serviceLevel === 'check') sortKey = 3;
      else if (offlineDays >= GPS_OFFLINE_DAYS) sortKey = 5;

      return { ...m, watched, validLimit, remaining, overrun, offlineDays, serviceLevel, sortKey };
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
    if (col === 'drive_ora_km') return ((a.drive_ora_km ?? -1) - (b.drive_ora_km ?? -1)) * dir;
    if (col === 'itrack_fms') return ((a.itrack_fms ?? -1) - (b.itrack_fms ?? -1)) * dir;
    if (col === 'kovetkezo_szerviz') return ((a.kovetkezo_szerviz ?? 1e12) - (b.kovetkezo_szerviz ?? 1e12)) * dir;
    if (col === 'hatralevo') return ((a.remaining ?? 1e12) - (b.remaining ?? 1e12)) * dir;
    if (col === 'olajcsere') return (a.olajcsere_datum || '').localeCompare(b.olajcsere_datum || '') * dir;
    if (col === 'napi_atlag') return ((a.napi_atlag ?? -1) - (b.napi_atlag ?? -1)) * dir;
    if (col === 'megjegyzes') return (a.megjegyzes || '').localeCompare(b.megjegyzes || '', 'hu') * dir;
    if (col === 'kiemelt') return ((b.watched ? 1 : 0) - (a.watched ? 1 : 0)) * dir || a.nev.localeCompare(b.nev, 'hu');
    return 0;
  });
}

function filteredMachines() {
  const all = enrichMachines(STATE.gepek, false);
  const filtered = all.filter(m => {
    if (STATE.onlyWatched && !m.watched) return false;
    if (STATE.site !== 'ALL' && m.telephely !== STATE.site) return false;
    if (STATE.statusFilter === 'CRIT' && m.serviceLevel !== 'crit') return false;
    if (STATE.statusFilter === 'URGENT' && !(m.serviceLevel === 'crit' || m.serviceLevel === 'warn')) return false;
    if (STATE.statusFilter === 'CHECK' && m.validLimit) return false;
    if (STATE.statusFilter === 'GPS' && m.offlineDays < GPS_OFFLINE_DAYS) return false;
    if (STATE.statusFilter === 'PINNED' && !m.watched) return false;
    if (STATE.q) {
      const q = STATE.q.toLowerCase();
      if (!(m.nev.toLowerCase().includes(q) || m.kategoria.toLowerCase().includes(q) || m.megjegyzes.toLowerCase().includes(q) || m.olajcsere_tipus.toLowerCase().includes(q))) {
        return false;
      }
    }
    return true;
  });
  return sortMachines(filtered);
}

window.toggleSort = function(col) {
  if (STATE.sortCol === col) STATE.sortDir = STATE.sortDir === 'asc' ? 'desc' : 'asc';
  else { STATE.sortCol = col; STATE.sortDir = 'asc'; }
  render();
};

function thSortable(col, label, extraClass = '') {
  const active = STATE.sortCol === col;
  const arrow = active ? (STATE.sortDir === 'asc' ? '▲' : '▼') : '⇅';
  return `<th class="${extraClass}" onclick="toggleSort('${col}')" style="cursor:pointer;user-select:none">${esc(label)} <span style="opacity:${active ? '1' : '0.4'};font-size:9px">${arrow}</span></th>`;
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
  if (statusEl) statusEl.textContent = triggerSync ? 'Élő szinkronizálás (iTrack + Drive tankolás)…' : 'Adatok betöltése…';
  try {
    const data = await apiGet(triggerSync ? 'action=sync' : '');
    if (!data.ok) throw new Error(data.error || 'Szerverhiba');
    STATE.gepek = (data.gepek || []).map(normalizeMachine);
    STATE.olajcsereNaplo = data.olajcsere_naplo || [];
    STATE.korrekciok = data.korrekciok || [];
    STATE.fogyasztasok = data.fogyasztasok || [];
    STATE.raktar = data.raktar || [];
    STATE.updatedAt = data.updatedAt || '';
    localStorage.setItem(LS_CACHE_KEY, JSON.stringify({
      gepek: STATE.gepek,
      olajcsereNaplo: STATE.olajcsereNaplo,
      korrekciok: STATE.korrekciok,
      fogyasztasok: STATE.fogyasztasok,
      raktar: STATE.raktar,
      updatedAt: STATE.updatedAt
    }));
    syncSiteOptions();
    if (statusEl) statusEl.textContent = `Banya_olajcserek_DB · Frissítve: ${STATE.updatedAt || 'most'}`;
    if (showNotify) toast(data.syncSummary ? `Frissítve: ${data.syncSummary}` : 'Élő adatok frissítve!');
  } catch (err) {
    const rawCache = localStorage.getItem(LS_CACHE_KEY);
    if (rawCache) {
      const c = JSON.parse(rawCache);
      STATE.gepek = (c.gepek || []).map(normalizeMachine);
      STATE.olajcsereNaplo = c.olajcsereNaplo || [];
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
  const archivedCount = STATE.gepek.filter(m => m.allapot === 'hatterben').length;
  nav.innerHTML = TABS.map(([id, label]) => {
    const suffix = id === 'geplista' && archivedCount > 0 ? ` (${archivedCount} háttérben)` : '';
    return `<a href="#${id}" data-tab="${id}" ${STATE.tab === id ? 'aria-current="page"' : ''}>${esc(label + suffix)}</a>`;
  }).join('');
  nav.querySelectorAll('a').forEach(a => {
    a.addEventListener('click', e => {
      e.preventDefault();
      STATE.tab = a.dataset.tab;
      render();
    });
  });
}

// --- KRITIKUS OLAJCSERE EXPORT (PDF, PNG, E-MAIL) ---

function getExportableOilRows(includeWarn) {
  const active = enrichMachines(STATE.gepek, false)
    .filter(m => STATE.site === 'ALL' || m.telephely === STATE.site);
  const targetLevels = includeWarn ? ['crit', 'warn'] : ['crit'];
  return active
    .filter(m => targetLevels.includes(m.serviceLevel))
    .sort((a, b) => (a.remaining ?? 999999) - (b.remaining ?? 999999));
}

window.openCriticalExportModal = function() {
  const dlg = $('#dlg-export');
  if (!dlg) return;
  $('#exp-include-warn').checked = false;
  renderExportPreview();
  dlg.showModal();
};

function renderExportPreview() {
  const includeWarn = $('#exp-include-warn')?.checked || false;
  const rows = getExportableOilRows(includeWarn);
  const lbl = $('#exp-summary-lbl');
  if (lbl) lbl.textContent = `${rows.length} tétel · Telephely: ${STATE.site === 'ALL' ? 'Minden telephely' : STATE.site}`;

  const wrap = $('#exp-preview-wrap');
  if (!wrap) return;
  if (!rows.length) {
    wrap.innerHTML = '<div class="muted" style="padding:16px;text-align:center">Nincs kritikus olajcsere tétel a jelenlegi szűrésben.</div>';
    return;
  }

  wrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Szint</th>
          <th>Gép azonosítója</th>
          <th>Olajcsere típusa</th>
          <th class="n">Aktuális</th>
          <th class="n">Esedékes</th>
          <th class="n">Túllépés</th>
        </tr>
      </thead>
      <tbody>
        ${rows.map(m => `
          <tr>
            <td><span class="pill ${m.serviceLevel === 'crit' ? 'crit' : 'warn'}">${m.serviceLevel === 'crit' ? 'KRITIKUS' : 'KÖZELGŐ'}</span></td>
            <td><b>${esc(m.nev)}</b>${m.telephely ? `<div class="muted" style="font-size:10.5px">${esc(m.telephely)}</div>` : ''}</td>
            <td>${esc(m.olajcsere_tipus)}</td>
            <td class="n">${fmtNum(m.aktualis_allas, m.mertekegyseg)} ${esc(m.mertekegyseg)}</td>
            <td class="n">${fmtNum(m.kovetkezo_szerviz, m.mertekegyseg)} ${esc(m.mertekegyseg)}</td>
            <td class="n" style="color:var(--crit);font-weight:700">${m.overrun != null ? `+${fmtNum(m.overrun, m.mertekegyseg)} ${esc(m.mertekegyseg)}` : ''}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
}

function exportCriticalPdf() {
  const includeWarn = $('#exp-include-warn')?.checked || false;
  const rows = getExportableOilRows(includeWarn);
  if (!rows.length) { toast('Nincs exportálható tétel!'); return; }

  const today = toLocalIsoDate(new Date());
  const siteTitle = STATE.site === 'ALL' ? 'Minden telephely' : STATE.site;
  const w = window.open('', '_blank', 'width=960,height=720');
  if (!w) { toast('A böngésző blokkolta a nyomtatási ablakot.'); return; }

  w.document.write(`<!DOCTYPE html>
  <html lang="hu"><head><meta charset="utf-8">
  <title>Kritikus olajcsere igények - ${today}</title>
  <style>
    body { font-family: "Segoe UI", Arial, sans-serif; color: #111; background: #fff; margin: 22px; font-size: 13px; }
    h1 { margin: 0 0 4px; font-size: 18px; }
    .meta { color: #555; margin-bottom: 14px; font-size: 12px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border: 1px solid #cbd5e1; padding: 7px 8px; text-align: left; }
    th { background: #f1f5f9; font-size: 11.5px; text-transform: uppercase; }
    td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .crit { color: #b91c1c; font-weight: 700; }
    .warn { color: #a16207; font-weight: 700; }
    @media print { body { margin: 10mm; } }
  </style></head><body>
    <h1>Mészkő-Polgár Kft. – ${includeWarn ? 'Kritikus és közelgő' : 'Kritikus'} olajcsere igények</h1>
    <div class="meta">Dátum: ${today} · Telephely: ${esc(siteTitle)} · Összesen: ${rows.length} gép</div>
    <table>
      <thead>
        <tr>
          <th>Szint</th>
          <th>Gép azonosítója</th>
          <th>Telephely</th>
          <th>Olajcsere típusa</th>
          <th class="n">Aktuális</th>
          <th class="n">Esedékesség</th>
          <th class="n">Túllépés</th>
        </tr>
      </thead>
      <tbody>
        ${rows.map(m => `
          <tr>
            <td class="${m.serviceLevel === 'crit' ? 'crit' : 'warn'}">${m.serviceLevel === 'crit' ? 'KRITIKUS' : 'KÖZELGŐ'}</td>
            <td><b>${esc(m.nev)}</b></td>
            <td>${esc(m.telephely || '-')}</td>
            <td>${esc(m.olajcsere_tipus)}</td>
            <td class="n">${fmtNum(m.aktualis_allas, m.mertekegyseg)} ${esc(m.mertekegyseg)}</td>
            <td class="n">${fmtNum(m.kovetkezo_szerviz, m.mertekegyseg)} ${esc(m.mertekegyseg)}</td>
            <td class="n crit">${m.overrun != null ? `+${fmtNum(m.overrun, m.mertekegyseg)} ${esc(m.mertekegyseg)}` : ''}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
    <script>window.onload = () => { window.print(); };<\/script>
  </body></html>`);
  w.document.close();
}

function exportCriticalPng() {
  const includeWarn = $('#exp-include-warn')?.checked || false;
  const rows = getExportableOilRows(includeWarn);
  if (!rows.length) { toast('Nincs exportálható tétel!'); return; }

  const today = toLocalIsoDate(new Date());
  const siteTitle = STATE.site === 'ALL' ? 'Minden telephely' : STATE.site;
  const rowH = 34, headerH = 82, tblHeadH = 34, pad = 24, width = 1040;
  const height = pad * 2 + headerH + tblHeadH + rows.length * rowH + 16;

  const canvas = document.createElement('canvas');
  canvas.width = width * 2;
  canvas.height = height * 2;
  const ctx = canvas.getContext('2d');
  ctx.scale(2, 2);

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 20px "Segoe UI", Arial, sans-serif';
  ctx.fillText(`Mészkő-Polgár Kft. – ${includeWarn ? 'Kritikus és közelgő' : 'Kritikus'} olajcsere igények`, pad, pad + 24);
  ctx.fillStyle = '#475569';
  ctx.font = '13px "Segoe UI", Arial, sans-serif';
  ctx.fillText(`Készült: ${today}   |   Telephely: ${siteTitle}   |   Tételek: ${rows.length} db`, pad, pad + 48);

  const cols = [
    { label: 'SZINT', x: pad, w: 90, align: 'left' },
    { label: 'GÉP AZONOSÍTÓJA', x: pad + 90, w: 235, align: 'left' },
    { label: 'OLAJCSERE TÍPUSA', x: pad + 325, w: 235, align: 'left' },
    { label: 'AKTUÁLIS', x: pad + 560, w: 145, align: 'right' },
    { label: 'ESEDÉKES', x: pad + 705, w: 145, align: 'right' },
    { label: 'TÚLLÉPÉS', x: pad + 850, w: 142, align: 'right' }
  ];

  const yHead = pad + headerH;
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(pad, yHead, width - pad * 2, tblHeadH);
  ctx.fillStyle = '#1e293b';
  ctx.font = 'bold 11.5px "Segoe UI", Arial, sans-serif';
  cols.forEach(c => {
    ctx.textAlign = c.align;
    ctx.fillText(c.label, c.align === 'right' ? c.x + c.w - 8 : c.x + 8, yHead + 21);
  });

  rows.forEach((m, idx) => {
    const y = yHead + tblHeadH + idx * rowH;
    ctx.fillStyle = idx % 2 === 1 ? '#f8fafc' : '#ffffff';
    ctx.fillRect(pad, y, width - pad * 2, rowH);
    ctx.strokeStyle = '#cbd5e1';
    ctx.beginPath();
    ctx.moveTo(pad, y + rowH);
    ctx.lineTo(width - pad, y + rowH);
    ctx.stroke();

    const vals = [
      m.serviceLevel === 'crit' ? 'KRITIKUS' : 'KÖZELGŐ',
      m.nev + (m.telephely ? ` (${m.telephely})` : ''),
      m.olajcsere_tipus,
      `${fmtNum(m.aktualis_allas, m.mertekegyseg)} ${m.mertekegyseg}`,
      `${fmtNum(m.kovetkezo_szerviz, m.mertekegyseg)} ${m.mertekegyseg}`,
      m.overrun != null ? `+${fmtNum(m.overrun, m.mertekegyseg)} ${m.mertekegyseg}` : ''
    ];
    cols.forEach((c, ci) => {
      ctx.textAlign = c.align;
      const tx = c.align === 'right' ? c.x + c.w - 8 : c.x + 8;
      ctx.fillStyle = ci === 0 ? (m.serviceLevel === 'crit' ? '#b91c1c' : '#a16207') : (ci === 5 ? '#b91c1c' : '#0f172a');
      ctx.font = (ci === 0 || ci === 1 || ci === 5) ? 'bold 12px "Segoe UI", Arial, sans-serif' : '12px "Segoe UI", Arial, sans-serif';
      const txt = String(vals[ci] || '');
      ctx.fillText(txt.length > 32 ? txt.slice(0, 30) + '…' : txt, tx, y + 22);
    });
  });

  const a = document.createElement('a');
  a.download = `kritikus_olajcserek_${today}.png`;
  a.href = canvas.toDataURL('image/png');
  a.click();
  toast('PNG kimutatás letöltve!');
}

function buildCriticalEmailText() {
  const includeWarn = $('#exp-include-warn')?.checked || false;
  const rows = getExportableOilRows(includeWarn);
  const today = toLocalIsoDate(new Date());
  const siteTitle = STATE.site === 'ALL' ? 'Minden telephely' : STATE.site;
  const subject = `Kritikus olajcsere igények (${siteTitle}) – ${today}`;
  const lines = [`Szia!`, ``, `Az alábbi gépeknél ${includeWarn ? 'kritikus vagy közelgő' : 'kritikus'} olajcsere esedékes (${today}, ${siteTitle}):`, ``];
  rows.forEach((m, i) => {
    const over = m.overrun != null ? ` | TÚLLÉPÉS: +${fmtNum(m.overrun, m.mertekegyseg)} ${m.mertekegyseg}` : '';
    lines.push(`${i + 1}. [${m.serviceLevel === 'crit' ? 'KRITIKUS' : 'KÖZELGŐ'}] ${m.nev}${m.telephely ? ' (' + m.telephely + ')' : ''} – ${m.olajcsere_tipus}`);
    lines.push(`   Aktuális: ${fmtNum(m.aktualis_allas, m.mertekegyseg)} ${m.mertekegyseg} | Esedékes: ${fmtNum(m.kovetkezo_szerviz, m.mertekegyseg)} ${m.mertekegyseg}${over}`);
  });
  return { subject, body: lines.join('\n'), count: rows.length };
}

function exportCriticalMailto() {
  const { subject, body, count } = buildCriticalEmailText();
  if (!count) { toast('Nincs exportálható tétel!'); return; }
  window.location.href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

async function copyCriticalEmailText() {
  const { subject, body, count } = buildCriticalEmailText();
  if (!count) { toast('Nincs exportálható tétel!'); return; }
  try {
    await navigator.clipboard.writeText(`${subject}\n\n${body}`);
    toast('E-mail szöveg vágólapra másolva!');
  } catch (_) {
    toast('A másolás nem sikerült.');
  }
}

// --- NÉZETEK ---

function renderOverview(main) {
  const activeAll = enrichMachines(STATE.gepek, false);
  const archivedCount = STATE.gepek.filter(m => m.allapot === 'hatterben').length;
  const siteAll = activeAll.filter(m => (!STATE.onlyWatched || m.watched) && (STATE.site === 'ALL' || m.telephely === STATE.site));
  const redList = siteAll.filter(m => m.serviceLevel === 'crit');
  const yellowList = siteAll.filter(m => m.serviceLevel === 'warn');
  const checkList = siteAll.filter(m => m.serviceLevel === 'check');
  const gpsList = siteAll.filter(m => m.offlineDays >= GPS_OFFLINE_DAYS);
  const fallbackList = siteAll.filter(m => m.aktiv_forras === 'valos');
  const urgentList = [...redList, ...yellowList].sort((a, b) => a.remaining - b.remaining);
  const whSum = STATE.raktar.reduce((s, r) => s + (Number(r.netto_ft) || 0), 0);

  main.innerHTML = `
    <div class="kpis">
      <div class="kpi">
        <div class="lbl">${STATE.onlyWatched ? 'Aktív figyelt gépek' : 'Aktív géppark'}</div>
        <div class="val">${siteAll.length} db</div>
        <div class="sub">Háttérben: ${archivedCount} db · Ellenőrzendő: ${checkList.length} db</div>
      </div>
      <div class="kpi crit">
        <div class="lbl">🔴 Kritikus olajcsere</div>
        <div class="val">${redList.length} db</div>
        <div class="sub">Lejárt vagy piros küszöbön belül</div>
      </div>
      <div class="kpi warn">
        <div class="lbl">🟡 Közelgő szerviz</div>
        <div class="val">${yellowList.length} db</div>
        <div class="sub">Sárga figyelmeztetés</div>
      </div>
      <div class="kpi">
        <div class="lbl">📡 GPS 3+ nap / Valós tartalék</div>
        <div class="val">${gpsList.length} / ${fallbackList.length} db</div>
        <div class="sub">Kieső GPS / index helyetti valós mód</div>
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
          <div class="ctl-bar">
            <span class="muted">${urgentList.length} aktív gép igényel figyelmet</span>
            <button class="btn sm primary" onclick="openCriticalExportModal()">📤 Kritikus olajcserék exportálása</button>
          </div>
        </div>
        <div class="tw">
          <table>
            <thead>
              <tr>
                <th>Szint</th>
                <th>Gép / Rendszám</th>
                <th>Olajcsere típusa</th>
                <th class="n">Aktuális</th>
                <th class="n">Esedékes</th>
                <th class="n">Hátralévő / Túllépés</th>
                <th>Művelet</th>
              </tr>
            </thead>
            <tbody>
              ${urgentList.map(m => {
                const isRed = m.serviceLevel === 'crit';
                const remTxt = m.overrun != null
                  ? `TÚLLÉPÉS: +${fmtNum(m.overrun, m.mertekegyseg)} ${esc(m.mertekegyseg)}`
                  : `${fmtNum(m.remaining, m.mertekegyseg)} ${esc(m.mertekegyseg)}`;
                return `
                  <tr>
                    <td><span class="pill ${isRed ? 'crit' : 'warn'}">${isRed ? 'KRITIKUS' : 'KÖZELGŐ'}</span></td>
                    <td><b>${esc(m.nev)}</b>${m.kategoria ? `<div class="muted" style="font-size:10.5px">${esc(m.kategoria)}</div>` : ''}</td>
                    <td>${esc(m.olajcsere_tipus)}</td>
                    <td class="n">${fmtNum(m.aktualis_allas, m.mertekegyseg)} ${esc(m.mertekegyseg)}</td>
                    <td class="n">${fmtNum(m.kovetkezo_szerviz, m.mertekegyseg)} ${esc(m.mertekegyseg)}</td>
                    <td class="n" style="color:${isRed ? 'var(--crit)' : 'var(--warn)'};font-weight:700">${remTxt}</td>
                    <td><button class="btn sm primary" onclick="openOilModal('${esc(m.id)}')">🛢️ Olajcsere</button></td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : `<div class="card"><span class="pill good">RENDBEN</span> Nincs esedékes olajcsere riasztás az aktív gépeknél.</div>`}
  `;
}

function renderFleet(main) {
  const rows = filteredMachines();
  const activeTotal = STATE.gepek.filter(m => m.allapot !== 'hatterben').length;
  const watchedCount = enrichMachines(STATE.gepek, false).filter(m => m.watched).length;

  main.innerHTML = `
    <div class="card" style="padding:10px">
      <div class="card-h">
        <h3>📊 Géppark &amp; Szerviz (${rows.length} / ${activeTotal} aktív gép)</h3>
        <div class="ctl-bar">
          <button class="btn sm primary" onclick="openCriticalExportModal()">📤 Kritikus export</button>
          <button class="btn sm ${STATE.onlyWatched ? 'primary' : ''}" id="btn-toggle-watched">
            ${STATE.onlyWatched ? `⭐ Figyelt (${watchedCount})` : `☆ Mind (Figyelt: ${watchedCount})`}
          </button>
          <button class="btn sm" id="btn-watch-picker">🎯 Figyeltek</button>
          <input type="search" id="fleet-q" class="inp" style="width:155px" placeholder="Keresés…" value="${esc(STATE.q)}">
          <select id="fleet-st" class="sel">
            <option value="ALL" ${STATE.statusFilter === 'ALL' ? 'selected' : ''}>Minden állapot</option>
            <option value="CRIT" ${STATE.statusFilter === 'CRIT' ? 'selected' : ''}>Csak KRITIKUS</option>
            <option value="URGENT" ${STATE.statusFilter === 'URGENT' ? 'selected' : ''}>Kritikus / Közelgő</option>
            <option value="CHECK" ${STATE.statusFilter === 'CHECK' ? 'selected' : ''}>Ellenőrzendő</option>
            <option value="GPS" ${STATE.statusFilter === 'GPS' ? 'selected' : ''}>GPS 3+ nap</option>
            <option value="PINNED" ${STATE.statusFilter === 'PINNED' ? 'selected' : ''}>Csak figyelt</option>
          </select>
          ${STATE.sortCol !== 'default' ? `<button class="btn sm" onclick="STATE.sortCol='default';STATE.sortDir='asc';render()">Alap</button>` : ''}
          <button class="btn sm" id="btn-new-machine">+ Gép</button>
        </div>
      </div>

      <div id="watch-picker-panel" style="display:none;background:var(--sunk);padding:10px;border-radius:10px;margin-bottom:10px;border:1px solid var(--line)">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px">
          <b>Pipáld ki a rendszeresen figyelt aktív gépeket:</b>
          <div style="display:flex;gap:6px">
            <button class="btn sm" id="btn-watch-clear">Kijelölés törlése</button>
            <button class="btn sm primary" id="btn-watch-apply">Szűrés alkalmazása</button>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:6px;max-height:220px;overflow-y:auto;padding:4px">
          ${STATE.gepek.filter(g => g.allapot !== 'hatterben').sort((a, b) => a.nev.localeCompare(b.nev, 'hu')).map(g => `
            <label style="display:flex;align-items:center;gap:6px;font-size:12px;background:var(--surface);padding:4px 8px;border-radius:6px;border:1px solid var(--line);cursor:pointer">
              <input type="checkbox" class="watch-chk" data-id="${esc(g.id)}" ${isMachineWatched(g) ? 'checked' : ''}>
              <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(g.nev)}</span>
            </label>`).join('')}
        </div>
      </div>

      <div id="machine-editor" style="display:none;background:var(--sunk);padding:10px;border-radius:10px;margin-bottom:10px;border:1px solid var(--line)">
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
          <label>Meglévő gép
            <select id="ed-select" class="sel">
              <option value="">-- Új gép --</option>
              ${STATE.gepek.slice().sort((a, b) => a.nev.localeCompare(b.nev, 'hu')).map(g => `<option value="${esc(g.id)}">${esc(g.nev)}</option>`).join('')}
            </select>
          </label>
          <label>Gép neve / Rendszám <input type="text" id="ed-nev" class="inp"></label>
          <label>Kategória <input type="text" id="ed-kat" class="inp" placeholder="pl. Homlokrakodó"></label>
          <label>Telephely <input type="text" id="ed-site" class="inp" placeholder="Polgárdi-Kőszárhegy"></label>
          <label>Mértékegység
            <select id="ed-unit" class="sel">
              <option value="üó">üó</option>
              <option value="km">km</option>
            </select>
          </label>
          <label>Indexált állás <input type="number" step="0.1" id="ed-idx" class="inp"></label>
          <label>Valós állás <input type="number" step="0.1" id="ed-valos" class="inp"></label>
          <label>Olajcsere típusa <input type="text" id="ed-oil-type" class="inp" value="Motorolaj + szűrők"></label>
          <label>Köv. szerviz <input type="number" step="0.1" id="ed-next" class="inp"></label>
          <label>Ciklus <input type="number" id="ed-cyc" class="inp" value="500"></label>
          <label>Sárga (&lt;=) <input type="number" id="ed-yel" class="inp" value="100"></label>
          <label>Piros (&lt;=) <input type="number" id="ed-red" class="inp" value="50"></label>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button class="btn sm" id="btn-ed-cancel">Mégse</button>
          <button class="btn sm primary" id="btn-ed-save">Mentés</button>
        </div>
      </div>

      <div class="tw">
        <table class="fit-tbl" style="min-width:1180px">
          <colgroup>
            <col style="width:78px">
            <col style="width:16%">
            <col style="width:106px">
            <col style="width:94px">
            <col style="width:94px">
            <col style="width:92px">
            <col style="width:96px">
            <col style="width:136px">
            <col style="width:74px">
            <col style="width:130px">
            <col style="width:42px">
            <col style="width:34px">
          </colgroup>
          <thead>
            <tr>
              ${thSortable('allapot', 'Állapot')}
              ${thSortable('nev', 'Gép / Rendszám')}
              ${thSortable('aktualis_allas', 'Aktuális', 'n')}
              ${thSortable('drive_ora_km', 'Drive óra/km', 'n info-col')}
              ${thSortable('itrack_fms', 'iTrack FMS', 'n info-col')}
              ${thSortable('kovetkezo_szerviz', 'Köv. szerv.', 'n')}
              ${thSortable('hatralevo', 'Hátralévő', 'n')}
              ${thSortable('olajcsere', 'Utolsó olajcsere')}
              ${thSortable('napi_atlag', 'Napi átlag', 'n')}
              ${thSortable('megjegyzes', 'Megjegyzés')}
              <th>Olaj</th>
              ${thSortable('kiemelt', '⭐')}
            </tr>
          </thead>
          <tbody>
            ${rows.length ? rows.map(m => {
              let badge = '<span class="pill good">OK</span>';
              if (m.serviceLevel === 'crit') badge = '<span class="pill crit">PIROS</span>';
              else if (m.serviceLevel === 'warn') badge = '<span class="pill warn">SÁRGA</span>';
              else if (m.serviceLevel === 'check') badge = '<span class="pill warn">Ellenőrz.</span>';
              else if (m.offlineDays >= GPS_OFFLINE_DAYS) badge = `<span class="pill warn">GPS ${m.offlineDays}n</span>`;

              const srcSub = m.aktiv_forras === 'valos'
                ? `<div style="font-size:9.5px;color:var(--warn)" title="${esc(m.tartalek_ok)}">Valós (tartalék)</div>`
                : (m.valos_allas !== null && m.indexelt_allas !== null && Math.abs(m.valos_allas - m.indexelt_allas) >= 1
                  ? `<div class="muted" style="font-size:9.5px" title="Valós állás: ${fmtNum(m.valos_allas, m.mertekegyseg)}">Index (valós: ${fmtNum(m.valos_allas, m.mertekegyseg)})</div>`
                  : `<div class="muted" style="font-size:9.5px">Indexált</div>`);

              const driveCell = m.drive_ora_km !== null
                ? `<span title="${esc([m.drive_ora_forras, m.drive_ora_datum].filter(Boolean).join(' · '))}">${fmtNum(m.drive_ora_km, m.mertekegyseg)} ${esc(m.mertekegyseg)}</span>`
                : '';

              const fmsCell = m.itrack_fms !== null
                ? `<span title="${esc(m.itrack_fms_datum ? 'iTrack FMS · ' + fmtDateShort(m.itrack_fms_datum) : 'iTrack FMS')}">${fmtNum(m.itrack_fms, m.mertekegyseg)} ${esc(m.mertekegyseg)}</span>`
                : '';

              const remHtml = !m.validLimit
                ? '<span class="muted">-</span>'
                : (m.overrun != null
                  ? `<span style="font-weight:700;color:var(--crit)">+${fmtNum(m.overrun, m.mertekegyseg)} túllépés</span>`
                  : `<span style="font-weight:700;color:${m.serviceLevel === 'crit' ? 'var(--crit)' : m.serviceLevel === 'warn' ? 'var(--warn)' : 'var(--ink)'}">${fmtNum(m.remaining, m.mertekegyseg)} ${esc(m.mertekegyseg)}</span>`);

              let oilCell = '<span class="muted">-</span>';
              if (m.olajcsere_datum || m.utolso_olajcsere) {
                const subLine = (m.olajcsere_index_allas !== null || m.olajcsere_valos_allas !== null)
                  ? `Idx: ${m.olajcsere_index_allas !== null ? fmtNum(m.olajcsere_index_allas, m.mertekegyseg) : '-'}${m.olajcsere_valos_allas !== null ? ' / Val: ' + fmtNum(m.olajcsere_valos_allas, m.mertekegyseg) : ''}`
                  : m.utolso_olajcsere;
                oilCell = `<div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(m.olajcsere_tipus)}"><b>${esc(m.olajcsere_datum || '')}</b> · ${esc(m.olajcsere_tipus)}</div><div class="muted" style="font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(subLine)}">${esc(subLine)}</div>`;
              }

              return `
                <tr>
                  <td>${badge}</td>
                  <td style="overflow:hidden">
                    <div style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(m.nev)}">${esc(m.nev)}${m.oracsere ? ' <span title="Óracsere rögzítve">⏱️</span>' : ''}</div>
                    <div class="muted" style="font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc([m.kategoria, m.telephely].filter(Boolean).join(' · '))}</div>
                  </td>
                  <td class="n">
                    <b>${m.has_active_reading ? `${fmtNum(m.aktualis_allas, m.mertekegyseg)} ${esc(m.mertekegyseg)}` : ''}</b>
                    ${m.has_active_reading ? srcSub : ''}
                  </td>
                  <td class="n info-col">${driveCell}</td>
                  <td class="n info-col">${fmsCell}</td>
                  <td class="n muted">${m.validLimit ? `${fmtNum(m.kovetkezo_szerviz, m.mertekegyseg)} ${esc(m.mertekegyseg)}` : ''}</td>
                  <td class="n">${remHtml}</td>
                  <td style="overflow:hidden">${oilCell}</td>
                  <td class="n muted">${m.napi_atlag !== null ? `${fmtNum(m.napi_atlag, m.mertekegyseg)}/nap` : ''}</td>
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
  `;

  $('#btn-toggle-watched')?.addEventListener('click', () => {
    STATE.onlyWatched = !STATE.onlyWatched;
    localStorage.setItem(LS_ONLY_WATCHED_KEY, STATE.onlyWatched ? '1' : '0');
    render();
  });

  const wp = $('#watch-picker-panel');
  $('#btn-watch-picker')?.addEventListener('click', () => { wp.style.display = wp.style.display === 'none' ? 'block' : 'none'; });
  $('#btn-watch-clear')?.addEventListener('click', () => { document.querySelectorAll('.watch-chk').forEach(ch => { ch.checked = false; }); });
  $('#btn-watch-apply')?.addEventListener('click', () => {
    const nextSet = new Set();
    document.querySelectorAll('.watch-chk:checked').forEach(ch => nextSet.add(String(ch.dataset.id)));
    STATE.watchedIds = nextSet;
    saveWatchedSet(nextSet);
    STATE.onlyWatched = nextSet.size > 0;
    localStorage.setItem(LS_ONLY_WATCHED_KEY, STATE.onlyWatched ? '1' : '0');
    wp.style.display = 'none';
    render();
    toast(`${nextSet.size} gép beállítva a figyelt listába!`);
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
      ['#ed-nev', '#ed-kat', '#ed-site', '#ed-idx', '#ed-valos', '#ed-next'].forEach(s => { $(s).value = ''; });
      $('#ed-oil-type').value = 'Motorolaj + szűrők';
      $('#ed-cyc').value = 500; $('#ed-yel').value = 100; $('#ed-red').value = 50;
      return;
    }
    $('#ed-nev').value = g.nev;
    $('#ed-kat').value = g.kategoria;
    $('#ed-site').value = g.telephely;
    $('#ed-unit').value = g.mertekegyseg;
    $('#ed-idx').value = g.indexelt_allas ?? '';
    $('#ed-valos').value = g.valos_allas ?? '';
    $('#ed-oil-type').value = g.olajcsere_tipus || 'Motorolaj + szűrők';
    $('#ed-next').value = g.kovetkezo_szerviz ?? '';
    $('#ed-cyc').value = g.ciklus;
    $('#ed-yel').value = g.sarga_kuszob;
    $('#ed-red').value = g.piros_kuszob;
  });
  $('#btn-ed-save')?.addEventListener('click', saveMachineEditor);
}

function renderMachineList(main) {
  const all = STATE.gepek.slice().sort((a, b) => {
    if (a.allapot !== b.allapot) return a.allapot === 'aktiv' ? -1 : 1;
    return a.nev.localeCompare(b.nev, 'hu');
  });
  const activeCount = all.filter(m => m.allapot !== 'hatterben').length;
  const archivedCount = all.length - activeCount;

  const list = all.filter(m => {
    if (STATE.site !== 'ALL' && m.telephely !== STATE.site) return false;
    if (STATE.listFilter === 'ACTIVE' && m.allapot === 'hatterben') return false;
    if (STATE.listFilter === 'ARCHIVED' && m.allapot !== 'hatterben') return false;
    if (STATE.listQ) {
      const q = STATE.listQ.toLowerCase();
      if (!(m.nev.toLowerCase().includes(q) || m.kategoria.toLowerCase().includes(q) || m.telephely.toLowerCase().includes(q) || m.hatter_ok.toLowerCase().includes(q))) return false;
    }
    return true;
  });

  main.innerHTML = `
    <div class="card">
      <div class="card-h">
        <h3>📋 Géplista (Aktív: ${activeCount} db · Háttérben: ${archivedCount} db)</h3>
        <div class="ctl-bar">
          <input type="search" id="list-q" class="inp" style="width:180px" placeholder="Gép, kategória, ok…" value="${esc(STATE.listQ)}">
          <select id="list-filter" class="sel">
            <option value="ALL" ${STATE.listFilter === 'ALL' ? 'selected' : ''}>Minden gép (${all.length})</option>
            <option value="ACTIVE" ${STATE.listFilter === 'ACTIVE' ? 'selected' : ''}>Csak aktív (${activeCount})</option>
            <option value="ARCHIVED" ${STATE.listFilter === 'ARCHIVED' ? 'selected' : ''}>Csak háttérben (${archivedCount})</option>
          </select>
        </div>
      </div>
      <div class="tw">
        <table>
          <thead>
            <tr>
              <th>Státusz</th>
              <th>Gép / Rendszám</th>
              <th>Kategória</th>
              <th>Telephely</th>
              <th class="n">Aktuális állás</th>
              <th>Háttérbe helyezés oka / dátuma</th>
              <th>Művelet</th>
            </tr>
          </thead>
          <tbody>
            ${list.length ? list.map(m => {
              const isArch = m.allapot === 'hatterben';
              return `
                <tr style="${isArch ? 'opacity:0.65' : ''}">
                  <td>${isArch ? '<span class="pill muted-pill">HÁTTÉRBEN</span>' : '<span class="pill good">AKTÍV</span>'}</td>
                  <td><b>${esc(m.nev)}</b></td>
                  <td class="muted">${esc(m.kategoria || '-')}</td>
                  <td>${esc(m.telephely || '-')}</td>
                  <td class="n">${m.has_active_reading ? `${fmtNum(m.aktualis_allas, m.mertekegyseg)} ${esc(m.mertekegyseg)}` : ''}</td>
                  <td class="muted">${isArch ? esc([m.hatter_ok, m.hatter_datum].filter(Boolean).join(' · ') || 'Háttérben') : '-'}</td>
                  <td>
                    ${isArch
                      ? `<button class="btn sm primary" onclick="restoreMachine('${esc(m.id)}')">♻️ Visszaállítás</button>`
                      : `<button class="btn sm danger" onclick="openArchiveModal('${esc(m.id)}')">🗄️ Háttérbe</button>`}
                  </td>
                </tr>
              `;
            }).join('') : `<tr><td colspan="7" class="muted" style="text-align:center;padding:20px">Nincs megjeleníthető gép.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  $('#list-q')?.addEventListener('input', e => {
    STATE.listQ = e.target.value;
    render();
    const inp = $('#list-q');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  });
  $('#list-filter')?.addEventListener('change', e => { STATE.listFilter = e.target.value; render(); });
}

window.openArchiveModal = function(id) {
  const m = STATE.gepek.find(x => x.id === id);
  if (!m) return;
  $('#arch-machine-id').value = m.id;
  $('#arch-title').textContent = `🗄️ Háttérbe helyezés – ${m.nev}`;
  $('#arch-reason-sel').value = 'Tartósan nem működik';
  $('#arch-reason-txt').value = '';
  $('#dlg-archive')?.showModal();
};

async function confirmArchiveMachine() {
  const id = $('#arch-machine-id').value;
  const sel = $('#arch-reason-sel').value;
  const txt = $('#arch-reason-txt').value.trim();
  const reason = sel === 'Egyéb' ? (txt || 'Tartósan nem működik') : (txt ? `${sel} – ${txt}` : sel);
  const m = STATE.gepek.find(x => x.id === id);
  if (!m) return;

  const prev = { allapot: m.allapot, hatter_ok: m.hatter_ok, hatter_datum: m.hatter_datum };
  m.allapot = 'hatterben';
  m.hatter_ok = reason;
  m.hatter_datum = toLocalIsoDate(new Date());
  $('#dlg-archive')?.close();
  render();

  const res = await apiPost({ action: 'setMachineLifecycle', id: m.id, nev: m.nev, allapot: 'hatterben', hatter_ok: reason });
  if (res && res.ok) toast(`${m.nev} háttérbe helyezve.`);
  else { Object.assign(m, prev); render(); toast('Mentési hiba: ' + ((res && res.error) || 'ismeretlen hiba')); }
}

window.restoreMachine = async function(id) {
  const m = STATE.gepek.find(x => x.id === id);
  if (!m) return;
  const prev = { allapot: m.allapot, hatter_ok: m.hatter_ok, hatter_datum: m.hatter_datum };
  m.allapot = 'aktiv';
  m.hatter_ok = '';
  m.hatter_datum = '';
  render();

  const res = await apiPost({ action: 'setMachineLifecycle', id: m.id, nev: m.nev, allapot: 'aktiv' });
  if (res && res.ok) toast(`${m.nev} visszaállítva az aktív gépparkba!`);
  else { Object.assign(m, prev); render(); toast('Mentési hiba: ' + ((res && res.error) || 'ismeretlen hiba')); }
};

function renderCorrections(main) {
  const sortedMachines = STATE.gepek.filter(m => m.allapot !== 'hatterben').sort((a, b) => a.nev.localeCompare(b.nev, 'hu'));
  const machineMap = new Map(STATE.gepek.map(m => [String(m.id), m]));
  const nameMap = new Map(STATE.gepek.map(m => [String(m.nev || '').trim().toLowerCase(), m]));

  main.innerHTML = `
    <div class="card">
      <div class="card-h">
        <h3>🔧 Számlálócsere korrekció (üzemóra / km)</h3>
        <span class="muted">A korrekció hozzáadódik a gép indexált állásához</span>
      </div>
      <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr));margin-bottom:12px">
        <label>Gép kiválasztása
          <select id="korr-machine" class="sel">
            ${sortedMachines.map(g => `<option value="${esc(g.id)}">${esc(g.nev)} (${esc(g.mertekegyseg)})</option>`).join('')}
          </select>
        </label>
        <label>Dátum <input type="date" id="korr-date" class="inp" value="${toLocalIsoDate(new Date())}"></label>
        <label>Korrekció (+ / - üó vagy km) <input type="number" step="0.1" id="korr-val" class="inp"></label>
        <label>Megjegyzés <input type="text" id="korr-note" class="inp" placeholder="pl. számlálócsere"></label>
      </div>
      <div style="display:flex;justify-content:flex-end;margin-bottom:16px">
        <button class="btn primary" id="btn-add-korr">+ Korrekció rögzítése</button>
      </div>
      <div class="tw">
        <table>
          <thead><tr><th>Dátum</th><th>Gép</th><th class="n">Korrekció</th><th class="n">Aktuális állás</th><th>Megjegyzés</th><th>Művelet</th></tr></thead>
          <tbody>
            ${STATE.korrekciok.length ? STATE.korrekciok.slice().reverse().map(k => {
              const m = machineMap.get(String(k.gep_id)) || nameMap.get(String(k.gep_nev || '').trim().toLowerCase());
              const unit = m ? m.mertekegyseg : 'üó';
              return `
                <tr>
                  <td>${esc(fmtDateShort(k.datum))}</td>
                  <td><b>${esc(m ? m.nev : (k.gep_nev || k.gep_id))}</b></td>
                  <td class="n" style="font-weight:700">${fmtSignedNum(k.korrekcio_ertek, unit)}</td>
                  <td class="n">${m ? `${fmtNum(m.aktualis_allas, unit)} ${esc(unit)}` : '-'}</td>
                  <td class="muted">${esc(k.megjegyzes || '-')}</td>
                  <td><button class="btn sm" onclick="deleteCorrection('${esc(k.id)}')">🗑️ Törlés</button></td>
                </tr>`;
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
  const corrVal = numOrNull($('#korr-val')?.value);
  const megjegyzes = $('#korr-note')?.value.trim() || 'Számlálócsere korrekció';
  const m = STATE.gepek.find(x => x.id === gepId);
  if (!m) { toast('Válassz ki egy gépet!'); return; }
  if (corrVal === null || corrVal === 0) { toast('Adj meg nem-nulla korrekciós értéket!'); return; }

  const res = await apiPost({ action: 'addCorrection', datum, gep_id: m.id, gep_nev: m.nev, korrekcio_ertek: corrVal, megjegyzes });
  if (res && res.ok) { toast(`${m.nev}: korrekció mentve!`); await loadData(false, false); }
  else toast('Hiba: ' + ((res && res.error) || 'mentési hiba'));
}

window.deleteCorrection = async function(id) {
  const res = await apiPost({ action: 'deleteCorrection', id });
  if (res && res.ok) { toast('Korrekció törölve!'); await loadData(false, false); }
  else toast('Hiba: ' + ((res && res.error) || 'törlési hiba'));
};

window.openOilModal = function(id) {
  const m = STATE.gepek.find(x => x.id === id);
  if (!m) return;
  const dlg = $('#dlg-oil');
  if (!dlg) return;

  $('#oil-machine-id').value = m.id;
  $('#oil-title').textContent = `🛢️ Olajcsere rögzítése – ${m.nev}`;
  $('#oil-date').value = toLocalIsoDate(new Date());
  $('#oil-type').value = m.olajcsere_tipus || 'Motorolaj + szűrők';
  $('#oil-indexed-val').value = m.indexelt_allas ?? '';
  $('#oil-actual-val').value = m.valos_allas ?? '';
  $('#oil-cycle').value = m.ciklus || (m.mertekegyseg.toLowerCase() === 'km' ? 15000 : 500);
  $('#oil-note').value = '';
  document.querySelectorAll('.oil-unit-lbl').forEach(el => { el.textContent = m.mertekegyseg; });

  updateOilPreview();

  const ocBox = $('#oil-oracsere-box');
  if (ocBox) {
    ocBox.innerHTML = m.oracsere
      ? `<div style="background:var(--sunk);border:1px solid var(--line);border-radius:8px;padding:8px;font-size:11.5px">
           <b>⏱️ Rögzített óracsere (${esc(m.oracsere.datum || '')}):</b>
           Cserekori index: <b>${fmtNum(m.oracsere.cserekori_index, m.mertekegyseg)}</b> ·
           Cserekori valós: <b>${fmtNum(m.oracsere.cserekori_valos, m.mertekegyseg)}</b>
           ${m.oracsere.megjegyzes ? ` · <span class="muted">${esc(m.oracsere.megjegyzes)}</span>` : ''}
         </div>`
      : '';
  }

  const hist = STATE.olajcsereNaplo
    .filter(e => String(e.gep_id) === String(m.id) || String(e.gep_nev || '').trim().toLowerCase() === m.nev.toLowerCase())
    .sort((a, b) => fmtDateShort(b.datum).localeCompare(fmtDateShort(a.datum)));

  const box = $('#oil-history-box');
  if (box) {
    box.innerHTML = hist.length
      ? `<div class="muted" style="font-size:11px;margin-bottom:4px">Korábbi olajcserék (${hist.length} db):</div>
         <div class="tw" style="max-height:130px;overflow-y:auto"><table>
           <thead><tr><th>Dátum</th><th>Típus</th><th class="n">Cserekori index</th><th class="n">Cserekori valós</th><th class="n">Ciklus</th></tr></thead>
           <tbody>${hist.map(h => `
             <tr>
               <td>${esc(fmtDateShort(h.datum))}</td>
               <td>${esc(h.tipus || '-')}</td>
               <td class="n">${h.cserekori_index !== '' ? fmtNum(h.cserekori_index, m.mertekegyseg) : ''}</td>
               <td class="n">${h.cserekori_valos !== '' ? fmtNum(h.cserekori_valos, m.mertekegyseg) : ''}</td>
               <td class="n">${fmtNum(h.ciklus, m.mertekegyseg)}</td>
             </tr>`).join('')}
           </tbody>
         </table></div>`
      : (m.utolso_olajcsere ? `<div class="muted" style="font-size:11px">Legutóbbi rögzített csere a törzsből: <b>${esc(m.utolso_olajcsere)}</b></div>` : '');
  }

  dlg.showModal();
};

function updateOilPreview() {
  const id = $('#oil-machine-id')?.value;
  const m = STATE.gepek.find(x => x.id === id);
  if (!m) return;
  const c = numOrNull($('#oil-cycle')?.value) || 0;
  const idx = numOrNull($('#oil-indexed-val')?.value);
  const act = numOrNull($('#oil-actual-val')?.value);
  const base = m.aktiv_forras === 'valos' ? (act ?? idx) : (idx ?? act);
  const prev = $('#oil-next-preview');
  if (prev) prev.value = base !== null ? `${fmtNum(base + c, m.mertekegyseg)} ${m.mertekegyseg}` : '';
}

async function submitOilChange() {
  const id = $('#oil-machine-id').value;
  const m = STATE.gepek.find(x => x.id === id);
  if (!m) return;

  const oilIndexedVal = numOrNull($('#oil-indexed-val').value);
  const oilActualVal = numOrNull($('#oil-actual-val').value);
  if (oilIndexedVal === null && oilActualVal === null) {
    toast('Add meg legalább a cserekori index vagy a cserekori valós értéket!');
    return;
  }

  const res = await apiPost({
    action: 'recordOilChange',
    id: m.id,
    nev: m.nev,
    oilDate: $('#oil-date').value,
    oilType: $('#oil-type').value.trim() || 'Motorolaj + szűrők',
    oilIndexedVal,
    oilActualVal,
    cycle: numOrNull($('#oil-cycle').value) || m.ciklus,
    note: $('#oil-note').value.trim()
  });

  if (res && res.ok) {
    $('#dlg-oil')?.close();
    toast(`${m.nev}: olajcsere rögzítve!`);
    await loadData(false, false);
  } else {
    toast('Hiba a mentésnél: ' + ((res && res.error) || 'ismeretlen hiba'));
  }
}

window.applyFuelPreset = function(preset) {
  const now = new Date();
  STATE.fuelPreset = preset;
  if (preset === 'ALL') { STATE.fuelFrom = ''; STATE.fuelTo = ''; }
  else if (preset === 'TODAY') { const s = toLocalIsoDate(now); STATE.fuelFrom = s; STATE.fuelTo = s; }
  else if (preset === 'YESTERDAY') { const s = toLocalIsoDate(new Date(now.getTime() - 86400000)); STATE.fuelFrom = s; STATE.fuelTo = s; }
  else if (preset === 'LAST_7') { STATE.fuelFrom = toLocalIsoDate(new Date(now.getTime() - 6 * 86400000)); STATE.fuelTo = toLocalIsoDate(now); }
  else if (preset === 'LAST_30') { STATE.fuelFrom = toLocalIsoDate(new Date(now.getTime() - 29 * 86400000)); STATE.fuelTo = toLocalIsoDate(now); }
  else if (preset === 'THIS_MONTH') { STATE.fuelFrom = toLocalIsoDate(new Date(now.getFullYear(), now.getMonth(), 1)); STATE.fuelTo = toLocalIsoDate(now); }
  else if (preset === 'PREV_MONTH') {
    STATE.fuelFrom = toLocalIsoDate(new Date(now.getFullYear(), now.getMonth() - 1, 1));
    STATE.fuelTo = toLocalIsoDate(new Date(now.getFullYear(), now.getMonth(), 0));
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
    const isPrivate = String(r.gep_nev || '').trim().toLowerCase() === 'magán' || /magán tankolás/i.test(String(r.megjegyzes || ''));
    return { ...r, _machine: m, _date: dateStr, _unit: unit, _work: work, _liter: liter, _specific: specific, _isPrivate: isPrivate };
  });

  const filtered = enrichedRows.filter(r => {
    if (STATE.fuelMachineFilter !== 'ALL' && String(r.gep_id) !== STATE.fuelMachineFilter && String(r.gep_nev) !== STATE.fuelMachineFilter) return false;
    if (STATE.fuelFrom && (!r._date || r._date < STATE.fuelFrom)) return false;
    if (STATE.fuelTo && (!r._date || r._date > STATE.fuelTo)) return false;
    return true;
  });

  const daysCount = countInclusiveDays(STATE.fuelFrom, STATE.fuelTo, filtered.map(r => r._date));
  const assignedL = filtered.filter(r => !r._isPrivate && r._machine).reduce((s, r) => s + r._liter, 0);
  const privateL = filtered.filter(r => r._isPrivate).reduce((s, r) => s + r._liter, 0);
  const unassignedL = filtered.filter(r => !r._isPrivate && !r._machine).reduce((s, r) => s + r._liter, 0);
  const totL = assignedL + privateL + unassignedL;

  const presets = [
    ['TODAY', 'Ma'], ['YESTERDAY', 'Tegnap'], ['LAST_7', '7 nap'],
    ['LAST_30', '30 nap'], ['THIS_MONTH', 'Akt. hónap'], ['PREV_MONTH', 'Előző hónap'], ['ALL', 'Összes']
  ];

  main.innerHTML = `
    <div class="card">
      <div class="card-h">
        <h3>⛽ Üzemanyag &amp; Kúti mérleg (${daysCount} napos időszak)</h3>
        <div class="ctl-bar">
          ${presets.map(([code, lbl]) => `<button class="btn sm ${STATE.fuelPreset === code ? 'primary' : ''}" onclick="applyFuelPreset('${code}')">${esc(lbl)}</button>`).join('')}
        </div>
      </div>

      <div class="ctl-bar" style="margin-bottom:12px">
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted)">
          -tól: <input type="date" id="fuel-from" class="inp" value="${esc(STATE.fuelFrom)}">
        </label>
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted)">
          -ig: <input type="date" id="fuel-to" class="inp" value="${esc(STATE.fuelTo)}">
        </label>
        <select id="fuel-machine" class="sel">
          <option value="ALL">Minden gép (történelmi is)</option>
          ${sortedMachines.map(g => `<option value="${esc(g.id)}" ${STATE.fuelMachineFilter === g.id ? 'selected' : ''}>${esc(g.nev)}${g.allapot === 'hatterben' ? ' [háttérben]' : ''}</option>`).join('')}
        </select>
        <span class="muted" style="font-size:11.5px">💡 Új WBT-fájlt a Drive <code>Banya_Tankolasok</code> mappába téve a <b>Frissítés</b> gomb beolvassa.</span>
      </div>

      <div class="kpis" style="margin-bottom:14px">
        <div class="kpi good">
          <div class="lbl">Gépre könyvelt</div>
          <div class="val">${assignedL.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} l</div>
          <div class="sub">Napi átlag: ${(assignedL / daysCount).toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} l/nap</div>
        </div>
        <div class="kpi">
          <div class="lbl">Magán tankolás</div>
          <div class="val">${privateL.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} l</div>
          <div class="sub">Külön kezelve</div>
        </div>
        <div class="kpi warn">
          <div class="lbl">Egyeztetésre vár / párosítatlan</div>
          <div class="val">${unassignedL.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} l</div>
          <div class="sub">Kúti összesen: ${totL.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} l</div>
        </div>
      </div>

      <div class="tw">
        <table>
          <thead><tr><th>Dátum / Hónap</th><th>Gép</th><th class="n">Munkamennyiség</th><th class="n">Üzemanyag (liter)</th><th class="n">Fajlagos</th><th>Megjegyzés</th></tr></thead>
          <tbody>
            ${filtered.length ? filtered.slice().reverse().slice(0, 400).map(r => `
              <tr>
                <td>${esc(r._date || r.honap)}</td>
                <td><b>${esc(r.gep_nev)}</b>${r._machine && r._machine.allapot === 'hatterben' ? ' <span class="pill muted-pill">háttérben</span>' : ''}</td>
                <td class="n">${r._work > 0 ? (fmtNum(r._work, r._unit) + ' ' + esc(r._unit)) : ''}</td>
                <td class="n">${r._liter.toLocaleString('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} l</td>
                <td class="n">${r._specific != null ? `<b>${r._specific.toLocaleString('hu-HU', { minimumFractionDigits: r._unit === 'km' ? 2 : 1, maximumFractionDigits: 2 })} l/${esc(r._unit)}</b>` : ''}</td>
                <td class="muted">${esc(r.megjegyzes || '-')}</td>
              </tr>`).join('') : `<tr><td colspan="6" class="muted" style="text-align:center;padding:16px">Nincs bejegyzés a megadott időszakban.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  $('#fuel-from')?.addEventListener('change', e => { STATE.fuelFrom = e.target.value; STATE.fuelPreset = 'CUSTOM'; render(); });
  $('#fuel-to')?.addEventListener('change', e => { STATE.fuelTo = e.target.value; STATE.fuelPreset = 'CUSTOM'; render(); });
  $('#fuel-machine')?.addEventListener('change', e => { STATE.fuelMachineFilter = e.target.value; render(); });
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
          <thead><tr><th>Dátum</th><th>Gép</th><th>Cikkszám</th><th>Megnevezés</th><th class="n">Mennyiség</th><th class="n">Nettó érték</th></tr></thead>
          <tbody>
            ${rows.length ? rows.slice().reverse().map(r => `
              <tr>
                <td>${esc(r.datum)}</td>
                <td><b>${esc(r.gep_nev)}</b></td>
                <td class="muted">${esc(r.cikkszam || '-')}</td>
                <td>${esc(r.megnevezes)}</td>
                <td class="n">${Number(r.mennyiseg || 0).toLocaleString('hu-HU')} ${esc(r.me || '')}</td>
                <td class="n"><b>${fmtFt(r.netto_ft)}</b></td>
              </tr>`).join('') : `<tr><td colspan="6" class="muted" style="text-align:center;padding:20px">Még nincs adat a Raktar_fogyasok munkalapon.</td></tr>`}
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
  else if (STATE.tab === 'geplista') renderMachineList(main);
  else if (STATE.tab === 'korrekciok') renderCorrections(main);
  else if (STATE.tab === 'fogyasztas') renderFuel(main);
  else if (STATE.tab === 'raktar') renderWarehouse(main);
}

async function saveMachineEditor() {
  const selId = $('#ed-select').value;
  const nev = $('#ed-nev').value.trim();
  if (!nev) { toast('Add meg a gép nevét!'); return; }
  const existing = selId ? STATE.gepek.find(g => g.id === selId) : null;
  const unit = $('#ed-unit').value;
  const isKm = unit.toLowerCase() === 'km';
  const idxVal = numOrNull($('#ed-idx').value);
  const valosVal = numOrNull($('#ed-valos').value);
  const nextVal = numOrNull($('#ed-next').value);

  const machine = {
    id: existing ? existing.id : 'g_' + Date.now(),
    nev,
    kategoria: $('#ed-kat').value.trim(),
    telephely: $('#ed-site').value.trim(),
    mertekegyseg: unit,
    allapot: existing ? existing.allapot : 'aktiv',
    indexelt_allas: idxVal !== null ? idxVal : '',
    valos_allas: valosVal !== null ? valosVal : '',
    olajcsere_tipus: $('#ed-oil-type').value.trim() || 'Motorolaj + szűrők',
    kovetkezo_szerviz: nextVal !== null ? nextVal : '',
    ciklus: numOrNull($('#ed-cyc').value) || (isKm ? 15000 : 500),
    sarga_kuszob: numOrNull($('#ed-yel').value) ?? (isKm ? 5000 : 100),
    piros_kuszob: numOrNull($('#ed-red').value) ?? (isKm ? 1000 : 50),
    megjegyzes: existing ? existing.megjegyzes : '',
    kiemelt: existing ? existing.kiemelt : false
  };

  const res = await apiPost({ action: 'updateMachine', machine });
  if (res && res.ok) { toast('Gép adatai mentve!'); await loadData(false, false); }
  else toast('Hiba: ' + ((res && res.error) || 'mentési hiba'));
}

window.saveComment = async function(id) {
  const m = STATE.gepek.find(x => x.id === id);
  const inp = $(`#cmt-${id}`);
  if (!m || !inp) return;
  const prev = m.megjegyzes;
  m.megjegyzes = inp.value;
  const res = await apiPost({ action: 'updateMachine', machine: { id: m.id, nev: m.nev, megjegyzes: m.megjegyzes } });
  if (res && res.ok) toast('Megjegyzés mentve!');
  else { m.megjegyzes = prev; inp.value = prev; toast('Mentési hiba!'); }
};

window.togglePin = async function(id, checked) {
  const m = STATE.gepek.find(x => x.id === id);
  if (!m) return;
  m.kiemelt = checked;
  if (checked) STATE.watchedIds.add(String(id));
  else STATE.watchedIds.delete(String(id));
  saveWatchedSet(STATE.watchedIds);
  render();
  await apiPost({ action: 'updateMachine', machine: { id: m.id, nev: m.nev, kiemelt: checked } });
  toast(checked ? 'Gép hozzáadva a figyelt listához!' : 'Gép levéve a figyelt listáról');
};

function initEvents() {
  $('#site-filter')?.addEventListener('change', e => { STATE.site = e.target.value; render(); });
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

  $('#oil-indexed-val')?.addEventListener('input', updateOilPreview);
  $('#oil-actual-val')?.addEventListener('input', updateOilPreview);
  $('#oil-cycle')?.addEventListener('input', updateOilPreview);
  $('#btn-save-oil')?.addEventListener('click', submitOilChange);

  $('#exp-include-warn')?.addEventListener('change', renderExportPreview);
  $('#btn-exp-pdf')?.addEventListener('click', exportCriticalPdf);
  $('#btn-exp-png')?.addEventListener('click', exportCriticalPng);
  $('#btn-exp-mailto')?.addEventListener('click', exportCriticalMailto);
  $('#btn-exp-copy')?.addEventListener('click', copyCriticalEmailText);

  $('#btn-arch-confirm')?.addEventListener('click', confirmArchiveMachine);
}

initEvents();
loadData(false, false);
