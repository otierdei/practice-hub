// E2E ph-v158: "Weiter üben" im Abschlussfenster nach Zeit außerhalb der App (Fehler aus v157, gefunden 21.12.2026).
// Vorher: Nach über 30 min draußen schloss die App die Sitzung eine Sekunde nach "Weiter üben" selbst ab und speicherte nur die gemessene Zeit.
// Nach normalem Beenden blieb die Uhr nach "Weiter üben" stehen.
const { chromium } = require('playwright');
const APP = 'http://localhost:8080'; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const api = async (tok, p, b) => { const r = await fetch(APP + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP, ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); return { status: r.status, data: await r.json() }; };
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).data.token;
  const st = (await api(t, '/api/t/student/save', { first_name: 'Zeit V158', instrument: 'Schlagzeug', birth_year: 2000 })).data;
  const code = (await api(t, '/api/t/access/create', { student_id: st.id, role: 'student' })).data.code;
  const sessions = async () => (await api(t, '/api/t/student', { id: st.id })).data.sessions;
  const b = await chromium.launch(); const errs = [];
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage(); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(APP + '/#c=' + code); await p.getByRole('heading', { name: 'Heute üben' }).waitFor();
  await p.evaluate(() => localStorage.setItem('ph_noDraft', '1'));

  // 1. Rückkehr nach 45 min Spotify: Abschlussfenster kommt, Schüler tippt "Weiter üben"
  await p.evaluate(() => { startPractice(null); const r = store.get('run'); r.runningSince = Date.now() - 5 * 60000; r.hb = Date.now(); store.set('run', r); GUARD.last = Date.now(); pauseRun(r, 'hidden'); const q = store.get('run'); q.hb = Date.now() - 45 * 60000; q.unconfSince = Date.now() - 45 * 60000; store.set('run', q); S.overlay = null; render(); });
  await p.locator('#unconfAsk').waitFor({ timeout: 4000 });
  await p.click('[data-act=backToPractice]'); await wait(2500);
  ok(await p.evaluate(() => !!store.get('run', null)), 'Sitzung läuft nach "Weiter üben" weiter (wird nicht selbst abgeschlossen)');
  ok(await p.evaluate(() => !!store.get('run').runningSince), 'Uhr misst wieder');
  ok((await sessions()).length === 0, 'Nichts heimlich gespeichert');
  await p.click('[data-act=endPractice]'); await p.locator('#unconfAsk').waitFor();
  ok(/45 min/.test(await p.textContent('#unconfAsk')), 'Frage nennt weiter die 45 min');
  await p.click('[data-act=ucAns][data-v="1"]'); await p.click('#finishForm button[type=submit]'); await p.getByText('min gespeichert').last().waitFor();
  await wait(1500); let s = (await sessions())[0];
  ok(s && s.seconds >= 50 * 60 - 5 && s.seconds <= 50 * 60 + 15, '5 gemessen plus 45 bestätigt gespeichert (' + (s && s.seconds) + ' s)');

  // 2. Normales Beenden nach 12 min draußen, dann "Weiter üben": Uhr steht nicht
  await p.evaluate(() => { startPractice(null); const r = store.get('run'); r.runningSince = Date.now() - 10 * 60000; r.hb = Date.now(); store.set('run', r); GUARD.last = Date.now(); pauseRun(r, 'hidden'); const q = store.get('run'); q.unconfSince = Date.now() - 12 * 60000; store.set('run', q); openOverlay(practiceView); tickTimer = setInterval(updateClock, 250); });
  await p.click('[data-act=endPractice]'); await p.locator('#unconfAsk').waitFor();
  await p.click('[data-act=backToPractice]'); await wait(1500);
  ok(await p.evaluate(() => !document.getElementById('clockRing').classList.contains('paused')), 'Uhr läuft nach "Weiter üben"');
  const a = await p.evaluate(() => shownElapsed(store.get('run'))); await wait(2100); const b2 = await p.evaluate(() => shownElapsed(store.get('run')));
  ok(b2 - a >= 1500, 'Uhr zählt hoch');
  await p.evaluate(() => { store.del('run'); stopTick(); S.overlay = null; render(); });

  ok(!errs.length, 'Keine JavaScript Fehler ' + errs.join(' | '));
  console.log('ALLE ' + n + ' SCHRITTE GRÜN (v158)'); await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
