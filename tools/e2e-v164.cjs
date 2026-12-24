// E2E ph-v164 Fehlerprüfung: Geschwister am selben Gerät, Kaltstart beim Zurückkommen, Kurs in der Schülerakte, alte Anmeldung wirft neue nicht raus
const { chromium } = require('playwright');
const APP = process.env.APP || 'http://localhost:8080'; let n = 0, bad = 0;
const ok = (c, m) => { n++; if (!c) { bad++; console.error('FEHLER Schritt ' + n + ': ' + m); } else console.log('ok ' + n + ' ' + m); };
const api = async (tok, p, b) => { const r = await fetch(APP + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP, ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); return { status: r.status, data: await r.json() }; };
(async () => {
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).data.token;
  const neu = async (first_name) => { const id = (await api(t, '/api/t/student/save', { first_name, birth_year: 1990, instrument: 'Schlagzeug' })).data.id; const code = (await api(t, '/api/t/access/create', { student_id: id, role: 'student' })).data.code; const aid = (await api(t, '/api/t/assignment/add', { student_id: id, free_text: 'Aufgabe ' + first_name })).data.id; return { id, code, aid }; };
  const secs = async (id) => (await api(t, '/api/t/student', { id })).data.sessions.reduce((x, s) => x + s.seconds, 0);
  const A = await neu('Emil'), B = await neu('Frida'), C = await neu('Greta');
  const b = await chromium.launch(), errs = [];
  const page = async () => { const c = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' }); const p = await c.newPage(); p.on('pageerror', (e) => errs.push(e.message)); await p.goto(APP); return p; };
  const login = async (p, code, want) => { await p.fill('#code', code); await p.press('#code', 'Enter'); await p.waitForFunction((w) => typeof S !== 'undefined' && S.data && S.data.student && S.data.student.id === w, want); };
  const sess = (cid, assignment_id, seconds) => ({ client_id: cid, assignment_id, started_at: new Date(Date.now() - seconds * 1000).toISOString(), ended_at: new Date().toISOString(), local_date: new Date().toISOString().slice(0, 10), seconds, bpm_reached: null, feeling: null, note: null });

  // 1) Emil übt offline und beendet normal, meldet sich ab, Frida meldet sich am selben Gerät an
  let p = await page(); await login(p, A.code, A.id);
  await p.route('**/api/session/add', (r) => r.abort());
  const ueben = async (aid, sec) => { await p.evaluate((a) => startPractice(a), aid); await p.evaluate((s) => { const r = store.get('run'); r.runningSince -= s * 1000; store.set('run', r); }, sec); await p.click('[data-act=endPractice]'); await p.click('#finishForm button[type=submit]'); await p.waitForFunction(() => !localStorage.getItem('run') || !store.get('run', null)); };
  await ueben(A.aid, 300); await p.waitForTimeout(300); await ueben(null, 120); await p.waitForTimeout(300);
  ok(await p.evaluate(() => store.get('outbox', []).length) === 2, 'zwei Sitzungen warten auf Internet');
  await p.evaluate(async () => { try { await api('/api/logout'); } catch (e) {} logoutLocal(); }); await p.waitForSelector('#code');
  await p.unroute('**/api/session/add');
  await login(p, B.code, B.id); await p.evaluate(() => flushOutbox()); await p.waitForTimeout(800);
  ok(await secs(B.id) === 0, 'Fridas Konto bekommt keine Übungszeit von Emil');
  ok(await p.evaluate(() => allSessions().length) === 0, 'Frida sieht Emils wartende Zeit nicht als ihre');
  await p.evaluate(async () => { try { await api('/api/logout'); } catch (e) {} logoutLocal(); }); await p.waitForSelector('#code');
  await login(p, A.code, A.id); await p.evaluate(() => flushOutbox()); await p.waitForTimeout(800);
  ok(await secs(A.id) >= 420, 'Emils Zeit kommt vollständig an, sobald er sich wieder anmeldet: ' + await secs(A.id));

  // 2) Laufende Übung von Emil, Frida meldet sich an
  await p.evaluate((a) => startPractice(a), A.aid); await p.evaluate(() => { const r = store.get('run'); r.runningSince -= 200000; store.set('run', r); });
  const vorher = await secs(A.id);
  await p.evaluate((c) => doLogin(c), B.code); await p.waitForFunction((w) => S.data && S.data.student && S.data.student.id === w, B.id); await p.waitForTimeout(500);
  ok(await p.evaluate(() => !store.get('run', null)), 'Emils laufende Übung läuft bei Frida nicht weiter');
  await p.evaluate((c) => doLogin(c), A.code); await p.waitForFunction((w) => S.data && S.data.student && S.data.student.id === w, A.id); await p.evaluate(() => flushOutbox()); await p.waitForTimeout(800);
  ok(await secs(A.id) >= vorher + 200 && await secs(B.id) === 0, 'die Zeit gehört weiter Emil');

  // 3) App war 40 min zu, Lücke unbestätigt, Netz ist langsam: Abschluss Frage statt Absturz
  p = await page(); await login(p, C.code, C.id);
  await p.evaluate((aid) => { const n = Date.now(), m = 60000; store.set('run', { cid: 'kalt-1', assignment_id: aid, part: null, startedAt: new Date(n - 50 * m).toISOString(), accumulated: 5 * m, runningSince: null, paused: 'away', hb: n - 40 * m, unconfSince: n - 40 * m, bpm: 80 }); }, C.aid);
  errs.length = 0;
  await p.route('**/api/home', async (r) => { await new Promise((x) => setTimeout(x, 4000)); await r.continue(); });
  await p.reload(); await p.waitForTimeout(3000);
  ok(!errs.length, 'keine Fehler beim langsamen Kaltstart: ' + errs.slice(0, 2).join(' | '));
  await p.waitForSelector('#finishForm', { timeout: 8000 }).catch(() => {});
  ok(await p.locator('#finishForm').count() === 1 && /Aufgabe Greta/.test(await p.textContent('body')), 'danach kommt die Abschluss Frage mit der richtigen Aufgabe');

  // 4) Schülerakte: neuer Link, sperren, Akte bearbeiten behalten den Kurs
  p = await page(); await p.fill('#code', 'LEHRER2345XY'); await p.press('#code', 'Enter'); await p.waitForFunction(() => S.role === 'teacher' && S.data);
  await p.evaluate((id) => openStudent(id), C.id); await p.waitForFunction(() => S.file && S.file.course && S.overlay === studentFileView);
  p.on('dialog', (d) => d.accept());
  await p.evaluate(() => { for (const d of document.querySelectorAll('details')) d.open = true; });
  await p.locator('[data-act=newAccess]').first().evaluate((e) => e.click()); await p.waitForTimeout(700);
  ok(await p.evaluate(() => !!(S.file && S.file.course)), 'Kurs bleibt nach neuem Zugang');
  await p.evaluate((id) => openStudent(id), C.id); await p.waitForTimeout(500);
  await p.locator('[data-act=revoke]').first().evaluate((e) => e.click()); await p.waitForTimeout(700);
  ok(await p.evaluate(() => !!(S.file && S.file.course)), 'Kurs bleibt nach dem Sperren eines Zugangs');

  // 5) Beat Editor: Takt leeren nimmt Triolen und Betonungen mit, Taktart wechseln lässt keine alten Betonungen übrig
  await p.evaluate(() => { S.overlay = null; S.tab = 'bibliothek'; render(); }); await p.click('[data-act=newExercise]'); await p.click('[data-act=addBeat]'); await p.waitForSelector('.nt-editor');
  const ed = await p.evaluate(() => { const id = document.querySelector('.nt-editor').id, n = S.nt[id]; DrumNotation.setTuplet(n, 1, '16'); DrumNotation.tupToggle(n, 'sn', 1, 2); DrumNotation.setDyn(n, 'sn', 0, 'a'); n.stick[0] = 'R'; document.querySelector('[data-nt-act=clear][data-nt-id="' + id + '"]').click(); return { noten: Object.values(n.tracks).flat().length, triolen: Object.keys(n.tupn).length, dyn: Object.keys(n.dyn).length, stick: Object.keys(n.stick).length }; });
  ok(Object.values(ed).every((x) => x === 0), 'Takt leeren leert alles: ' + JSON.stringify(ed));
  const sig = await p.evaluate(() => { const id = document.querySelector('.nt-editor').id, n = S.nt[id]; DrumNotation.setDyn(n, 'sn', 4, 'a'); const c = document.querySelector('#' + id + ' [data-nt-ctl=sig]'); c.value = '3/4'; c.dispatchEvent(new Event('change', { bubbles: true })); DrumNotation.toggle(n, 'sn', 4); return [n.sig, DrumNotation.dynOf(n, 'sn', 4)]; });
  ok(sig[0] === '3/4' && sig[1] === '', 'neue Note nach Taktart Wechsel ohne alte Betonung: ' + sig.join(','));

  // 6) Eine späte Antwort auf eine alte Anmeldung wirft die neue nicht raus
  await p.evaluate(() => { const alt = S.token; S.token = 'abgelaufen'; window.__alt = api('/api/home').catch(() => {}); S.token = alt; }); await p.evaluate(() => window.__alt); await p.waitForTimeout(200);
  ok(await p.evaluate(() => S.role) === 'teacher', 'alte 401 Antwort meldet die aktuelle Anmeldung nicht ab');
  errs.length && console.log('JS Fehler gesamt: ' + [...new Set(errs)].join(' | '));
  ok(!errs.length, 'keine JavaScript Fehler');
  await b.close(); if (bad) { console.error(bad + ' von ' + n + ' SCHRITTEN ROT'); process.exit(1); } console.log('ALLE ' + n + ' SCHRITTE GRÜN (v164)');
})().catch((e) => { console.error('FEHLER', e); process.exit(1); });
