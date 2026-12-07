// E2E ph-v151 Schlagzeug und Gitarre (07.12.2026, Otis Wunsch für Andrei): oben umschalten, Aufgaben pro Instrument getrennt
const { chromium } = require('playwright');
const APP = 'http://localhost:8080/', shots = process.argv[2]; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
(async () => {
  const api = async (tok, p, b) => { const r = await fetch(APP.replace(/\/$/, '') + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP.replace(/\/$/, ''), ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); return { status: r.status, data: await r.json() }; };
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).data.token;
  const sid = (await api(t, '/api/t/student/save', { first_name: 'Andreas', instrument: 'Schlagzeug und Gitarre', birth_year: 2008, weekday: 1, lesson_time: '17:40' })).data.id;
  const code = (await api(t, '/api/t/access/create', { student_id: sid, role: 'student' })).data.code;
  await api(t, '/api/t/assignments/new', { student_id: sid, mode: 'drums', items: [{ free_text: 'Paradiddles 80 bpm' }] });
  await api(t, '/api/t/assignments/new', { student_id: sid, mode: 'guitar', items: [{ free_text: 'Akkorde G C D wechseln' }] });
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined }); const errs = [];

  // Schüler am Handy
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(APP + '#c=' + code); await p.getByRole('heading', { name: 'Heute üben' }).waitFor();
  const sw = p.locator('.instr-sw');
  ok(await sw.count() === 1, 'Schüler: Umschalter oben sichtbar');
  ok(await p.evaluate(() => document.querySelector('main').firstElementChild.classList.contains('instr-sw')), 'Schüler: Umschalter ganz oben');
  ok(await p.locator('[data-act=instrMode][data-v=drums]').getAttribute('aria-pressed') === 'true', 'Schüler: startet mit Drums');
  let txt = await p.textContent('main');
  ok(/Paradiddles/.test(txt) && !/Akkorde G C D/.test(txt), 'Drums: nur Schlagzeug Aufgaben');
  ok(await p.locator('nav [data-tab=stimmen]').count() === 0, 'Drums: kein Stimmen Reiter');
  if (shots) await p.screenshot({ path: shots + '/v151-1-drums-390.png' });
  // Schnell: Gitarre ist schon vorgeladen, auch bei langsamem Netz sofort da
  await p.waitForTimeout(1500);
  await p.route('**/api/**', async (r) => { await new Promise((ok2) => setTimeout(ok2, 2500)); await r.continue().catch(() => {}); });
  const t0 = Date.now(); await p.click('[data-act=instrMode][data-v=guitar]');
  await p.waitForFunction(() => /Akkorde G C D/.test(document.querySelector('main').textContent));
  ok(Date.now() - t0 < 1000, 'Umschalten sofort trotz langsamem Netz: ' + (Date.now() - t0) + ' ms');
  await p.unroute('**/api/**'); await p.waitForTimeout(3000);
  await p.waitForFunction(() => document.querySelector('[data-act=instrMode][data-v=guitar]').getAttribute('aria-pressed') === 'true');
  txt = await p.textContent('main');
  ok(/Akkorde G C D/.test(txt) && !/Paradiddles/.test(txt), 'Gitarre: nur Gitarren Aufgaben');
  ok(await p.locator('nav [data-tab=stimmen]').count() === 1, 'Gitarre: Stimmen Reiter da');
  if (shots) await p.screenshot({ path: shots + '/v151-2-gitarre-390.png' });
  await p.reload(); await p.getByRole('heading', { name: 'Heute üben' }).waitFor();
  ok(await p.locator('[data-act=instrMode][data-v=guitar]').getAttribute('aria-pressed') === 'true' && /Akkorde G C D/.test(await p.textContent('main')), 'Wahl bleibt nach Neuladen');
  await p.click('nav [data-tab=songs]'); await p.waitForTimeout(400);
  ok(await p.locator('.instr-sw').count() === 1, 'Umschalter auch im Songs Reiter');

  // Oti in der Stunde
  const tp = await b.newPage({ viewport: { width: 1440, height: 900 } }); tp.on('pageerror', (e) => errs.push(e.message));
  await tp.goto(APP); await tp.fill('#code', 'LEHRER2345XY'); await tp.press('#code', 'Enter');
  await tp.getByRole('heading', { name: 'Heute', exact: true }).waitFor();
  await tp.evaluate(async (id) => { await openStudent(id); }, sid); await tp.getByRole('heading', { name: 'Andreas', level: 1 }).waitFor();
  ok(await tp.locator('.instr-sw').count() === 1, 'Lehrer Akte: Umschalter da');
  ok(/Schlagzeug und Gitarre/.test(await tp.textContent('main, .sheet, body')), 'Lehrer Akte: echtes Instrument im Kopf');
  await tp.click('[data-act=instrMode][data-v=guitar]');
  await tp.waitForFunction(() => /Akkorde G C D/.test(document.body.textContent) && !document.querySelector('.instr-sw.busy'));
  txt = await tp.textContent('body');
  ok(/Akkorde G C D/.test(txt) && !/Paradiddles/.test(txt), 'Lehrer Akte Gitarre: nur Gitarren Hausaufgaben');
  await tp.click('.sheet [data-act=lesson]'); await tp.waitForSelector('[data-act=closeLesson]');
  ok(await tp.locator('[data-act=instrMode][data-v=guitar]').getAttribute('aria-pressed') === 'true', 'Stunde übernimmt Gitarre');
  if (shots) await tp.screenshot({ path: shots + '/v151-3-stunde-gitarre-1440.png' });
  // Neue Hausaufgabe im Gitarrenmodus gehört zur Gitarre
  await tp.evaluate(async () => { await assignNow({ free_text: 'Strumming Muster 1', minutes_per_day: 10 }); openOverlay(lessonView); });
  const home = (await api(null, '/api/login', { code })).data.token;
  const gu = (await api(home, '/api/home', { mode: 'guitar' })).data, dr = (await api(home, '/api/home', { mode: 'drums' })).data;
  ok(gu.assignments.some((a) => a.free_text === 'Strumming Muster 1') && !dr.assignments.some((a) => a.free_text === 'Strumming Muster 1'), 'Neue Aufgabe in der Stunde landet bei Gitarre');
  // Umordnen in der Hausaufgabe
  const aid = gu.assignments.find((a) => a.free_text === 'Strumming Muster 1').id;
  await tp.evaluate((id) => { S.asgEdit = null; S.asgId = id; S.asgFrom = S.overlay; openOverlay(assignmentDetailView); }, aid);
  await tp.waitForSelector('[data-act=asgInstr]');
  ok(await tp.locator('[data-act=asgInstr][data-v=guitar]').getAttribute('aria-pressed') === 'true', 'Hausaufgabe zeigt Gitarre');
  await tp.click('[data-act=asgInstr][data-v=drums]'); await tp.waitForSelector('[data-act=closeLesson]');
  ok(!/Strumming Muster 1/.test(await tp.textContent('body')), 'Nach Verschieben aus der Gitarrenansicht weg');
  ok((await api(home, '/api/home', { mode: 'drums' })).data.assignments.some((a) => a.free_text === 'Strumming Muster 1'), 'Jetzt bei Drums');
  // Schüleransicht aus der Stunde
  await tp.click('.sheet [data-act=preview]'); await tp.waitForSelector('.preview-bar');
  ok(await tp.locator('.instr-sw').count() === 1 && /Akkorde G C D/.test(await tp.textContent('main')), 'Vorschau: Gitarre mit Umschalter');
  await tp.click('[data-act=instrMode][data-v=drums]');
  await tp.waitForFunction(() => /Paradiddles/.test(document.querySelector('main').textContent));
  ok(/Paradiddles/.test(await tp.textContent('main')) && !/Akkorde G C D/.test(await tp.textContent('main')), 'Vorschau: Drums umgeschaltet');

  // Dunkelmodus Bildschirm
  if (shots) { const d = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: 'dark' }); await d.goto(APP + '#c=' + code); await d.getByRole('heading', { name: 'Heute üben' }).waitFor(); await d.screenshot({ path: shots + '/v151-4-dunkel-390.png' }); }

  // Nur ein Instrument: kein Umschalter
  const solo = (await api(t, '/api/t/student/save', { first_name: 'Solo', instrument: 'Schlagzeug', birth_year: 2000 })).data.id;
  const sc = (await api(t, '/api/t/access/create', { student_id: solo, role: 'student' })).data.code;
  const q = await b.newPage({ viewport: { width: 390, height: 844 } }); await q.goto(APP + '#c=' + sc); await q.getByRole('heading', { name: 'Heute üben' }).waitFor();
  ok(await q.locator('.instr-sw').count() === 0, 'Ein Instrument: kein Umschalter');

  ok(!errs.length, 'Keine Seitenfehler ' + errs.join(' | '));
  await b.close(); console.log('ALLE ' + n + ' SCHRITTE GRÜN');
})().catch((e) => { console.error(e); process.exit(1); });
