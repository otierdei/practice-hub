// E2E ph-v149 Freigabe pro Song: Oti schaltet einen Schüler frei, der Schüler bearbeitet und ergänzt Bausteine (ohne Löschen), Oti sieht es unter Neu und holt den alten Stand zurück
const { chromium } = require('playwright');
const APP = 'http://localhost:8080/', shots = process.argv[2]; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
(async () => {
  const api = async (tok, p, b) => { const r = await fetch(APP.replace(/\/$/, '') + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP.replace(/\/$/, ''), ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); return { status: r.status, data: await r.json() }; };
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).data.token;
  const effi = (await api(t, '/api/t/student/save', { first_name: 'Effi', instrument: 'Schlagzeug', birth_year: 2000 })).data.id;
  const code = (await api(t, '/api/t/access/create', { student_id: effi, role: 'student' })).data.code;
  const sid = (await api(t, '/api/t/song/create', { title: 'Antiteza' })).data.id;
  const pid = (await api(t, '/api/t/song/part/save', { song_id: sid, title: 'Groove Strophe', notation: { sig: '4/4', bars: 1, tracks: { hh: [0, 2, 4, 6, 8, 10, 12, 14], bd: [0, 8], sn: [4, 12] } } })).data.id;
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined }); const errs = [];

  // Oti: Freigabe im Song setzen
  const tp = await b.newPage({ viewport: { width: 1440, height: 900 } }); tp.on('pageerror', (e) => errs.push(e.message));
  await tp.goto(APP); await tp.fill('#code', 'LEHRER2345XY'); await tp.press('#code', 'Enter');
  await tp.getByRole('heading', { name: 'Heute', exact: true }).waitFor();
  const openSongT = async () => { await tp.evaluate(async (id) => { await openSong(id); }, sid); await tp.getByRole('heading', { name: 'Antiteza' }).waitFor(); };
  await openSongT();
  ok(/Nur du bearbeitest diesen Song/.test(await tp.textContent('[aria-label=Freigabe]')), 'Lehrer: ohne Freigabe nur Oti');
  await tp.selectOption('#se_student', effi); await tp.click('[data-act=songEditor][data-v="1"]');
  await tp.waitForSelector('[data-act=songEditor][data-v="0"]');
  ok(/Effi darf Beats und Bausteine bearbeiten und hinzufügen/.test(await tp.textContent('[aria-label=Freigabe]')), 'Lehrer: Effi freigegeben');
  if (shots) { await tp.locator('[aria-label=Freigabe]').scrollIntoViewIfNeeded(); await tp.screenshot({ path: shots + '/v149-1-freigabe-1440.png' }); }

  // Effi: bearbeiten und hinzufügen, kein Entfernen
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(APP + '#c=' + code); await p.getByRole('heading', { name: 'Heute üben' }).waitFor();
  await p.evaluate(async (id) => { await openSong(id); }, sid); await p.getByRole('heading', { name: 'Antiteza' }).waitFor();
  ok(await p.locator('[data-act=partEdit]').count() === 1 && await p.locator('[data-act=partDelete]').count() === 0, 'Schüler: Bearbeiten ja, Entfernen nein');
  ok(await p.locator('[aria-label=Freigabe]').count() === 0, 'Schüler: keine Freigabe Verwaltung');
  await p.click('[data-act=partEdit]'); await p.waitForSelector('#partEditForm');
  ok(await p.locator('#pe_url').count() === 0 && await p.locator('#pe_ver').count() === 0, 'Schüler: kein Video Link, keine Version');
  if (shots) await p.screenshot({ path: shots + '/v149-2-schueler-bearbeiten-390.png' });
  await p.fill('#pe_title', 'Groove Strophe mit Ghost Notes');
  await p.evaluate(() => { S.nt.pe.tracks.sn = [4, 7, 12]; });
  await p.click('#partEditForm button[type=submit]'); await p.waitForSelector('#partEditForm', { state: 'detached' });
  ok(/Groove Strophe mit Ghost Notes/.test(await p.textContent('.sheet')), 'Schüler: Änderung gespeichert');
  await p.click('[data-act=ptNew]'); await p.fill('#pt_title', 'Fill in den Chorus');
  await p.evaluate(() => { S.nt.pt.tracks.t1 = [8, 9]; S.nt.pt.tracks.ft = [12, 13]; });
  if (shots) { await p.locator('#partForm').scrollIntoViewIfNeeded(); await p.screenshot({ path: shots + '/v149-3-schueler-neu-390.png' }); }
  await p.click('#partForm button[type=submit]'); await p.waitForFunction(() => S.song && S.song.parts.length === 2);
  ok(/Fill in den Chorus/.test(await p.textContent('.sheet')), 'Schüler: neuer Baustein im Song');

  // Oti: Neu, Verlauf, Zurückholen
  await tp.evaluate(async () => { S.overlay = null; S.data = await api('/api/home'); render(); }); await tp.waitForSelector('#newsCard');
  const news = await tp.textContent('#newsCard');
  ok(/Baustein geändert in Antiteza/.test(news) && /Baustein hinzugefügt in Antiteza/.test(news), 'Lehrer: beides unter Neu');
  await openSongT();
  await tp.click('[data-act=partHist]'); await tp.waitForSelector('[data-act=partRestore]');
  ok(/Stand vor der Änderung von Effi/.test(await tp.textContent('.sheet')), 'Lehrer: Verlauf mit Effis Namen');
  if (shots) await tp.screenshot({ path: shots + '/v149-4-verlauf-1440.png' });
  await tp.click('[data-act=partRestore]'); await tp.waitForFunction(() => S.song.parts.some((x) => x.title === 'Groove Strophe'));
  const r = await api(t, '/api/song', { id: sid }); const part = r.data.parts.find((x) => x.id === pid);
  ok(part.title === 'Groove Strophe' && JSON.parse(part.notation).tracks.sn.join() === '4,12', 'Lehrer: alter Stand zurück');
  // Entziehen
  await tp.click('[data-act=songEditor][data-v="0"]'); await tp.waitForSelector('#se_student');
  ok((await api(null, '/api/song', { id: sid })).status === 401 && !(await p.evaluate(async (id) => (await api('/api/song', { id })).can_edit, sid)), 'Entzogen: Effi darf nicht mehr');
  ok(!errs.length, 'Keine JavaScript Fehler ' + errs.join(' | '));
  console.log('ALLE ' + n + ' SCHRITTE GRÜN (v149)'); await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
