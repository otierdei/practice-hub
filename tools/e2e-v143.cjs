// E2E ph-v143 Übezeit sichern: Zwischenstand an den Server, Rausgehen verliert nichts, liegengebliebene Sitzung wird gespeichert, Video im Vollbild fragt nach
const { chromium } = require('playwright');
const APP = 'http://localhost:8080', shots = process.argv[2]; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const api = async (tok, p, b) => { const r = await fetch(APP + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP, ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); return { status: r.status, data: await r.json() }; };
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).data.token;
  const st = (await api(t, '/api/t/student/save', { first_name: 'Zeit V143', instrument: 'Schlagzeug', birth_year: 2000 })).data;
  const code = (await api(t, '/api/t/access/create', { student_id: st.id, role: 'student' })).data.code;
  const sessions = async () => (await api(t, '/api/t/student', { id: st.id })).data.sessions;
  const b = await chromium.launch(); const errs = [];
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const open = async () => { const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(e.message)); await p.goto(APP + '/#c=' + code); await p.getByRole('heading', { name: 'Heute üben' }).waitFor(); return p; };
  let p = await open();

  // 1. Zwischenstand: nach 90 Sekunden liegt die Sitzung schon auf dem Server, ohne Speichern
  await p.evaluate(() => { startPractice(null); const r = store.get('run'); r.runningSince = Date.now() - 90000; r.hb = Date.now(); store.set('run', r); GUARD.last = Date.now(); });
  await wait(2500);
  let ss = await sessions(); ok(ss.length === 1 && ss[0].seconds >= 90 && ss[0].seconds < 100, 'Zwischenstand auf dem Server: ' + (ss[0] && ss[0].seconds) + ' s');

  // 2. Mittendrin rausgehen (App schließen): Stand bis dahin bleibt
  await p.evaluate(() => { const r = store.get('run'); r.runningSince = Date.now() - 200000; store.set('run', r); });
  await p.close({ runBeforeUnload: true }); await wait(1500);
  ss = await sessions(); ok(ss.length === 1 && ss[0].seconds >= 200, 'Nach dem Schließen gespeichert: ' + ss[0].seconds + ' s');

  // 3. Liegengebliebene Sitzung: beim nächsten Öffnen nach über 30 Minuten automatisch abgeschlossen
  p = await open();
  await p.evaluate(() => { const r = store.get('run'); r.hb = Date.now() - 31 * 60000; if (r.unconfSince) r.unconfSince = Date.now() - 4 * 3600000; store.set('run', r); }); // ph-v157: über 3 Stunden weg = vergessen, nur gemessene Zeit
  await p.waitForFunction(() => !store.get('run', null), null, { timeout: 5000 });
  await p.getByText(/min von der letzten Sitzung gespeichert/).waitFor();
  if (shots) await p.screenshot({ path: shots + '-abgeschlossen-390.png' });
  await wait(1500); ss = await sessions();
  ok(ss.length === 1 && ss[0].seconds >= 200, 'Liegengebliebene Sitzung abgeschlossen, keine doppelte: ' + ss.length + ' Sitzung, ' + ss[0].seconds + ' s');
  await p.evaluate(() => { startPractice('x'); });
  ok(!(await p.getByText('Erst die laufende Sitzung beenden').count()), 'Neue Aufgabe ist nicht blockiert');
  await p.evaluate(() => { store.del('run'); stopTick(); S.overlay = null; render(); });

  // 4. Video im Vollbild (App im Hintergrund, während Video läuft): Zeit zählt automatisch, ohne Frage (ph-v144)
  await p.evaluate(() => { startPractice(null); openOverlay(practiceView); GUARD.yt.set(window, 1); GUARD.ytRemain = null; });
  await wait(1200);
  await p.evaluate(() => { guardHide(); const r = store.get('run'); r.vidSince = Date.now() - 5 * 60000; store.set('run', r); GUARD.yt.clear(); });
  ok(await p.evaluate(() => store.get('run').paused) === 'vid', 'Verlassen mit laufendem Video: Video Pause');
  await wait(1300);
  let r4 = await p.evaluate(() => ({ el: runElapsed(store.get('run')), on: !!store.get('run').runningSince, ask: !!document.getElementById('extAsk') }));
  ok(r4.el >= 5 * 60000 && r4.on && !r4.ask, 'Zurück: 5 min automatisch gezählt, Uhr läuft weiter, keine Frage (' + Math.round(r4.el / 1000) + ' s)');
  if (shots) await p.screenshot({ path: shots + '-video-auto-390.png' });

  // 5. Höchstens die Restlaufzeit des Videos
  await p.evaluate(() => { const r = store.get('run'); r.accumulated = 0; r.runningSince = Date.now(); store.set('run', r); GUARD.yt.set(window, 1); GUARD.ytRemain = 90000; });
  await wait(1100);
  await p.evaluate(() => { guardHide(); const r = store.get('run'); r.vidSince = Date.now() - 10 * 60000; store.set('run', r); GUARD.yt.clear(); });
  await wait(1300);
  r4 = await p.evaluate(() => runElapsed(store.get('run')));
  ok(r4 >= 120000 && r4 < 135000, 'Begrenzt auf Restlaufzeit plus 30 s: ' + Math.round(r4 / 1000) + ' s');

  // 6. App eingefroren während Video (kein Herzschlag): Uhr zählt durch
  await p.evaluate(() => { const r = store.get('run'); r.accumulated = 0; r.runningSince = Date.now() - 40000; r.hb = Date.now() - 30000; store.set('run', r); GUARD.ytAtHb = true; GUARD.ytRemain = null; GUARD.yt.set(window, 1); });
  await wait(1300);
  r4 = await p.evaluate(() => ({ el: runElapsed(store.get('run')), on: !!store.get('run').runningSince }));
  ok(r4.on && r4.el >= 40000, 'Herzschlag Lücke mit Video: läuft weiter, Lücke zählt (' + Math.round(r4.el / 1000) + ' s)');
  await p.evaluate(() => GUARD.yt.clear());

  // 7. Link nach außen fragt weiterhin
  // ph-v157: Link nach außen sammelt unbestätigte Zeit, Frage erst beim Beenden
  await p.evaluate(() => { const r = store.get('run'); pauseRun(r, 'ext'); r.unconfSince = Date.now() - 3 * 60000; store.set('run', r); openOverlay(practiceView); });
  await p.waitForSelector('#pausedNote'); ok(!(await p.$('#extAsk')) && /außerhalb der App/.test(await p.textContent('#pausedNote')), 'Externer Link: unbestätigte Zeit, keine Zwischenfrage');
  ok(!errs.length, 'Keine JavaScript Fehler ' + errs.join(' | '));
  console.log('ALLE ' + n + ' SCHRITTE GRÜN (v143/v144)'); await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
