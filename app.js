'use strict';

const DEFAULT_API_URL = 'https://script.google.com/macros/s/AKfycbw8xs-ORxj1NuhASJYfMnzYG2a6X4y0-z6zUJzP2qCrkEYOBYZjHcBYpADRpqsOOlw8HA/exec';
const LS_URL_KEY = 'mpk_flotta_api_url';
const LS_CACHE_KEY = 'mpk_flotta_cache_v1';
const LS_ITRACK_USER = 'mpk_itrack_user';
const GPS_OFFLINE_DAYS = 3;

const TABS = [
  ['attekintes', 'Áttekintés & Riasztások'],
  ['gepek', 'Géppark & Szerviz'],
  ['fogyasztas', 'Üzemanyag & Fogyasztás'],
  ['raktar', 'Raktári fogyások']
];

const STATE = {
  tab: 'gepek',
  site: 'ALL',
  q: '',
  statusFilter: 'ALL',
  apiUrl: localStorage.getItem(LS_URL_KEY) || DEFAULT_API_URL,
  updatedAt: '',
  gepek: [],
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
  el._t = setTimeout(() => { el.style.display = 'none'; }, 2800);
}

function fmtNum(val, unit) {
  const isKm = String(unit || '').toLowerCase() === 'km';
  return Number(val || 0).toLocaleString('hu-HU', {
    minimumFractionDigits: isKm ? 0 : 1,
    maximumFractionDigits: isKm ? 0 : 1
  });
}

function fmtFuel(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '-';
  return n.toLocaleString('hu-HU', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1
  }) + ' l';
}

function fmtFt(val) {
  return Math.round(Number(val || 0)).toLocaleString('hu-HU') + ' Ft';
}

function gpsOfflineDays(utolsoGps) {
  if (!utolsoGps) return 0;
  const d = new Date(utolsoGps);
  if (isNaN(d.getTime())) return 0;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
}

function normalizeMachine(r) {
  const cur = Number(r.aktualis_allas) || 0;
  const cycle = Number(r.ciklus) || 500;
  const rawNext = Number(r.kovetkezo_szerviz);
  const next = Number.isFinite(rawNext) && rawNext > 0 ? rawNext : (cur + cycle);
  const isKm = String(r.mertekegyseg || '').toLowerCase() === 'km';
  return {
    id: String(r.id || ''),
    nev: String(r.nev || ''),
    telephely: String(r.telephely || ''),
    mertekegyseg: String(r.mertekegyseg || 'üó'),
    aktualis_allas: cur,
    kovetkezo_szerviz: next,
    ciklus: cycle,
    sarga_kuszob: Number(r.sarga_kuszob) || (isKm ? 5000 : 50),
    piros_kuszob: Number(r.piros_kuszob) || (isKm ? 1000 : 10),
    itrack_id: String(r.itrack_id || ''),
    megjegyzes: String(r.megjegyzes || ''),
    utolso_gps: r.utolso_gps ? String(r.utolso_gps) : '',
    uzemanyag_szint: r.uzemanyag_szint !== '' && r.uzemanyag_szint != null && Number.isFinite(Number(r.uzemanyag_szint))
      ? Number(r.uzemanyag_szint)
      : null,
    fogyasztas_trend: r.fogyasztas_trend !== '' && r.fogyasztas_trend != null && Number.isFinite(Number(r.fogyasztas_trend))
      ? Number(r.fogyasztas_trend)
      : null,
    kiemelt: r.kiemelt === true || String(r.kiemelt).toUpperCase() === 'TRUE',
    ora_forras: String(r.ora_forras || ''),
    szerviz_allapot: String(r.szerviz_allapot || '')
  };
}

function hasValidServiceLimit(m) {
  if (m.szerviz_allapot === 'Szervizhatár ellenőrzendő') return false;
  if (!(m.kovetkezo_szerviz > 0)) return false;
  if (m.aktualis_allas > 0 && m.kovetkezo_szerviz <= m.aktualis_allas) return false;
  return true;
}

function enrichMachines(list) {
  return list.map(m => {
    const validLimit = hasValidServiceLimit(m);
    const remaining = validLimit ? (m.kovetkezo_szerviz - m.aktualis_allas) : null;
    const offlineDays = gpsOfflineDays(m.utolso_gps);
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

    return { ...m, validLimit, remaining, offlineDays, level, sortKey };
  }).sort((a, b) => {
    if (a.sortKey !== b.sortKey) return a.sortKey - b.sortKey;
    if (a.remaining != null && b.remaining != null) return a.remaining - b.remaining;
    return a.nev.localeCompare(b.nev, 'hu');
  });
}

function filteredMachines() {
  const all = enrichMachines(STATE.gepek);
  return all.filter(m => {
    if (STATE.site !== 'ALL' && m.telephely !== STATE.site) return false;
    if (STATE.statusFilter === 'URGENT' && (!m.validLimit || m.remaining > m.sarga_kuszob)) return false;
    if (STATE.statusFilter === 'CHECK' && m.validLimit) return false;
    if (STATE.statusFilter === 'GPS' && m.offlineDays < GPS_OFFLINE_DAYS) return false;
    if (STATE.statusFilter === 'PINNED' && !m.kiemelt) return false;
    if (STATE.q) {
      const q = STATE.q.toLowerCase();
      if (!(m.nev.toLowerCase().includes(q) || m.megjegyzes.toLowerCase().includes(q) || m.telephely.toLowerCase().includes(q) || m.ora_forras.toLowerCase().includes(q))) {
        return false;
      }
    }
    return true;
  });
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
  if (statusEl) statusEl.textContent = triggerSync ? 'Élő szinkronizálás…' : 'Adatok betöltése…';
  try {
    const data = await apiGet(triggerSync ? 'action=sync' : '');
    if (!data.ok) throw new Error(data.error || 'Szerverhiba');
    STATE.gepek = (data.gepek || []).map(normalizeMachine);
    STATE.fogyasztasok = data.fogyasztasok || [];
    STATE.raktar = data.raktar || [];
    STATE.updatedAt = data.updatedAt || '';
    localStorage.setItem(LS_CACHE_KEY, JSON.stringify({
      gepek: STATE.gepek,
      fogyasztasok: STATE.fogyasztasok,
      raktar: STATE.raktar,
      updatedAt: STATE.updatedAt
    }));
    syncSiteOptions();
    if (statusEl) statusEl.textContent = `Banya_Flotta_DB · Frissítve: ${STATE.updatedAt || 'most'}`;
    if (showNotify) toast('Adatok frissítve!');
  } catch (err) {
    const rawCache = localStorage.getItem(LS_CACHE_KEY);
    if (rawCache) {
      const c = JSON.parse(rawCache);
      STATE.gepek = (c.gepek || []).map(normalizeMachine);
      STATE.fogyasztasok = c.fogyasztasok || [];
      STATE.raktar = c.raktar || [];
      STATE.updatedAt = c.updatedAt || '';
      syncSiteOptions();
    }
    if (statusEl) statusEl.textContent = `Offline / Hiba: ${err.message}`;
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
        <div class="lbl">Géppark (${esc(STATE.site === 'ALL' ? 'Összes' : STATE.site)})</div>
        <div class="val">${siteAll.length} db</div>
        <div class="sub">Szervizhatár ellenőrzendő: ${checkList.length} db</div>
      </div>
      <div class="kpi crit">
        <div class="lbl">🔴 Piros szervizriasztás</div>
        <div class="val">${redList.length} db</div>
        <div class="sub">Érvényes határ alatt</div>
      </div>
      <div class="kpi warn">
        <div class="lbl">🟡 Sárga figyelmeztetés</div>
        <div class="val">${yellowList.length} db</div>
        <div class="sub">Érvényes határ alatt</div>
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
          <h3>🚨 Kritikus szervizigények (Sárga és Piros riasztási szintek)</h3>
          <span class="muted">${urgentList.length} gép igényel figyelmet</span>
        </div>
        <div class="tw">
          <table>
            <thead>
              <tr>
                <th>Szint</th>
                <th>Gép / Rendszám</th>
                <th>Telephely</th>
                <th class="n">Aktuális</th>
                <th class="n">Köv. szerviz</th>
                <th class="n">Hátralévő</th>
                <th>Megjegyzés</th>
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
                    <td class="muted">${esc(m.telephely || '-')}</td>
                    <td class="n">${fmtNum(m.aktualis_allas, m.mertekegyseg)} ${esc(m.mertekegyseg)}</td>
                    <td class="n">${fmtNum(m.kovetkezo_szerviz, m.mertekegyseg)} ${esc(m.mertekegyseg)}</td>
                    <td class="n" style="color:${isRed ? 'var(--crit)' : 'var(--warn)'};font-weight:700">${fmtNum(m.remaining, m.mertekegyseg)} ${esc(m.mertekegyseg)}</td>
                    <td>${esc(m.megjegyzes || '-')}</td>
                    <td><button class="btn sm" onclick="resetService('${esc(m.id)}')">✓ Szerviz kész</button></td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : `<div class="card"><span class="pill good">RENDBEN</span> Nincs érvényes sárga vagy piros szervizriasztás a kiválasztott telephelyen.</div>`}

    ${gpsList.length ? `
      <div class="card">
        <div class="card-h">
          <h3>📡 GPS / Adatkapcsolati hibák (3+ napja stagnáló adatok)</h3>
          <span class="muted">${gpsList.length} gépnél nem frissül az adat</span>
        </div>
        <div class="tw">
          <table>
            <thead>
              <tr>
                <th>Állapot</th>
                <th>Gép / Rendszám</th>
                <th>Telephely</th>
                <th>Utolsó GPS jel</th>
                <th class="n">Utolsó állás</th>
                <th>Megjegyzés</th>
              </tr>
            </thead>
            <tbody>
              ${gpsList.map(m => `
                <tr>
                  <td><span class="pill warn">${m.offlineDays} napja nincs jel</span></td>
                  <td><b>${esc(m.nev)}</b></td>
                  <td class="muted">${esc(m.telephely || '-')}</td>
                  <td>${esc(m.utolso_gps || 'Nincs dátum')}</td>
                  <td class="n">${fmtNum(m.aktualis_allas, m.mertekegyseg)} ${esc(m.mertekegyseg)}</td>
                  <td>${esc(m.megjegyzes || '-')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : ''}
  `;
}

function renderFleet(main) {
  const rows = filteredMachines();
  main.innerHTML = `
    <div class="card">
      <div class="card-h">
        <h3>📊 Teljes géppark állapot és karbantartás</h3>
        <div class="ctl-bar">
          <input type="search" id="fleet-q" class="inp" placeholder="Keresés névre, forrásra…" value="${esc(STATE.q)}">
          <select id="fleet-st" class="sel">
            <option value="ALL" ${STATE.statusFilter === 'ALL' ? 'selected' : ''}>Minden állapot</option>
            <option value="URGENT" ${STATE.statusFilter === 'URGENT' ? 'selected' : ''}>Piros / Sárga riasztás</option>
            <option value="CHECK" ${STATE.statusFilter === 'CHECK' ? 'selected' : ''}>Szervizhatár ellenőrzendő</option>
            <option value="GPS" ${STATE.statusFilter === 'GPS' ? 'selected' : ''}>GPS stagnálás (3+ nap)</option>
            <option value="PINNED" ${STATE.statusFilter === 'PINNED' ? 'selected' : ''}>Kiemelt gépek</option>
          </select>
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
          <label>Telephely
            <select id="ed-site" class="sel">
              <option value="Polgárdi-Kőszárhegy">Polgárdi-Kőszárhegy</option>
              <option value="Csúcsos-hegy">Csúcsos-hegy</option>
            </select>
          </label>
          <label>Mértékegység
            <select id="ed-unit" class="sel">
              <option value="üó">üó</option>
              <option value="km">km</option>
            </select>
          </label>
          <label>Aktuális állás <input type="number" step="0.1" id="ed-cur" class="inp"></label>
          <label>Következő szerviz <input type="number" step="0.1" id="ed-next" class="inp"></label>
          <label>Szerviz ciklus <input type="number" id="ed-cyc" class="inp" value="500"></label>
          <label>Sárga küszöb (&lt;=) <input type="number" id="ed-yel" class="inp" value="50"></label>
          <label>Piros küszöb (&lt;=) <input type="number" id="ed-red" class="inp" value="10"></label>
          <label>iTrack ID (opcionális) <input type="text" id="ed-itrack" class="inp"></label>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button class="btn" id="btn-ed-cancel">Mégse</button>
          <button class="btn primary" id="btn-ed-save">Mentés a táblázatba</button>
        </div>
      </div>

      <div class="tw">
        <table>
          <thead>
            <tr>
              <th>Állapot</th>
              <th>Gép / Rendszám</th>
              <th>Telephely</th>
              <th class="n">Aktuális</th>
              <th class="n">Köv. szerviz</th>
              <th class="n">Hátralévő</th>
              <th class="n">Tankszint / Trend</th>
              <th>Megjegyzés</th>
              <th>Szerviz</th>
              <th>Kiemel</th>
            </tr>
          </thead>
          <tbody>
            ${rows.length ? rows.map(m => {
              let badge = '<span class="pill good">OK</span>';
              if (m.level === 'pinned') badge = '<span class="pill warn">KIEMELT</span>';
              else if (!m.validLimit) badge = '<span class="pill warn">Szervizhatár ellenőrzendő</span>';
              else if (m.level === 'crit') badge = '<span class="pill crit">PIROS</span>';
              else if (m.level === 'warn') badge = '<span class="pill warn">SÁRGA</span>';
              else if (m.level === 'gps') badge = `<span class="pill warn">GPS ${m.offlineDays}n</span>`;

              const fuelParts = [];
              if (m.uzemanyag_szint != null) fuelParts.push(fmtFuel(m.uzemanyag_szint));
              if (m.fogyasztas_trend != null && m.fogyasztas_trend !== 0) {
                const tr = Number(m.fogyasztas_trend).toFixed(1);
                const col = m.fogyasztas_trend > 10 ? 'var(--crit)' : m.fogyasztas_trend > 5 ? 'var(--warn)' : m.fogyasztas_trend < -5 ? 'var(--good)' : 'var(--muted)';
                fuelParts.push(`<span style="color:${col};font-weight:700">${m.fogyasztas_trend > 0 ? '+' : ''}${tr}%</span>`);
              }

              const remHtml = !m.validLimit
                ? '<span class="muted">Szervizhatár ellenőrzendő</span>'
                : `<span style="font-weight:700;color:${m.level === 'crit' ? 'var(--crit)' : m.level === 'warn' ? 'var(--warn)' : 'var(--ink)'}">${fmtNum(m.remaining, m.mertekegyseg)} ${esc(m.mertekegyseg)}</span>`;

              return `
                <tr>
                  <td>${badge}</td>
                  <td>
                    <b>${esc(m.nev)}</b>
                    ${m.ora_forras ? `<div class="muted" style="font-size:11px">${esc(m.ora_forras)}</div>` : ''}
                  </td>
                  <td class="muted">${esc(m.telephely || '-')}</td>
                  <td class="n">${fmtNum(m.aktualis_allas, m.mertekegyseg)} ${esc(m.mertekegyseg)}</td>
                  <td class="n muted">${m.validLimit ? (fmtNum(m.kovetkezo_szerviz, m.mertekegyseg) + ' ' + esc(m.mertekegyseg)) : 'Ellenőrzendő'}</td>
                  <td class="n">${remHtml}</td>
                  <td class="n">${fuelParts.length ? fuelParts.join(' · ') : '<span class="muted">-</span>'}</td>
                  <td>
                    <div style="display:flex;gap:6px">
                      <input type="text" class="inp" id="cmt-${esc(m.id)}" value="${esc(m.megjegyzes)}" style="padding:4px 8px;min-width:170px" onkeydown="if(event.key==='Enter') saveComment('${esc(m.id)}')">
                      <button class="btn sm" onclick="saveComment('${esc(m.id)}')">💾</button>
                    </div>
                  </td>
                  <td><button class="btn sm" onclick="resetService('${esc(m.id)}')">✓ Kész</button></td>
                  <td style="text-align:center"><input type="checkbox" ${m.kiemelt ? 'checked' : ''} onchange="togglePin('${esc(m.id)}', this.checked)"></td>
                </tr>
              `;
            }).join('') : `<tr><td colspan="10" class="muted" style="text-align:center;padding:20px">Nincs találat.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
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
      $('#ed-next').value = '';
      $('#ed-cyc').value = 500;
      $('#ed-yel').value = 50;
      $('#ed-red').value = 10;
      $('#ed-itrack').value = '';
      return;
    }
    $('#ed-nev').value = g.nev;
    $('#ed-site').value = g.telephely || 'Polgárdi-Kőszárhegy';
    $('#ed-unit').value = g.mertekegyseg;
    $('#ed-cur').value = g.aktualis_allas;
    $('#ed-next').value = g.kovetkezo_szerviz;
    $('#ed-cyc').value = g.ciklus;
    $('#ed-yel').value = g.sarga_kuszob;
    $('#ed-red').value = g.piros_kuszob;
    $('#ed-itrack').value = g.itrack_id;
  });
  $('#btn-ed-save')?.addEventListener('click', saveMachineEditor);
}

function renderFuel(main) {
  const rows = STATE.fogyasztasok;
  const totL = rows.reduce((s, r) => s + (Number(r.liter) || 0), 0);
  main.innerHTML = `
    <div class="kpis">
      <div class="kpi">
        <div class="lbl">Rögzített üzemanyag</div>
        <div class="val">${Math.round(totL).toLocaleString('hu-HU')} l</div>
        <div class="sub">${rows.length} bejegyzés a Fogyasztasok lapon</div>
      </div>
    </div>
    <div class="card">
      <div class="card-h"><h3>⛽ Üzemanyag- és teljesítménynapló</h3></div>
      <div class="tw">
        <table>
          <thead>
            <tr>
              <th>Hónap</th>
              <th>Gép</th>
              <th class="n">Munkamennyiség (üó / km)</th>
              <th class="n">Üzemanyag (liter)</th>
              <th>Megjegyzés</th>
            </tr>
          </thead>
          <tbody>
            ${rows.length ? rows.slice().reverse().map(r => `
              <tr>
                <td>${esc(r.honap)}</td>
                <td><b>${esc(r.gep_nev)}</b></td>
                <td class="n">${Number(r.munkamennyiseg || 0).toLocaleString('hu-HU')}</td>
                <td class="n">${Number(r.liter || 0).toLocaleString('hu-HU')} l</td>
                <td class="muted">${esc(r.megjegyzes || '-')}</td>
              </tr>
            `).join('') : `<tr><td colspan="5" class="muted" style="text-align:center;padding:20px">Még nincs adat a Fogyasztasok munkalapon.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;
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
  const nextInp = Number($('#ed-next').value);
  const kovetkezo = Number.isFinite(nextInp) && nextInp > 0 ? nextInp : (existing ? existing.kovetkezo_szerviz : (cur + cyc));
  const machine = {
    id: existing ? existing.id : 'g_' + Date.now(),
    nev,
    telephely: $('#ed-site').value,
    mertekegyseg: $('#ed-unit').value,
    aktualis_allas: cur,
    ciklus: cyc,
    kovetkezo_szerviz: kovetkezo,
    sarga_kuszob: Number($('#ed-yel').value) || 50,
    piros_kuszob: Number($('#ed-red').value) || 10,
    itrack_id: $('#ed-itrack').value.trim(),
    megjegyzes: existing ? existing.megjegyzes : '',
    kiemelt: existing ? existing.kiemelt : false
  };
  if (existing) Object.assign(existing, normalizeMachine(machine));
  else STATE.gepek.push(normalizeMachine(machine));
  render();
  const res = await apiPost({ action: 'updateMachine', machine });
  toast(res.ok ? 'Gép mentve a Google Táblázatba!' : 'Hiba: ' + res.error);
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

window.resetService = async function(id) {
  const m = STATE.gepek.find(x => x.id === id);
  if (!m) return;
  m.kovetkezo_szerviz = m.aktualis_allas + m.ciklus;
  render();
  const res = await apiPost({ action: 'resetService', id: m.id, newReading: m.aktualis_allas });
  toast(res.ok ? `${m.nev}: következő szerviz ${fmtNum(m.kovetkezo_szerviz, m.mertekegyseg)} ${m.mertekegyseg}` : 'Szerviz hiba');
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
    $('#itrack-user').value = localStorage.getItem(LS_ITRACK_USER) || 'turcsimatyas';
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

  $('#btn-sync-itrack')?.addEventListener('click', async () => {
    const user = $('#itrack-user').value.trim();
    const pass = $('#itrack-pass').value;
    if (user) localStorage.setItem(LS_ITRACK_USER, user);
    toast('iTrack szinkronizálás folyamatban…');
    try {
      const res = await apiPost({ action: 'syncItrack', username: user, password: pass });
      if (!res.ok) throw new Error(res.error || 'Sikertelen szinkron');
      dlg?.close();
      await loadData(false, false);
      toast(`iTrack kész! ${res.updated || 0} gép frissítve.`);
    } catch (err) {
      toast('iTrack hiba: ' + err.message);
    }
  });
}

initEvents();
loadData(false, false);
