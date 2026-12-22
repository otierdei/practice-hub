// E2E ph-v142 Setlists: Samstag und Sonntag getrennt, zugeklappt, Lobpreis Schüler antworten, ob sie spielen
const { chromium } = require('playwright');
const APP = 'http://localhost:8080/', shots = process.argv[2]; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
(async () => {
  const api = async (tok, p, b) => { const r = await fetch(APP.replace(/\/$/, '') + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP.replace(/\/$/, ''), ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); return { status: r.status, data: await r.json() }; };
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).data.token;
  await api(t, '/api/t/songs/sync');
  const mk = async (name, worship) => { const r = (await api(t, '/api/t/student/save', { first_name: name, instrument: 'Schlagzeug', birth_year: 2000 })).data; if (worship) await api(t, '/api/t/student/worship', { id: r.id, on: true }); return (await api(t, '/api/t/access/create', { student_id: r.id, role: 'student' })).data.code; };
  const lob = await mk('Lobi V142', true), nolob = await mk('Ohne V142', false);
  const b = await chromium.launch(); const errs = [];
  const page = async (code) => { const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); p.on('pageerror', (e) => errs.push(e.message)); await p.goto(APP + '#c=' + code); await p.getByRole('heading', { name: 'Heute üben' }).waitFor(); return p; };

  // Schüler ohne Lobpreis: keine Frage, keine Setlist
  const o = await page(nolob);
  ok(await o.locator('.setq').count() === 0 && await o.locator('.sunday-card').count() === 0, 'Ohne Lobpreis: Startseite ohne Frage und Setlist');
  await o.click('nav [data-tab=songs]'); await o.getByRole('heading', { name: 'Songs', exact: true }).waitFor();
  ok(await o.locator('.setq, details.setlist').count() === 0, 'Ohne Lobpreis: Songs Reiter ohne Setlist');

  // Lobpreis Schüler: Frage statt großer Karte
  const p = await page(lob);
  ok(/Spielst du am Wochenende/.test(await p.textContent('.setq')), 'Lobpreis: Frage auf der Startseite');
  if (shots) await p.screenshot({ path: shots + '-start-frage-390.png' });
  await p.click('nav [data-tab=songs]'); await p.getByRole('heading', { name: 'Songs', exact: true }).waitFor();
  const opts = await p.$$eval('.setq [data-act=setAns]', (x) => x.map((y) => y.textContent));
  ok(opts.join('|') === 'Ja, Samstag|Ja, Sonntag|Beide|Nein', 'Antworten: ' + opts.join(', '));
  ok(await p.locator('details.setlist').count() === 0, 'Vor der Antwort keine Setlist');
  if (shots) await p.screenshot({ path: shots + '-songs-frage-390.png' });
  await p.click('.setq [data-act=setAns][data-v=sun]'); await p.waitForSelector('details.setlist');
  ok(await p.locator('details.setlist').count() === 1 && /Setlist Sonntag/.test(await p.textContent('details.setlist summary')), 'Ja, Sonntag: nur Sonntags Setlist');
  ok(!(await p.getAttribute('details.setlist', 'open')) && !(await p.isVisible('details.setlist .list')), 'Setlist ist zugeklappt');
  if (shots) await p.screenshot({ path: shots + '-songs-zu-390.png' });
  await p.click('details.setlist summary'); await p.waitForSelector('details.setlist .list .item');
  ok(await p.locator('details.setlist .item').count() === 6, 'Ein Klick öffnet sie mit 6 Songs');
  if (shots) await p.screenshot({ path: shots + '-songs-offen-390.png' });
  await p.reload(); await p.getByRole('heading', { name: 'Heute üben' }).waitFor();
  ok(/Setlist Sonntag/.test(await p.textContent('.sunday-card')) && await p.locator('.setq').count() === 0, 'Antwort gespeichert, Startseite zeigt kleine Karte Sonntag');
  await p.click('nav [data-tab=songs]'); await p.getByRole('heading', { name: 'Songs', exact: true }).waitFor();
  await p.click('details.setlist summary'); await p.click('[data-act=setChange]'); await p.waitForSelector('.setq');
  await p.click('.setq [data-act=setAns][data-v=no]'); await p.waitForTimeout(300);
  ok(await p.locator('.setq, details.setlist').count() === 0, 'Nein: Frage und Setlist verschwinden');
  await p.click('nav [data-tab=ueben]'); await p.waitForTimeout(200);
  ok(await p.locator('.setq, .sunday-card').count() === 0, 'Nein: auch auf der Startseite nichts');
  await p.evaluate(async () => { await api('/api/my/setlist', { weekend: S.songs.weekend.key, answer: 'both' }); S.songs = await api('/api/songs'); });
  await p.click('nav [data-tab=songs]'); await p.waitForSelector('details.setlist');
  ok(await p.locator('details.setlist').count() === 2, 'Beide: zwei zugeklappte Setlists');

  // Lehrer: beide Setlists zugeklappt, keine Frage
  const tp = await b.newPage({ viewport: { width: 1440, height: 900 } }); tp.on('pageerror', (e) => errs.push(e.message));
  await tp.goto(APP); await tp.fill('#code', 'LEHRER2345XY'); await tp.press('#code', 'Enter');
  await tp.getByRole('heading', { name: 'Heute', exact: true }).waitFor();
  await tp.click('nav [data-tab=bibliothek]'); await tp.click('.seg [data-tab=songs]'); await tp.waitForSelector('details.setlist');
  const sums = await tp.$$eval('details.setlist summary', (x) => x.map((y) => y.textContent));
  ok(sums.length === 2 && /Samstag/.test(sums[0]) && /Sonntag/.test(sums[1]) && await tp.locator('.setq, details.setlist[open]').count() === 0, 'Lehrer: Samstag und Sonntag zugeklappt');
  if (shots) await tp.screenshot({ path: shots + '-lehrer-1440.png' });
  ok(!errs.length, 'Keine JavaScript Fehler ' + errs.join(' | '));
  console.log('ALLE ' + n + ' SCHRITTE GRÜN (v142)'); await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
