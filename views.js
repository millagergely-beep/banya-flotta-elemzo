'use strict';

VIEWS.attekintes = (main) => {
  const totalFuelL = DB.consumptions.reduce((s, r) => s + r.liters, 0);
  const totalWhFt = DB.warehouseIssues.reduce((s, r) => s + r.netFt, 0);

  main.innerHTML = `
    <div class="kpis">
      <div class="kpi"><div class="lbl">Nyilvántartott gépek</div><div class="val">${DB.machines.length} db</div></div>
      <div class="kpi"><div class="lbl">Rögzített gázolaj</div><div class="val">${nf0.format(totalFuelL)} l</div></div>
      <div class="kpi"><div class="lbl">Raktár kiadások (nettó)</div><div class="val">${nf0.format(totalWhFt)} Ft</div></div>
    </div>
    <div class="card">
      <h3>1. lecke kész</h3>
      <p class="muted">A data.json betöltődött a memóriába, és a 4 nézet közötti váltás működik.</p>
    </div>
  `;
};

VIEWS.karbantartas = (main) => {
  main.innerHTML = `<div class="card"><h3>Karbantartási ciklusok</h3><p class="muted">2. lecke: itt építjük meg a hátralévő óra/km számítást, a sárga/piros riasztásokat és a szerviz-visszaállítást.</p></div>`;
};

VIEWS.fogyasztas = (main) => {
  main.innerHTML = `<div class="card"><h3>Fogyasztások</h3><p class="muted">3. lecke: itt építjük meg a liter/üzemóra és liter/100 km számítást, valamint az iTrack adatok bekötését.</p></div>`;
};

VIEWS.raktar = (main) => {
  main.innerHTML = `<div class="card"><h3>Raktár fogyások</h3><p class="muted">4. lecke: itt építjük meg a gépenkénti raktárköltség táblát és a CSV/Excel fájlfeltöltőt.</p></div>`;
};