// E2E ph-v157 Unbestätigte Übezeit (Otis Wunsch 14.12.2026): Stille, Hintergrund und Sperrbildschirm zählen weiter,
// beim Beenden fragt die App einmal nach. Ja zählt, Nein nicht, höchstens 60 Minuten. Rückkehr nach langer Lücke fragt sofort.
const { chromium } = require('playwright');
const APP = 'http://localhost:8080', shots = process.argv[2]; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const api = async (tok, p, b) => { const r = await fetch(APP + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP, ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); return { status: r.status, data: await r.json() }; };
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).data.token;
  const st = (await api(t, '/api/t/student/save', { first_name: 'Zeit V157', instrument: 'Schlagzeug', birth_year: 2000 })).data;
  const code = (await api(t, '/api/t/access/create', { student_id: st.id, role: 'student' })).data.code;
  const sessions = async () => (await api(t, '/api/t/student', { id: st.id })).data.sessions;
  const b = await chromium.launch(); const errs = [];
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(APP + '/#c=' + code); await p.getByRole('heading', { name: 'Heute üben' }).waitFor();
  await p.evaluate(() => localStorage.setItem('ph_noDraft', '1'));
  const hide = (h) => p.evaluate((h) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => h ? 'hidden' : 'visible' }); document.dispatchEvent(new Event('visibilitychange')); }, h);
  const last = async () => { await wait(1500); const ss = await sessions(); return ss[0]; };

  // 1. Spotify im Hintergrund: 10 min gemessen, 12 min draußen; Uhr zeigt 22 min, Ja zählt 22
  await p.evaluate(() => { startPractice(null); const r = store.get('run'); r.runningSince = Date.now() - 10 * 60000; r.hb = Date.now(); store.set('run', r); GUARD.last = Date.now(); });
  await hide(true); await p.evaluate(() => { const r = store.get('run'); r.unconfSince = Date.now() - 12 * 60000; store.set('run', r); }); await hide(false);
  await p.getByText('Uhr zählt weiter').waitFor();
  ok(await p.evaluate(() => Math.round(shownElapsed(store.get('run')) / 60000)) === 22, 'Uhr zeigt gemessen plus draußen: 22 min');
  ok(await p.evaluate(() => !document.getElementById('clockRing').classList.contains('paused')), 'Uhr sieht nicht pausiert aus');
  if (shots) await p.screenshot({ path: shots + '-zaehlt-weiter-390.png' });
  await p.click('[data-act=endPractice]'); await p.locator('#unconfAsk').waitFor();
  ok(/12 min/.test(await p.textContent('#unconfAsk')), 'Frage nennt 12 min');
  await p.click('#finishForm button[type=submit]'); await p.getByText('Bitte kurz beantworten').waitFor();
  ok(await p.locator('#finishForm').count() === 1, 'Ohne Antwort wird nicht gespeichert');
  await p.click('[data-act=ucAns][data-v="1"]');
  ok(await p.getAttribute('[data-act=ucAns][data-v="1"]', 'aria-pressed') === 'true', 'Ja ist markiert');
  if (shots) await p.screenshot({ path: shots + '-frage-390.png' });
  await p.click('#finishForm button[type=submit]'); await p.getByText('min gespeichert').last().waitFor();
  let s1 = await last(); ok(s1 && s1.seconds >= 22 * 60 - 5 && s1.seconds <= 22 * 60 + 10, 'Ja: 22 min gespeichert (' + (s1 && s1.seconds) + ' s)');
  ok(/davon 12 min ohne App Ton bestätigt/.test(s1.note || ''), 'Notiz für Oti: bestätigt (' + s1.note + ')');

  // 2. Stille ohne App Ton, Nein: nur gemessen
  await p.evaluate(() => { startPractice(null); const r = store.get('run'); r.runningSince = Date.now() - 8 * 60000; r.hb = Date.now(); store.set('run', r); GUARD.last = Date.now() - 5 * 60000 - 500; });
  await p.getByText('Gerade läuft kein Ton aus der App').waitFor();
  await p.click('[data-act=endPractice]'); await p.locator('#unconfAsk').waitFor();
  await p.click('[data-act=ucAns][data-v="0"]'); await p.click('#finishForm button[type=submit]'); await p.getByText('min gespeichert').last().waitFor();
  s1 = await last(); ok(s1.seconds >= 3 * 60 - 5 && s1.seconds <= 3 * 60 + 10, 'Nein: nur 3 gemessene min (' + s1.seconds + ' s)');
  ok(/5 min ohne App Ton nicht gezählt/.test(s1.note || ''), 'Notiz: nicht gezählt');

  // 3. Obergrenze 60 min
  await p.evaluate(() => { startPractice(null); const r = store.get('run'); r.runningSince = Date.now() - 5 * 60000; r.hb = Date.now(); store.set('run', r); GUARD.last = Date.now(); pauseRun(r, 'hidden'); const q = store.get('run'); q.unconfSince = Date.now() - 3 * 3600000 + 60000; store.set('run', q); openOverlay(practiceView); });
  ok(await p.evaluate(() => unconfMs(store.get('run'))) === 60 * 60000, 'Unbestätigt höchstens 60 min');
  await p.getByText('Uhr angehalten').waitFor(); ok(true, 'Hinweis bei voller Grenze');

  // 4. Rückkehr nach über 30 min draußen (unter 3 Stunden): Abschluss mit Frage statt stillem Speichern
  await p.evaluate(() => { const r = store.get('run'); r.hb = Date.now() - 45 * 60000; r.unconf = 0; r.unconfSince = Date.now() - 45 * 60000; store.set('run', r); S.overlay = null; render(); });
  await p.locator('#unconfAsk').waitFor({ timeout: 4000 });
  ok(/45 min/.test(await p.textContent('#unconfAsk')), 'Nach 45 min Spotify: Frage nach 45 min');
  await p.click('[data-act=ucAns][data-v="1"]'); await p.click('#finishForm button[type=submit]'); await p.getByText('min gespeichert').last().waitFor();
  s1 = await last(); ok(s1.seconds >= 50 * 60 - 5 && s1.seconds <= 50 * 60 + 10, '5 gemessen plus 45 bestätigt (' + s1.seconds + ' s)');

  // 5. Kurze Lücke unter einer Minute: keine Frage, zählt
  await p.evaluate(() => { startPractice(null); const r = store.get('run'); r.runningSince = Date.now() - 3 * 60000; r.hb = Date.now(); store.set('run', r); GUARD.last = Date.now(); });
  await hide(true); await p.evaluate(() => { const r = store.get('run'); r.unconfSince = Date.now() - 30000; store.set('run', r); }); await hide(false);
  await p.click('[data-act=endPractice]'); await p.locator('#finishForm').waitFor();
  ok(await p.locator('#unconfAsk').count() === 0, 'Lücke unter 1 min: keine Frage');
  await p.click('#finishForm button[type=submit]'); await p.getByText('min gespeichert').last().waitFor();
  s1 = await last(); ok(s1.seconds >= 3 * 60 + 25, 'Kurze Lücke zählt mit (' + s1.seconds + ' s)');

  // 6. Aufwärmen ohne Klick: unbestätigt, nicht 0
  await p.evaluate(() => { S.data.assignments.push({ id: 'wu157', free_text: 'Aufwärmen E2E', category: 'Aufwärmen', status: 'offen', minutes_per_day: 5 }); startPractice('wu157'); });
  await wait(1300); await p.evaluate(() => { const r = store.get('run'); r.unconfSince = Date.now() - 4 * 60000; store.set('run', r); });
  ok(await p.evaluate(() => unconfMs(store.get('run')) >= 4 * 60000 - 1000), 'Aufwärmen ohne Ton sammelt unbestätigte Zeit');
  await p.evaluate(() => { store.del('run'); stopTick(); S.overlay = null; render(); });

  ok(!errs.length, 'Keine JavaScript Fehler ' + errs.join(' | '));
  console.log('ALLE ' + n + ' SCHRITTE GRÜN (v157)'); await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
