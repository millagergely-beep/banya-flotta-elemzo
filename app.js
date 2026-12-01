'use strict';

const APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbwTiPg87Hh8_vEyQ5JLKOtdWHEIHI0CxCJI2S1CCrnnmkCfS5qnCCSg58cmK4nv6-KvWg/exec';
const STORAGE_KEY = 'banya_flotta_cache_v3';
const GPS_OFFLINE_DAYS = 3;

let fleet = [];
let consumptionRows = [];
let warehouseRows = [];

function esc(v) {
    return String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function showToast(msg) {
    const toast = document.getElementById('toast');
    const msgEl = document.getElementById('toast-msg');
    if (!toast || !msgEl) return;
    msgEl.innerText = msg;
    toast.classList.remove('translate-x-[150%]');
    setTimeout(() => toast.classList.add('translate-x-[150%]'), 2600);
}

function setBadge(text, mode) {
    const b = document.getElementById('sync-badge');
    if (!b) return;
    b.innerText = text;
    const styles = {
        ok: 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 px-3 py-1.5 rounded font-semibold text-xs',
        warn: 'bg-yellow-500/10 border border-yellow-500/30 text-yellow-400 px-3 py-1.5 rounded font-semibold text-xs',
        err: 'bg-red-500/10 border border-red-500/30 text-red-400 px-3 py-1.5 rounded font-semibold text-xs'
    };
    b.className = styles[mode] || styles.warn;
}

function calcGpsOfflineDays(utolsoGps) {
    if (!utolsoGps) return 0;
    const d = new Date(utolsoGps);
    if (isNaN(d.getTime())) return 0;
    return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
}

function normalizeMachine(raw) {
    const cur = Number(raw.aktualis_allas) || 0;
    const cycle = Number(raw.ciklus) || 500;
    const next = Number(raw.kovetkezo_szerviz) || (cur + cycle);
    const isKm = String(raw.mertekegyseg || '').toLowerCase() === 'km';
    return {
        id: String(raw.id || ''),
        nev: String(raw.nev || ''),
        telephely: String(raw.telephely || ''),
        mertekegyseg: String(raw.mertekegyseg || 'üó'),
        aktualis_allas: cur,
        kovetkezo_szerviz: next,
        ciklus: cycle,
        sarga_kuszob: Number(raw.sarga_kuszob) || (isKm ? 5000 : 50),
        piros_kuszob: Number(raw.piros_kuszob) || (isKm ? 1000 : 10),
        itrack_id: String(raw.itrack_id || ''),
        megjegyzes: String(raw.megjegyzes || ''),
        utolso_gps: raw.utolso_gps ? String(raw.utolso_gps) : '',
        uzemanyag_szint: raw.uzemanyag_szint !== '' && raw.uzemanyag_szint != null ? Number(raw.uzemanyag_szint) : null,
        fogyasztas_trend: raw.fogyasztas_trend !== '' && raw.fogyasztas_trend != null ? Number(raw.fogyasztas_trend) : null,
        kiemelt: raw.kiemelt === true || String(raw.kiemelt).toUpperCase() === 'TRUE',
        ora_forras: String(raw.ora_forras || '')
    };
}

async function loadFromSheets(triggerItrackSync = false) {
    const btn = document.getElementById('btn-itrack-sync');
    if (triggerItrackSync && btn) {
        btn.disabled = true;
        btn.innerText = '⏳ iTrack szinkron...';
        setBadge('⏳ iTrack API lekérdezése...', 'warn');
    }
    try {
        const url = triggerItrackSync ? `${APPS_SCRIPT_URL}?action=sync` : APPS_SCRIPT_URL;
        const resp = await fetch(url);
        const data = await resp.json();
        if (!data.ok) {
            throw new Error(data.error || 'Ismeretlen szerverhiba');
        }
        fleet = (data.gepek || []).map(normalizeMachine);
        consumptionRows = data.fogyasztasok || [];
        warehouseRows = data.raktar || [];
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
            fleet,
            consumptionRows,
            warehouseRows,
            updatedAt: data.updatedAt
        }));
        populateDropdowns();
        renderUI();
        setBadge(`☁️ Banya_Flotta_DB · Frissítve: ${data.updatedAt || 'most'}`, 'ok');
        if (triggerItrackSync) showToast('iTrack és Banya_Flotta_DB frissítve!');
    } catch (err) {
        const cached = localStorage.getItem(STORAGE_KEY);
        if (cached) {
            const obj = JSON.parse(cached);
            fleet = (obj.fleet || []).map(normalizeMachine);
            consumptionRows = obj.consumptionRows || [];
            warehouseRows = obj.warehouseRows || [];
            populateDropdowns();
            renderUI();
        }
        setBadge(`⚠️ Offline / Hiba: ${err.message}`, 'err');
        if (triggerItrackSync) showToast('Hiba: ' + err.message);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerText = '🔄 iTrack azonnali szinkron';
        }
    }
}

async function postAction(payload) {
    try {
        const resp = await fetch(APPS_SCRIPT_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify(payload)
        });
        return await resp.json();
    } catch (err) {
        return { ok: false, error: err.message };
    }
}

function formatNum(num, unit) {
    const isKm = String(unit || '').toLowerCase() === 'km';
    return Number(num).toLocaleString('hu-HU', {
        minimumFractionDigits: isKm ? 0 : 1,
        maximumFractionDigits: isKm ? 0 : 1
    });
}

function populateDropdowns() {
    const mSel = document.getElementById('setting-machine');
    if (mSel) {
        const curM = mSel.value;
        mSel.innerHTML = '<option value="">-- Új gép felvétele --</option>';
        [...fleet].sort((a, b) => a.nev.localeCompare(b.nev, 'hu')).forEach(m => {
            const opt = document.createElement('option');
            opt.value = m.id;
            opt.textContent = m.nev;
            mSel.appendChild(opt);
        });
        if (curM) mSel.value = curM;
    }

    const sSel = document.getElementById('filter-site');
    if (sSel) {
        const curS = sSel.value;
        const sites = [...new Set(fleet.map(m => m.telephely).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'hu'));
        sSel.innerHTML = '<option value="">Minden telephely</option>';
        sites.forEach(s => {
            const opt = document.createElement('option');
            opt.value = s;
            opt.textContent = s;
            sSel.appendChild(opt);
        });
        if (curS) sSel.value = curS;
    }
}

function renderUI() {
    const q = (document.getElementById('filter-q')?.value || '').trim().toLowerCase();
    const siteFilter = document.getElementById('filter-site')?.value || '';
    const statusFilter = document.getElementById('filter-status')?.value || '';

    const processed = fleet.map(m => {
        const remaining = m.kovetkezo_szerviz - m.aktualis_allas;
        const gpsOfflineDays = calcGpsOfflineDays(m.utolso_gps);
        let statusGroup = 'green';
        let sortValue = 4;

        if (m.kiemelt) {
            statusGroup = 'pinned';
            sortValue = 0;
        } else if (remaining <= m.piros_kuszob) {
            statusGroup = 'red';
            sortValue = 1;
        } else if (remaining <= m.sarga_kuszob) {
            statusGroup = 'yellow';
            sortValue = 2;
        } else if (gpsOfflineDays >= GPS_OFFLINE_DAYS) {
            statusGroup = 'gps';
            sortValue = 3;
        }

        return { ...m, remaining, gpsOfflineDays, statusGroup, sortValue };
    });

    document.getElementById('kpi-total').innerText = `${processed.length} db`;
    document.getElementById('kpi-red').innerText = `${processed.filter(x => x.remaining <= x.piros_kuszob).length} db`;
    document.getElementById('kpi-yellow').innerText = `${processed.filter(x => x.remaining > x.piros_kuszob && x.remaining <= x.sarga_kuszob).length} db`;
    document.getElementById('kpi-gps').innerText = `${processed.filter(x => x.gpsOfflineDays >= GPS_OFFLINE_DAYS).length} db`;

    const whSum = warehouseRows.reduce((s, r) => s + (Number(r.netto_ft) || 0), 0);
    const fuelSum = consumptionRows.reduce((s, r) => s + (Number(r.liter) || 0), 0);
    document.getElementById('kpi-warehouse').innerText = `${Math.round(whSum).toLocaleString('hu-HU')} Ft`;
    document.getElementById('kpi-fuel-sum').innerText = `${Math.round(fuelSum).toLocaleString('hu-HU')} l üzemanyag`;

    processed.sort((a, b) => a.sortValue !== b.sortValue ? a.sortValue - b.sortValue : a.remaining - b.remaining);

    renderCards(processed);

    const filtered = processed.filter(m => {
        if (siteFilter && m.telephely !== siteFilter) return false;
        if (statusFilter === 'urgent' && !(m.remaining <= m.sarga_kuszob)) return false;
        if (statusFilter === 'gps' && m.gpsOfflineDays < GPS_OFFLINE_DAYS) return false;
        if (statusFilter === 'pinned' && !m.kiemelt) return false;
        if (q && !(
            m.nev.toLowerCase().includes(q) ||
            m.megjegyzes.toLowerCase().includes(q) ||
            m.telephely.toLowerCase().includes(q)
        )) return false;
        return true;
    });

    renderTable(filtered);
}

function renderCards(data) {
    const urgentContainer = document.getElementById('urgent-cards');
    const urgentSection = document.getElementById('urgent-section');
    const gpsContainer = document.getElementById('gps-cards');
    const gpsSection = document.getElementById('gps-section');

    urgentContainer.innerHTML = '';
    gpsContainer.innerHTML = '';
    let urgentCount = 0;
    let gpsCount = 0;

    data.forEach(m => {
        if (m.remaining <= m.sarga_kuszob) {
            urgentCount++;
            const isRed = m.remaining <= m.piros_kuszob;
            urgentContainer.innerHTML += `
                <div class="card-bg border-l-4 ${isRed ? 'border-red-500' : 'border-yellow-500'} rounded-lg p-3.5 relative overflow-hidden shadow">
                    <div class="absolute top-0 right-0 ${isRed ? 'bg-red-500 text-white' : 'bg-yellow-500 text-black'} text-[10px] font-bold px-2 py-0.5 rounded-bl">
                        ${isRed ? 'PIROS' : 'SÁRGA'}
                    </div>
                    <h3 class="${isRed ? 'text-red-400' : 'text-yellow-400'} font-bold text-sm truncate pr-12">${esc(m.nev)}</h3>
                    <p class="text-2xl font-black text-white mt-2 leading-none">${formatNum(m.remaining, m.mertekegyseg)} <span class="text-xs text-gray-400 font-normal">${esc(m.mertekegyseg)}</span></p>
                    <p class="text-[11px] text-gray-500 mt-1">Köv. szerviz: ${formatNum(m.kovetkezo_szerviz, m.mertekegyseg)} ${esc(m.mertekegyseg)}</p>
                </div>
            `;
        }

        if (m.gpsOfflineDays >= GPS_OFFLINE_DAYS) {
            gpsCount++;
            gpsContainer.innerHTML += `
                <div class="card-bg border-l-4 border-gray-500 rounded-lg p-3.5 opacity-90 shadow">
                    <h3 class="text-gray-200 font-bold text-sm truncate">${esc(m.nev)}</h3>
                    <div class="text-[11px] bg-gray-800 text-gray-300 px-2 py-0.5 rounded inline-block mt-1.5 border border-gray-600">
                        ${m.gpsOfflineDays} NAPJA NINCS GPS JEL
                    </div>
                    <p class="text-xs text-gray-500 mt-1.5">Utolsó állás: ${formatNum(m.aktualis_allas, m.mertekegyseg)} ${esc(m.mertekegyseg)}</p>
                </div>
            `;
        }
    });

    urgentSection.style.display = urgentCount > 0 ? 'block' : 'none';
    gpsSection.style.display = gpsCount > 0 ? 'block' : 'none';
}

function renderTable(data) {
    const tbody = document.getElementById('fleet-table-body');
    tbody.innerHTML = '';

    if (!data.length) {
        tbody.innerHTML = '<tr><td colspan="10" class="py-6 text-center text-gray-500">Nincs a szűrésnek megfelelő gép a Banya_Flotta_DB táblában.</td></tr>';
        return;
    }

    data.forEach(m => {
        let trClass = 'hover:bg-white/5', icon = '🟢', remClass = 'text-gray-200 font-bold';
        if (m.statusGroup === 'pinned') {
            trClass = 'hover:bg-white/5 bg-orange-900/10 border-l-2 border-l-[#ff6600]';
            icon = '⚠️';
        } else if (m.statusGroup === 'red') {
            trClass = 'hover:bg-white/5 bg-red-900/15';
            icon = '🔴';
            remClass = 'text-red-500 font-black';
        } else if (m.statusGroup === 'yellow') {
            trClass = 'hover:bg-white/5 bg-yellow-900/10';
            icon = '🟡';
            remClass = 'text-yellow-400 font-bold';
        } else if (m.statusGroup === 'gps') {
            trClass = 'hover:bg-white/5 bg-gray-900/50 text-gray-500';
            icon = '📡';
            remClass = 'text-gray-500';
        }

        let fuelCell = '<span class="text-gray-600">-</span>';
        const parts = [];
        if (m.uzemanyag_szint != null) parts.push(`<span class="text-gray-200 font-mono">${m.uzemanyag_szint}</span>`);
        if (m.fogyasztas_trend != null && m.fogyasztas_trend !== 0) {
            const tr = m.fogyasztas_trend;
            const cls = tr > 10 ? 'text-red-400 font-bold' : tr > 5 ? 'text-yellow-400 font-bold' : tr < -5 ? 'text-emerald-400 font-bold' : 'text-gray-400';
            parts.push(`<span class="${cls}">${tr > 0 ? '+' : ''}${tr}%</span>`);
        }
        if (parts.length) fuelCell = parts.join(' · ');

        tbody.innerHTML += `
            <tr class="${trClass}">
                <td class="py-2.5 px-3 text-center text-base">${icon}</td>
                <td class="py-2.5 px-3">
                    <div class="font-bold ${m.statusGroup === 'gps' ? 'line-through text-gray-500' : 'text-white'}">${esc(m.nev)}</div>
                    ${m.ora_forras ? `<div class="text-[10px] text-gray-500">${esc(m.ora_forras)}</div>` : ''}
                </td>
                <td class="py-2.5 px-3 text-xs text-gray-400">${esc(m.telephely || '-')}</td>
                <td class="py-2.5 px-3 font-mono text-right text-gray-200">${formatNum(m.aktualis_allas, m.mertekegyseg)} <span class="text-[10px] text-gray-500">${esc(m.mertekegyseg)}</span></td>
                <td class="py-2.5 px-3 font-mono text-right text-gray-400">${formatNum(m.kovetkezo_szerviz, m.mertekegyseg)} <span class="text-[10px] text-gray-600">${esc(m.mertekegyseg)}</span></td>
                <td class="py-2.5 px-3 font-mono text-right ${remClass}">${formatNum(m.remaining, m.mertekegyseg)} <span class="text-[10px]">${esc(m.mertekegyseg)}</span></td>
                <td class="py-2.5 px-3 text-center text-xs bg-black/20 border-x border-[#373a40]/50">${fuelCell}</td>
                <td class="py-2 px-3">
                    <div class="flex items-center gap-1.5">
                        <input type="text" id="comment-${esc(m.id)}" value="${esc(m.megjegyzes)}"
                               placeholder="Megjegyzés..." class="input-style w-full text-xs"
                               onkeydown="if(event.key==='Enter') saveComment('${esc(m.id)}')">
                        <button onclick="saveComment('${esc(m.id)}')" class="bg-[#373a40] hover:bg-[#ff6600] text-white px-2 py-1.5 rounded text-xs transition-colors" title="Mentés">💾</button>
                    </div>
                </td>
                <td class="py-2 px-3 text-center">
                    <button onclick="resetService('${esc(m.id)}')" class="bg-emerald-700/40 hover:bg-emerald-600 text-emerald-200 border border-emerald-600/40 px-2 py-1 rounded text-xs font-semibold transition-colors" title="Szerviz elvégezve: következő szerviz = aktuális + ciklus">
                        ✓ Kész
                    </button>
                </td>
                <td class="py-2 px-3 text-center">
                    <input type="checkbox" ${m.kiemelt ? 'checked' : ''} onchange="togglePin('${esc(m.id)}', this.checked)">
                </td>
            </tr>
        `;
    });
}

window.loadSettingsForMachine = function() {
    const id = document.getElementById('setting-machine').value;
    if (!id) {
        document.getElementById('setting-name').value = '';
        document.getElementById('setting-site').value = '';
        document.getElementById('setting-current').value = '';
        document.getElementById('setting-interval').value = 500;
        document.getElementById('setting-unit').value = 'üó';
        document.getElementById('setting-yellow').value = 50;
        document.getElementById('setting-red').value = 10;
        return;
    }
    const m = fleet.find(x => x.id === id);
    if (!m) return;
    document.getElementById('setting-name').value = m.nev;
    document.getElementById('setting-site').value = m.telephely;
    document.getElementById('setting-current').value = m.aktualis_allas;
    document.getElementById('setting-interval').value = m.ciklus;
    document.getElementById('setting-unit').value = m.mertekegyseg;
    document.getElementById('setting-yellow').value = m.sarga_kuszob;
    document.getElementById('setting-red').value = m.piros_kuszob;
};

window.saveSettings = async function() {
    const selectedId = document.getElementById('setting-machine').value;
    const name = document.getElementById('setting-name').value.trim();
    if (!name) {
        showToast('Add meg a gép nevét!');
        return;
    }
    const existing = selectedId ? fleet.find(x => x.id === selectedId) : null;
    const cur = Number(document.getElementById('setting-current').value) || 0;
    const cycle = Number(document.getElementById('setting-interval').value) || 500;
    const machine = {
        id: existing ? existing.id : 'g_' + Date.now(),
        nev: name,
        telephely: document.getElementById('setting-site').value.trim(),
        mertekegyseg: document.getElementById('setting-unit').value,
        aktualis_allas: cur,
        ciklus: cycle,
        kovetkezo_szerviz: existing ? existing.kovetkezo_szerviz : (cur + cycle),
        sarga_kuszob: Number(document.getElementById('setting-yellow').value) || 50,
        piros_kuszob: Number(document.getElementById('setting-red').value) || 10,
        itrack_id: existing ? existing.itrack_id : '',
        megjegyzes: existing ? existing.megjegyzes : '',
        kiemelt: existing ? existing.kiemelt : false
    };

    if (existing) Object.assign(existing, machine);
    else fleet.push(normalizeMachine(machine));

    populateDropdowns();
    renderUI();
    const res = await postAction({ action: 'updateMachine', machine });
    showToast(res.ok ? 'Törzsadat mentve a táblázatba!' : 'Helyben mentve (szinkron hiba)');
};

window.saveComment = async function(id) {
    const m = fleet.find(x => x.id === id);
    const inp = document.getElementById(`comment-${id}`);
    if (!m || !inp) return;
    m.megjegyzes = inp.value;
    const res = await postAction({ action: 'updateMachine', machine: { id: m.id, megjegyzes: m.megjegyzes } });
    showToast(res.ok ? 'Megjegyzés mentve!' : 'Megjegyzés mentési hiba');
};

window.togglePin = async function(id, checked) {
    const m = fleet.find(x => x.id === id);
    if (!m) return;
    m.kiemelt = checked;
    renderUI();
    await postAction({ action: 'updateMachine', machine: { id: m.id, kiemelt: checked } });
    showToast(checked ? 'Gép kiemelve!' : 'Kiemelés levéve');
};

window.resetService = async function(id) {
    const m = fleet.find(x => x.id === id);
    if (!m) return;
    m.kovetkezo_szerviz = m.aktualis_allas + m.ciklus;
    renderUI();
    const res = await postAction({ action: 'resetService', id: m.id, newReading: m.aktualis_allas });
    showToast(res.ok ? `${m.nev}: következő szerviz ${formatNum(m.kovetkezo_szerviz, m.mertekegyseg)} ${m.mertekegyseg}` : 'Szerviz nullázási hiba');
};

window.exportCsv = function() {
    const header = ['Gép', 'Telephely', 'Aktuális', 'Következő szerviz', 'Hátralévő', 'Egység', 'Utolsó GPS', 'Üzemanyag', 'Trend %', 'Megjegyzés'];
    const rows = fleet.map(m => [
        m.nev, m.telephely, m.aktualis_allas, m.kovetkezo_szerviz,
        m.kovetkezo_szerviz - m.aktualis_allas, m.mertekegyseg,
        m.utolso_gps, m.uzemanyag_szint ?? '', m.fogyasztas_trend ?? '', m.megjegyzes
    ]);
    const csv = '\uFEFF' + [header, ...rows].map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = 'banya_flotta_allapot.csv';
    a.click();
};

loadFromSheets(false);
