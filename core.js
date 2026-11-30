'use strict';

const $ = (sel, root = document) => root.querySelector(sel);

const nf0 = new Intl.NumberFormat('hu-HU', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('hu-HU', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const TABS = [
  ['attekintes', 'Áttekintés'],
  ['karbantartas', 'Karbantartási ciklusok'],
  ['fogyasztas', 'Fogyasztások'],
  ['raktar', 'Raktár fogyások']
];

const VIEWS = {};

// Globális adat- és állapotobjektum
let DB = null;
const STATE = {
  site: 'ALL' // később telephely-szűrőhöz
};

function currentTab() {
  const h = location.hash.replace(/^#/, '');
  return VIEWS[h] ? h : 'attekintes';
}

function renderTabs() {
  const active = currentTab();
  $('#tabs').replaceChildren(
    ...TABS.map(([id, label]) => {
      const a = document.createElement('a');
      a.href = '#' + id;
      a.textContent = label;
      if (id === active) a.setAttribute('aria-current', 'page');
      return a;
    })
  );
}

function renderView() {
  if (!DB) return;
  const main = $('#main');
  main.replaceChildren();
  VIEWS[currentTab()](main);
}

window.addEventListener('hashchange', () => {
  renderTabs();
  renderView();
});

async function init() {
  try {
    const res = await fetch('data.json');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    DB = await res.json();
    $('#meta-info').textContent = `Frissítve: ${DB.updatedAt} · ${DB.machines.length} gép`;
    renderTabs();
    renderView();
  } catch (err) {
    $('#main').innerHTML = `<div class="card"><b>Hiba az adatok betöltésekor:</b> ${err.message}<br><span class="muted">Futtasd helyi webszerverről (python -m http.server 8000)!</span></div>`;
  }
}

document.addEventListener('DOMContentLoaded', init);