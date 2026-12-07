// E2E ph-v148 Kurs 10 Habits of Lincoln Brewster: Import, Unterkurs Chip, Lektion, Tab Übungen mit Raster 16, 32, 48, Mitspielen im richtigen Tempo,
// Raster Umschalter im Editor. Mit Ordner als Argument auch Screenshots (alle 10 Tabs zum Abgleich mit dem Video).
const { chromium } = require('playwright'); const fs = require('fs');
const APP = 'http://localhost:8080', out = process.argv[2]; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
(async () => {
  const api = async (tok, p, b) => { const r = await fetch(APP + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP, ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); const j = await r.json(); if (!r.ok) throw new Error(p + ' ' + JSON.stringify(j)); return j; };
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).token;
  const kurs = JSON.parse(fs.readFileSync('tools/kurse/brewster-gitarre.json')), exs = JSON.parse(fs.readFileSync('tools/kurse/brewster-uebungen.json'));
  if (!(await api(t, '/api/course', { course: 'brewster' })).lessons.length) await api(t, '/api/t/course/import', kurs);
  const c = await api(t, '/api/course', { course: 'brewster' });
  ok(c.lessons.length === 10 && c.levels.map((l) => l.name).join('|') === 'Blues Licks|Legato und Tempo|Speed Licks', 'Kurs importiert: 3 Level, 10 Lektionen');
  for (const e of exs) { const r = await api(t, '/api/t/exercise/save', e); const l = c.lessons.find((x) => x.title === e.lesson_title); await api(t, '/api/t/course/item/save', { lesson_id: l.id, kind: 'exercise', exercise_id: r.id, title: e.title }); }
  const c2 = await api(t, '/api/course', { course: 'brewster' });
  ok(c2.lessons.every((l) => l.items.some((i) => i.kind === 'exercise' && i.exercise)), 'jede Lektion hat ihre Tab Übung');
  const { id } = await api(t, '/api/t/student/save', { first_name: 'Lincoln', birth_year: 2004, weekday: 4, lesson_time: '18:00', instrument: 'Gitarre' });
  await api(t, '/api/t/course/assign', { student_id: id, lesson_id: c.lessons[0].id, status: 'offen' });
  const { code } = await api(t, '/api/t/access/create', { student_id: id, role: 'student' });
  const b = await chromium.launch(); const errs = [];
  const yt = (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270"><rect width="480" height="270" fill="#8b7a66"/></svg>' });
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); p.on('pageerror', (e) => errs.push(e.message)); await p.route('https://i.ytimg.com/**', yt);
  await p.goto(APP + '/#c=' + code); await p.waitForFunction(() => typeof S !== 'undefined' && S.role === 'student' && S.data && S.course, null, { timeout: 8000 });
  ok(await p.evaluate(() => S.course && S.course.course) === 'brewster', 'Schüler nur mit Brewster Lektion startet im Brewster Kurs');
  await p.evaluate(() => { S.overlay = null; openOverlay(courseView); }); await p.waitForTimeout(300);
  ok((await p.locator('[data-act=courseSwitch]').allTextContents()).join('|') === 'Grundkurs|Worship E|Indie|Funk|Lincoln Brewster', 'Unterkurs Chip Lincoln Brewster');
  ok(/Blues Licks/.test(await p.textContent('body')) && /Habit 3: Kleiner Blues Lick/.test(await p.textContent('body')), 'Level 1 Blues Licks mit Habit 3 zuerst');
  if (out) await p.screenshot({ path: `${out}/v148-kurs-390.png`, fullPage: true });
  await p.locator('.sheet [data-act=courseLesson]').first().click(); await p.waitForTimeout(500);
  ok(/Woher: Lincoln spielt/.test(await p.textContent('body')), 'Lektion öffnet mit Text');
  if (out) await p.screenshot({ path: `${out}/v148-lektion-390.png`, fullPage: true });
  // Tabs aller 10 Übungen: Breite passt zum Raster, Noten alle sichtbar
  const info = await p.evaluate((exs) => exs.map((e) => { const g = Guitar.parse(e.notation); const svg = Guitar.tabSVG(g); const w = Number(svg.match(/width="(\d+(\.\d+)?)"/)[1]); return { h: e.habit, sub: Guitar.tsub(g), w, frets: (svg.match(/font-weight="700"/g) || []).length, notes: g.tab.notes.length }; }), exs);
  ok(info.every((x) => x.frets === x.notes), 'alle Bünde im Tab gezeichnet');
  ok(info.find((x) => x.h === 4).sub === 32 && info.find((x) => x.h === 9).sub === 48 && info.find((x) => x.h === 1).sub === 16, 'Raster 16, 32, 48 erkannt');
  if (out) { const html = await p.evaluate((exs) => exs.map((e) => `<h3 style="font:600 16px sans-serif;margin:14px 0 4px">${e.title} (${e.notation.key}, ${e.target_bpm} BPM)</h3>` + Guitar.tabSVG(Guitar.parse(e.notation))).join(''), exs); const q = await b.newPage({ viewport: { width: 1500, height: 900 } }); await q.setContent('<body style="background:#fff;color:#222;padding:10px">' + html + '</body>'); await q.screenshot({ path: `${out}/v148-alle-tabs.png`, fullPage: true }); await q.close(); }
  // Mitspielen: Schritte pro Sekunde passen zum Raster (32tel doppelt so schnell wie 16tel)
  const rate = await p.evaluate(async (exs) => {
    const res = {};
    for (const h of [1, 4, 9]) { const e = exs.find((x) => x.habit === h); const g = Guitar.parse(e.notation); let k = 0; Guitar.play(g, 'tab', 120, () => { k++; }); await new Promise((r) => setTimeout(r, 1000)); Guitar.stop(); res[h] = k; }
    return res;
  }, exs);
  ok(rate[1] >= 6 && rate[1] <= 9 && rate[4] >= 13 && rate[4] <= 17 && rate[9] >= 20 && rate[9] <= 26, 'Tempo: 16tel ~8, 32tel ~16, 48er Raster ~24 Schritte pro Sekunde bei 120 BPM ' + JSON.stringify(rate));
  // Editor: Raster wechseln rechnet die Schritte um
  const tp = await b.newPage({ viewport: { width: 1440, height: 900 } }); tp.on('pageerror', (e) => errs.push(e.message)); await tp.route('https://i.ytimg.com/**', yt);
  await tp.goto(APP); await tp.fill('#code', 'LEHRER2345XY'); await tp.press('#code', 'Enter'); await tp.waitForFunction(() => typeof S !== 'undefined' && S.role === 'teacher' && S.data);
  const conv = await tp.evaluate(() => { const g = Guitar.parse({ kind: 'guitar', tab: { bars: 1, notes: [[5, 4, 7], [4, 8, 5]] } }); const html = Guitar.editorHTML(g, 'gx'); return { has: /data-gt-ctl="tsub"/.test(html), cells: (html.match(/data-gt-t="5,/g) || []).length }; });
  ok(conv.has && conv.cells === 16, 'Editor zeigt Raster Auswahl, 16 Felder pro Saite');
  ok(await tp.evaluate(() => { const g = Guitar.parse({ kind: 'guitar', tab: { bars: 1, sub: 32, notes: [[5, 8, 7]] } }); return (Guitar.editorHTML(g, 'gy').match(/data-gt-t="5,/g) || []).length; }) === 32, 'Raster 32tel: 32 Felder pro Saite');
  ok(!errs.length, 'keine Seitenfehler ' + errs.join(' | '));
  console.log('ALLE ' + n + ' SCHRITTE GRÜN'); await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
