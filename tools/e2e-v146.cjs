// E2E ph-v146 Reiter Songs: nach Level filtern und nach Level gruppiert sortieren
const { chromium } = require('playwright');
const APP = 'http://localhost:8080', shots = process.argv[2]; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
(async () => {
  const api = async (tok, p, b) => { const r = await fetch(APP + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP, ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); return { status: r.status, data: await r.json() }; };
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).data.token;
  for (const [title, level] of [['Zeta L1 V146', '1'], ['Alpha L3 V146', '3'], ['Beta L2b V146', '2b'], ['Gamma L1 V146', '1']]) { const id = (await api(t, '/api/t/song/create', { title })).data.id; await api(t, '/api/t/song/level', { song_id: id, level }); }
  const b = await chromium.launch(); const errs = [];
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(APP); await p.fill('#code', 'LEHRER2345XY'); await p.press('#code', 'Enter');
  await p.waitForFunction(() => typeof S !== 'undefined' && S.role === 'teacher' && S.data);
  if (await p.locator('nav [data-tab=songs]').count()) await p.click('nav [data-tab=songs]'); else { await p.click('nav [data-tab=bibliothek]'); await p.click('.seg [data-tab=songs]'); }; await p.waitForSelector('[data-act=songLvl]');
  await p.click('[data-act=songLvl][data-v="1"]');
  let rows = await p.$$eval('#songList .song-row b', (x) => x.map((y) => y.textContent));
  ok(rows.length >= 2 && rows.includes('Gamma L1 V146') && rows.includes('Zeta L1 V146') && !rows.includes('Alpha L3 V146'), 'Level 1: nur Level 1 Songs (' + rows.length + ')');
  await p.click('[data-act=songLvl][data-v="sort"]');
  const heads = await p.$$eval('#songList .lvl-group', (x) => x.map((y) => y.textContent));
  const idx = (re) => heads.findIndex((h) => re.test(h));
  ok(idx(/Level 1 /) === 0 && idx(/Level 2b/) < idx(/Level 3 /), 'Nach Level: Gruppen in Reihenfolge ' + heads.map((h) => h.split(' ·')[0]).join(', '));
  ok(/Level 3/.test(await p.textContent('#songList .song-row:has-text("Alpha L3 V146") .small')), 'Level steht an jedem Song');
  await p.fill('#songQ', 'V146'); await p.waitForTimeout(200);
  ok((await p.$$eval('#songList .song-row', (x) => x.length)) === 4, 'Suche wirkt auch nach Level');
  if (shots) await p.screenshot({ path: shots + '-nach-level-390.png' });
  await p.click('[data-act=songLvl][data-v=""]'); ok(!(await p.locator('#songList .lvl-group').count()), 'Alle Level: keine Gruppen');
  ok(!errs.length, 'Keine JavaScript Fehler ' + errs.join(' | '));
  console.log('ALLE ' + n + ' SCHRITTE GRÜN (v146)'); await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
