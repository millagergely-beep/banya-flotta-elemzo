'use strict';

const $ = (s, r = document) => r.querySelector(s);
const nf0 = new Intl.NumberFormat('hu-HU', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const DEFAULT_GAS_URL = 'https://script.google.com/macros/s/AKfycbwS9BE75mSRjNw13xsOfIbxLo03nPbQoKD8zLEEdxvuC1ahwXkzGOTHwWPSMuJJg4GPlQ/exec';
const LS_URL = 'mpk_flotta_gas_url';
let API_URL = localStorage.getItem(LS_URL) || DEFAULT_GAS_URL;

let DB = { gepek: [], fogyasztasok: [], raktar: [], updatedAt: '' };
const STATE = { site: 'ALL', fuelPrice: 560, q: '' };

const TABS = [
  ['attekintes', 'Áttekintés'],
  ['karbantartas', 'Karbantartási ciklusok'],
  ['fogyasztas', 'Fogyasztások'],
  ['raktar', 'Raktár fogyások']
];
const VIEWS = {};

function toast(msg, isErr = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.style.background = isErr ? 'var(--crit)' : 'var(--accent)';
  el.style.display = 'block';
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.style.display = 'none'; }, 3500);
}

function currentTab() {
  const h = location.hash.replace(/^#/, '');
  return VIEWS[h] ? h : 'attekintes';
}

function renderTabs() {
  const act = currentTab();
  $('#tabs').replaceChildren(...TABS.map(([id, label]) => {
    const a = document.createElement('a');
    a.href = '#' + id;
    a.textContent = label;
    if (id === act) a.setAttribute('aria-current', 'page');
    return a;
  }));
}

function filteredMachines() {
  return DB.gepek.filter(m => STATE.site === 'ALL' || String(m.telephely) === STATE.site);
}

function machineStatus(m) {
  const cur = Number(m.aktualis_allas || 0);
  const next = Number(m.kovetkezo_szerviz || 0);
  const rem = next - cur;
  const crit = Number(m.critThreshold || m.piros_kuszob || 15);
  const warn = Number(m.warnThreshold || m.sarga_kuszob || 50);
  if (rem <= crit) return { rem, level: 'crit', label: 'Kritikus' };
  if (rem <= warn) return { rem, level: 'warn', label: 'Közelgő' };
  return { rem, level: 'good', label: 'Rendben' };
}

async function apiGet() {
  if (!API_URL) {
    $('#status-line').textContent = 'Nincs beállítva Google Sheets URL';
    renderView();
    return;
  }
  $('#status-line').textContent = 'Adatok betöltése a Google Sheetsből…';
  try {
    const r = await fetch(API_URL + '?action=all');
    const data = await r.json();
    if (!data.ok) throw new Error(data.error || 'Ismeretlen hiba');
    DB = data;
    $('#status-line').textContent = `Élő Google Sheets · Frissítve: ${DB.updatedAt} · ${DB.gepek.length} gép`;
    renderView();
  } catch (e) {
    $('#status-line').textContent = 'Kapcsolódási hiba';
    toast('Hiba: ' + e.message, true);
  }
}

async function apiPost(payload) {
  if (!API_URL) { toast('Előbb add meg a Google Apps Script URL-t!', true); return null; }
  const r = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload)
  });
  return await r.json();
}

/* ==================== 1. ÁTTEKINTÉS ==================== */
VIEWS.attekintes = (main) => {
  const gepek = filteredMachines();
  const allowedIds = new Set(gepek.map(g => String(g.id)));
  const fogy = DB.fogyasztasok.filter(f => STATE.site === 'ALL' || allowedIds.has(String(f.gep_id)));
  const raktar = DB.raktar.filter(r => STATE.site === 'ALL' || allowedIds.has(String(r.gep_id)));

  const statuses = gepek.map(m => ({ m, st: machineStatus(m) }));
  const critList = statuses.filter(x => x.st.level === 'crit');
  const warnList = statuses.filter(x => x.st.level === 'warn');

  const totalL = fogy.reduce((s, r) => s + Number(r.liter || 0), 0);
  const totalWhFt = raktar.reduce((s, r) => s + Number(r.netto_ft || 0), 0);

  main.innerHTML = `
    <div class="kpis">
      <div class="kpi ${critList.length ? 'crit' : 'good'}">
        <div class="lbl">Kritikus szervizigény</div>
        <div class="val">${critList.length} gép</div>
        <div class="sub">+ ${warnList.length} gép sárga figyelmeztetéssel</div>
      </div>
      <div class="kpi">
        <div class="lbl">Összes gázolaj-fogyasztás</div>
        <div class="val">${nf0.format(totalL)} l</div>
        <div class="sub">Becsült érték: ${nf0.format(totalL * STATE.fuelPrice)} Ft (${STATE.fuelPrice} Ft/l)</div>
      </div>
      <div class="kpi">
        <div class="lbl">Gépekre költségelt raktár</div>
        <div class="val">${nf0.format(totalWhFt)} Ft</div>
        <div class="sub">${raktar.length} kiadási tétel</div>
      </div>
      <div class="kpi good">
        <div class="lbl">Aktív géppark</div>
        <div class="val">${gepek.length} db</div>
        <div class="sub">${STATE.site === 'ALL' ? 'Mindkét bánya' : STATE.site}</div>
      </div>
    </div>

    <div class="grid2">
      <div class="card">
        <div class="card-h"><h3>Sürgős karbantartások</h3></div>
        ${critList.concat(warnList).length ? `
          <div class="tw"><table>
            <thead><tr><th>Állapot</th><th>Gép</th><th class="n">Aktuális</th><th class="n">Hátralévő</th></tr></thead>
            <tbody>${critList.concat(warnList).map(({ m, st }) => `
              <tr>
                <td><span class="pill ${st.level}">${st.label}</span></td>
                <td><b>${m.nev}</b><br><span class="muted" style="font-size:12px">${m.telephely || ''}</span></td>
                <td class="n">${nf1.format(m.aktualis_allas)} ${m.mertekegyseg}</td>
                <td class="n"><b>${nf1.format(st.rem)} ${m.mertekegyseg}</b></td>
              </tr>`).join('')}
            </tbody>
          </table></div>` : '<p class="muted">Nincs közelgő vagy kritikus szervizigény.</p>'}
      </div>

      <div class="card">
        <div class="card-h"><h3>Legnagyobb raktár-anyagköltségű gépek</h3></div>
        ${renderTopWarehouseBox(raktar)}
      </div>
    </div>
  `;
};

function renderTopWarehouseBox(raktar) {
  if (!raktar.length) return '<p class="muted">Még nincs feltöltött raktárfogyás. A Raktár fogyások fülön tudsz CSV-t importálni.</p>';
  const map = new Map();
  raktar.forEach(r => {
    const k = r.gep_nev || r.gep_id || 'Ismeretlen';
    map.set(k, (map.get(k) || 0) + Number(r.netto_ft || 0));
  });
  const top = [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  return `<div class="tw"><table>
    <thead><tr><th>Gép</th><th class="n">Kivételezett anyag (nettó)</th></tr></thead>
    <tbody>${top.map(([nev, ft]) => `<tr><td><b>${nev}</b></td><td class="n">${nf0.format(ft)} Ft</td></tr>`).join('')}</tbody>
  </table></div>`;
}

/* ==================== 2. KARBANTARTÁSI CIKLUSOK ==================== */
VIEWS.karbantartas = (main) => {
  const gepek = filteredMachines()
    .map(m => ({ m, st: machineStatus(m) }))
    .sort((a, b) => a.st.rem - b.st.rem);

  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = `
    <div class="card-h">
      <div>
        <h2>Karbantartási ciklusok és óraállások</h2>
        <div class="muted" style="font-size:12.5px">Minden módosítás közvetlenül a Google Táblázatba mentődik.</div>
      </div>
      <button class="btn primary" id="btn-new-machine">+ Új gép felvétele</button>
    </div>
    <div id="new-machine-box" style="display:none;background:var(--sunk);padding:12px;border-radius:8px;margin-bottom:12px">
      <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr))">
        <label>Gép neve / rendszáma <input id="nm-nev" class="inp"></label>
        <label>Telephely <select id="nm-site" class="sel"><option>Csúcsos-hegy</option><option>Polgárdi-Kőszárhegy</option></select></label>
        <label>Egység <select id="nm-unit" class="sel"><option value="üó">üó</option><option value="km">km</option></select></label>
        <label>Aktuális állás <input id="nm-cur" type="number" class="inp" value="0"></label>
        <label>Szerviz ciklus <input id="nm-int" type="number" class="inp" value="500"></label>
        <label>Következő szerviz <input id="nm-next" type="number" class="inp" value="500"></label>
      </div>
      <button class="btn primary sm" id="btn-save-nm">Mentés a táblázatba</button>
    </div>
    <div class="tw">
      <table>
        <thead>
          <tr>
            <th>Állapot</th><th>Gép</th><th>Telephely</th>
            <th class="n">Aktuális állás</th><th class="n">Következő szerviz</th><th class="n">Hátralévő</th><th class="n">Ciklus</th>
            <th>Megjegyzés</th><th>Műveletek</th>
          </tr>
        </thead>
        <tbody id="maint-tbody"></tbody>
      </table>
    </div>
  `;
  main.append(card);

  $('#btn-new-machine', card).onclick = () => {
    const b = $('#new-machine-box', card);
    b.style.display = b.style.display === 'none' ? 'block' : 'none';
  };

  $('#btn-save-nm', card).onclick = async () => {
    const m = {
      id: 'G-' + Date.now(),
      nev: $('#nm-nev', card).value.trim(),
      telephely: $('#nm-site', card).value,
      mertekegyseg: $('#nm-unit', card).value,
      aktualis_allas: Number($('#nm-cur', card).value || 0),
      ciklus: Number($('#nm-int', card).value || 500),
      kovetkezo_szerviz: Number($('#nm-next', card).value || 500),
      sarga_kuszob: $('#nm-unit', card).value === 'km' ? 2500 : 50,
      piros_kuszob: $('#nm-unit', card).value === 'km' ? 500 : 15,
      megjegyzes: ''
    };
    if (!m.nev) return toast('Add meg a gép nevét!', true);
    toast('Mentés folyamatban…');
    const res = await apiPost({ action: 'updateMachine', machine: m });
    if (res && res.ok) { toast('Új gép mentve!'); apiGet(); }
  };

  const tbody = $('#maint-tbody', card);
  gepek.forEach(({ m, st }) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><span class="pill ${st.level}">${st.label}</span></td>
      <td><b>${m.nev}</b></td>
      <td>${m.telephely || ''}</td>
      <td class="n"><input type="number" step="0.1" class="inp sm cur-inp" style="width:95px;text-align:right" value="${m.aktualis_allas}"> ${m.mertekegyseg}</td>
      <td class="n"><input type="number" step="1" class="inp sm next-inp" style="width:95px;text-align:right" value="${m.kovetkezo_szerviz}"></td>
      <td class="n"><b>${nf1.format(st.rem)} ${m.mertekegyseg}</b></td>
      <td class="n"><input type="number" step="1" class="inp sm int-inp" style="width:80px;text-align:right" value="${m.ciklus}"></td>
      <td><input type="text" class="inp sm note-inp" style="width:180px" value="${m.megjegyzes || ''}"></td>
      <td style="white-space:nowrap">
        <button class="btn sm save-btn" title="Sor mentése">💾</button>
        <button class="btn sm reset-btn" title="Szerviz elvégezve (+ciklus)">🔧 Szerviz kész</button>
      </td>
    `;

    $('.save-btn', tr).onclick = async () => {
      toast('Mentés…');
      const res = await apiPost({
        action: 'updateMachine',
        machine: {
          id: m.id,
          aktualis_allas: Number($('.cur-inp', tr).value),
          kovetkezo_szerviz: Number($('.next-inp', tr).value),
          ciklus: Number($('.int-inp', tr).value),
          megjegyzes: $('.note-inp', tr).value
        }
      });
      if (res && res.ok) { toast('Mentve a Google Sheetsbe!'); apiGet(); }
    };

    $('.reset-btn', tr).onclick = async () => {
      const cur = Number($('.cur-inp', tr).value);
      if (!confirm(`Rögzíted a szervizt a(z) ${m.nev} gépre ${cur} ${m.mertekegyseg} állásnál?`)) return;
      toast('Szerviz rögzítése…');
      const res = await apiPost({ action: 'resetService', id: m.id, newReading: cur });
      if (res && res.ok) { toast('Következő szerviz beállítva!'); apiGet(); }
    };

    tbody.append(tr);
  });
};

/* ==================== 3. FOGYASZTÁSOK ==================== */
VIEWS.fogyasztas = (main) => {
  const gepekMap = new Map(DB.gepek.map(g => [String(g.id), g]));
  const allowedIds = new Set(filteredMachines().map(g => String(g.id)));
  const rows = DB.fogyasztasok.filter(f => STATE.site === 'ALL' || allowedIds.has(String(f.gep_id)));

  const byMach = new Map();
  rows.forEach(r => {
    const k = String(r.gep_id || r.gep_nev);
    const g = gepekMap.get(String(r.gep_id)) || { nev: r.gep_nev || k, mertekegyseg: 'üó' };
    if (!byMach.has(k)) byMach.set(k, { nev: g.nev, unit: g.mertekegyseg, work: 0, liter: 0, months: 0 });
    const a = byMach.get(k);
    a.work += Number(r.munkamennyiseg || 0);
    a.liter += Number(r.liter || 0);
    a.months++;
  });

  const summary = [...byMach.values()].map(a => {
    const spec = a.work > 0 ? (a.unit === 'km' ? (a.liter / a.work * 100) : (a.liter / a.work)) : 0;
    const specLabel = a.unit === 'km' ? `${nf1.format(spec)} l/100 km` : `${nf1.format(spec)} l/üó`;
    return { ...a, spec, specLabel };
  }).sort((a, b) => b.liter - a.liter);

  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = `
    <div class="card-h">
      <div>
        <h2>Üzemanyag-fogyasztás (gépenkénti összesítő és rögzítés)</h2>
        <div class="muted" style="font-size:12.5px">Munkagépeknél liter/üzemóra, közúti járműveknél liter/100 km bontásban.</div>
      </div>
      <div class="ctl-bar">
        <label class="muted" style="font-size:12.5px">Gázolaj ár:
          <input type="number" id="fuel-price" class="inp sm" style="width:80px" value="${STATE.fuelPrice}"> Ft/l
        </label>
        <button class="btn primary" id="btn-add-fuel">+ Havi fogyasztás rögzítése</button>
      </div>
    </div>

    <div id="fuel-form" style="display:none;background:var(--sunk);padding:12px;border-radius:8px;margin-bottom:12px">
      <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr))">
        <label>Hónap (ÉÉÉÉ-HH) <input id="ff-month" class="inp" value="2026-11"></label>
        <label>Gép <select id="ff-gep" class="sel">${DB.gepek.map(g => `<option value="${g.id}">${g.nev} (${g.mertekegyseg})</option>`).join('')}</select></label>
        <label>Teljesített üó vagy km <input id="ff-work" type="number" step="0.1" class="inp"></label>
        <label>Tankolt gázolaj (liter) <input id="ff-liter" type="number" step="1" class="inp"></label>
        <label>Megjegyzés <input id="ff-note" class="inp"></label>
      </div>
      <button class="btn primary sm" id="btn-save-fuel">Mentés a táblázatba</button>
    </div>

    <div class="tw" style="margin-bottom:16px">
      <table>
        <thead><tr><th>Gép</th><th class="n">Rögzített hónap</th><th class="n">Teljesítmény</th><th class="n">Összes gázolaj</th><th class="n">Fajlagos fogyasztás</th><th class="n">Becsült költség</th></tr></thead>
        <tbody>
          ${summary.length ? summary.map(s => `
            <tr>
              <td><b>${s.nev}</b></td>
              <td class="n">${s.months} hó</td>
              <td class="n">${nf1.format(s.work)} ${s.unit}</td>
              <td class="n"><b>${nf0.format(s.liter)} l</b></td>
              <td class="n"><span class="pill good">${s.specLabel}</span></td>
              <td class="n">${nf0.format(s.liter * STATE.fuelPrice)} Ft</td>
            </tr>`).join('') : '<tr><td colspan="6" class="muted">Még nincs rögzített fogyasztási adat.</td></tr>'}
        </tbody>
      </table>
    </div>
  `;
  main.append(card);

  $('#fuel-price', card).onchange = (e) => {
    STATE.fuelPrice = Math.max(0, Number(e.target.value) || 0);
    renderView();
  };
  $('#btn-add-fuel', card).onclick = () => {
    const f = $('#fuel-form', card);
    f.style.display = f.style.display === 'none' ? 'block' : 'none';
  };
  $('#btn-save-fuel', card).onclick = async () => {
    const gid = $('#ff-gep', card).value;
    const g = gepekMap.get(gid);
    const row = {
      honap: $('#ff-month', card).value.trim(),
      gep_id: gid,
      gep_nev: g ? g.nev : gid,
      munkamennyiseg: Number($('#ff-work', card).value || 0),
      liter: Number($('#ff-liter', card).value || 0),
      megjegyzes: $('#ff-note', card).value.trim()
    };
    if (!row.liter) return toast('Add meg a liter mennyiséget!', true);
    toast('Fogyasztás mentése…');
    const res = await apiPost({ action: 'importConsumption', rows: [row] });
    if (res && res.ok) { toast('Mentve!'); apiGet(); }
  };
};

/* ==================== 4. RAKTÁR FOGYÁSOK & CSV FELTÖLTÉS ==================== */
VIEWS.raktar = (main) => {
  const allowedIds = new Set(filteredMachines().map(g => String(g.id)));
  const rows = DB.raktar.filter(r => STATE.site === 'ALL' || allowedIds.has(String(r.gep_id)));

  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = `
    <div class="card-h">
      <div>
        <h2>Raktár fogyások (munkagépekre költségelt anyagok)</h2>
        <div class="muted" style="font-size:12.5px">Tölts fel pontosvesszővel (;) vagy tabulátorral tagolt CSV fájlt az alábbi oszlopokkal: <b>datum;gep_nev;cikkszam;megnevezes;mennyiseg;me;netto_ft</b></div>
      </div>
      <div class="ctl-bar">
        <input type="file" id="csv-file" accept=".csv,.txt" class="inp sm">
        <button class="btn primary" id="btn-upload-csv">📤 Feltöltés Google Sheetsbe</button>
      </div>
    </div>

    <div id="csv-preview" style="margin-bottom:12px"></div>

    <div class="tw">
      <table>
        <thead><tr><th>Dátum</th><th>Gép</th><th>Cikkszám</th><th>Megnevezés</th><th class="n">Mennyiség</th><th class="n">Nettó érték</th></tr></thead>
        <tbody>
          ${rows.length ? rows.slice().reverse().map(r => `
            <tr>
              <td>${r.datum || ''}</td>
              <td><b>${r.gep_nev || r.gep_id || ''}</b></td>
              <td class="muted">${r.cikkszam || ''}</td>
              <td>${r.megnevezes || ''}</td>
              <td class="n">${nf1.format(Number(r.mennyiseg || 0))} ${r.me || 'db'}</td>
              <td class="n"><b>${nf0.format(Number(r.netto_ft || 0))} Ft</b></td>
            </tr>`).join('') : '<tr><td colspan="6" class="muted">Még nincs rögzített raktári kiadás.</td></tr>'}
        </tbody>
      </table>
    </div>
  `;
  main.append(card);

  let parsedRows = [];
  const machByName = new Map(DB.gepek.map(g => [String(g.nev).toLowerCase().trim(), g]));

  $('#csv-file', card).onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const text = await file.text();
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) return toast('A fájl üres vagy csak fejlécet tartalmaz.', true);

    const sep = lines[0].includes(';') ? ';' : (lines[0].includes('\t') ? '\t' : ',');
    const hdr = lines[0].split(sep).map(h => h.trim().toLowerCase().replace(/^"|"$/g, ''));

    parsedRows = lines.slice(1).map(line => {
      const cols = line.split(sep).map(c => c.trim().replace(/^"|"$/g, ''));
      const obj = {};
      hdr.forEach((h, i) => { obj[h] = cols[i] || ''; });
      const gName = obj.gep_nev || obj.gep || '';
      const matched = machByName.get(gName.toLowerCase().trim());
      return {
        datum: obj.datum || new Date().toISOString().slice(0, 10),
        gep_id: matched ? matched.id : (obj.gep_id || ''),
        gep_nev: matched ? matched.nev : gName,
        cikkszam: obj.cikkszam || '',
        megnevezes: obj.megnevezes || obj.tetel || '',
        mennyiseg: Number(String(obj.mennyiseg || '0').replace(',', '.')) || 0,
        me: obj.me || 'db',
        netto_ft: Number(String(obj.netto_ft || obj.osszeg || '0').replace(/\s/g, '').replace(',', '.')) || 0
      };
    }).filter(r => r.megnevezes || r.netto_ft);

    $('#csv-preview', card).innerHTML = `<div style="background:var(--sunk);padding:10px 12px;border-radius:8px;font-size:13px">
      Beolvasva: <b>${parsedRows.length} tétel</b>, összesen <b>${nf0.format(parsedRows.reduce((s, r) => s + r.netto_ft, 0))} Ft</b>. Kattints a <b>Feltöltés Google Sheetsbe</b> gombra a mentéshez!
    </div>`;
  };

  $('#btn-upload-csv', card).onclick = async () => {
    if (!parsedRows.length) return toast('Előbb válassz ki egy érvényes CSV fájlt!', true);
    toast('Feltöltés folyamatban…');
    const res = await apiPost({ action: 'importWarehouse', rows: parsedRows });
    if (res && res.ok) {
      toast(`${res.added} tétel sikeresen mentve!`);
      parsedRows = [];
      apiGet();
    }
  };
};

/* ==================== INDÍTÁS & ESEMÉNYEK ==================== */
function renderView() {
  const main = $('#main');
  main.replaceChildren();
  VIEWS[currentTab()](main);
}

window.addEventListener('hashchange', () => { renderTabs(); renderView(); });
$('#site-filter').onchange = (e) => { STATE.site = e.target.value; renderView(); };
$('#btn-refresh').onclick = () => apiGet();
$('#btn-settings').onclick = () => {
  $('#inp-api-url').value = API_URL;
  $('#dlg-settings').showModal();
};
$('#btn-save-url').onclick = () => {
  API_URL = $('#inp-api-url').value.trim();
  localStorage.setItem(LS_URL, API_URL);
  $('#dlg-settings').close();
  apiGet();
};
$('#btn-sync-itrack').onclick = async () => {
  const username = $('#itrack-user').value.trim();
  const password = $('#itrack-pass').value;
  toast('Kapcsolódás az iTrack API-hoz…');
  const res = await apiPost({ action: 'syncItrack', username, password });
  if (res && res.ok) {
    toast(`iTrack kész: ${res.added} új gép, ${res.updated} frissítve!`);
    $('#dlg-settings').close();
    apiGet();
  } else if (res) {
    toast(res.error || 'Sikertelen iTrack szinkron', true);
  }
};

document.addEventListener('DOMContentLoaded', () => {
  renderTabs();
  apiGet();
});
