window.handleFuelFileUpload = async function(file) {
  if (!file) return;
  const text = await file.text();
  // Ha CSV-t vagy tabulátorral tagolt fájlt töltesz fel:
  const lines = text.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) { toast('Üres vagy nem olvasható fájl.'); return; }
  const sep = lines[0].includes(';') ? ';' : (lines[0].includes('\t') ? '\t' : ',');
  const headers = lines[0].split(sep).map(h => h.replace(/^"|"$/g, '').trim());
  const idx = name => headers.findIndex(h => h.toLowerCase().includes(name.toLowerCase()));

  const iId = idx('ID');
  const iTime = idx('Időpont');
  const iPlate = idx('Rendszám');
  const iVeh = idx('Gépjármű');
  const iLiter = idx('Mennyiség');
  const iTank = idx('Tartály');
  const iDriver = idx('Sofőr');

  const nameMap = new Map(STATE.gepek.map(m => [String(m.nev || '').trim().toLowerCase(), m]));
  const parsedRows = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(sep).map(c => c.replace(/^"|"$/g, '').trim());
    const liter = Number(String(cols[iLiter] || '').replace(/\s+/g, '').replace(',', '.'));
    if (!Number.isFinite(liter) || liter <= 0) continue;

    const plate = cols[iPlate] || '';
    const veh = cols[iVeh] || '';
    const rawName = plate || veh || 'Ismeretlen';
    const matched = nameMap.get(plate.toLowerCase()) || nameMap.get(veh.toLowerCase()) || nameMap.get(rawName.toLowerCase());
    const dtStr = cols[iTime] || '';
    const honap = dtStr.slice(0, 7).replace(/\./g, '-');
    const tank = cols[iTank] || '';
    const driver = cols[iDriver] || '';
    const noteParts = ['Kúti tankolás', dtStr, tank, driver].filter(Boolean);

    parsedRows.push({
      source_id: iId >= 0 ? cols[iId] : '',
      honap: /^\d{4}-\d{2}$/.test(honap) ? honap : toLocalIsoDate(new Date()).slice(0, 7),
      gep_id: matched ? matched.id : '',
      gep_nev: matched ? matched.nev : rawName,
      munkamennyiseg: '',
      liter,
      megjegyzes: noteParts.join(' · ')
    });
  }

  if (!parsedRows.length) { toast('Nem találtam érvényes tankolási sort.'); return; }
  const res = await apiPost({ action: 'importFuelList', rows: parsedRows });
  if (res.ok) {
    toast(`Feltöltve: ${res.added} új tankolás (kihagyva: ${res.skipped})`);
    loadData(false, false);
  } else {
    toast('Hiba: ' + res.error);
  }
};
