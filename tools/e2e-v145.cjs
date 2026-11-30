// E2E ph-v145 Abschlusslieder: Oti legt sie im Kurs fest, gibt sie in der Stunde auf, Schüler sieht sie in seinem Weg
const { chromium } = require('playwright');
const APP = 'http://localhost:8080', shots = process.argv[2]; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
(async () => {
  const api = async (tok, p, b) => { const r = await fetch(APP + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP, ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); return { status: r.status, data: await r.json() }; };
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).data.token;
  await api(t, '/api/t/course/import', { course: 'drums', replace: true, levels: [{ level: 1, name: 'Starter' }, { level: 2, name: 'Beat Builder' }],
    lessons: [{ level: 1, num: 1, title: 'Sticks halten' }, { level: 1, num: 2, title: 'Beat 1' }, { level: 2, num: 3, title: 'Beat 2' }] });
  const mk = async (title) => { const id = (await api(t, '/api/t/song/create', { title })).data.id; await api(t, '/api/t/song/links/add', { song_id: id, lines: 'Original | https://youtu.be/aaaaaaaaaa1\nEasy | https://youtu.be/aaaaaaaaaa2' }); return id; };
  await mk('Yellow V145'); await mk('Billie Jean V145'); const third = await mk('Dritter Song V145');
  const st = (await api(t, '/api/t/student/save', { first_name: 'Lia V145', instrument: 'Schlagzeug', birth_year: 2000 })).data;
  const code = (await api(t, '/api/t/access/create', { student_id: st.id, role: 'student' })).data.code;
  const b = await chromium.launch(); const errs = [];

  // Oti legt in der Bibliothek die Abschlusslieder für Level 1 fest
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(APP); await p.fill('#code', 'LEHRER2345XY'); await p.press('#code', 'Enter');
  await p.waitForFunction(() => typeof S !== 'undefined' && S.role === 'teacher' && S.data);
  await p.evaluate(async () => { S.course = await api('/api/course', { course: 'drums' }); S.courseKey = 'drums'; const b = document.createElement('button'); b.dataset.act = 'course'; b.dataset.course = 'drums'; document.body.appendChild(b); b.click(); b.remove(); });
  await p.waitForSelector('#ls_in_1'); await p.waitForFunction(() => !!S.songs);
  for (const title of ['Yellow V145', 'Billie Jean V145']) { await p.fill('#ls_in_1', title); await p.click('[data-act=lsAdd][data-level="1"]'); await p.getByText('Abschlusslied hinzugefügt').first().waitFor(); await p.waitForTimeout(300); }
  const lib = await p.$$eval('.ls-card', (x) => x.map((y) => y.textContent));
  ok(/Yellow V145/.test(lib[0]) && /Billie Jean V145/.test(lib[0]), 'Bibliothek: zwei Abschlusslieder in Level 1');
  ok(/Noch kein Lied/.test(lib[1]), 'Level 2 ohne Lied zeigt Hinweis');
  await p.locator('.ls-card').first().scrollIntoViewIfNeeded();
  if (shots) await p.screenshot({ path: shots + '-bibliothek-390.png' });
  await p.fill('#ls_in_2', 'Gibt es nicht'); await p.click('[data-act=lsAdd][data-level="2"]'); await p.getByText('Song nicht gefunden').waitFor(); ok(true, 'Unbekannter Song: Hinweis');

  // In der Stunde: Lektionen fertig, Abschlusslieder aufgeben
  await api(t, '/api/t/course/path', { student_id: st.id, course: 'drums' });
  for (const num of [1, 2]) { const c = (await api(t, '/api/course', { student_id: st.id, course: 'drums' })).data; await api(t, '/api/t/course/assign', { student_id: st.id, lesson_id: c.lessons.find((x) => x.num === num).id, status: 'fertig' }); }
  let c = (await api(t, '/api/course', { student_id: st.id, course: 'drums' })).data;
  ok(c.level.level === 1 && c.level.songs_total === 2 && c.levels[0].songs.every((x) => x.open), 'Weg: nach den Lektionen sind beide Lieder aufgegeben, Level 1 noch offen');
  await api(t, '/api/t/course/levelsongs', { course: 'drums', level: 2, song_ids: [third] });
  await p.evaluate(async (x) => { S.lcBox = true; await openLesson(x); }, st.id);
  await p.waitForSelector('#lessonCourse .ls-row');
  const rows = await p.$$eval('#lessonCourse .ls-row', (x) => x.map((y) => y.textContent.replace(/\s+/g, ' ').trim()));
  ok(rows.length === 3 && rows.filter((r) => /Hausaufgabe/.test(r)).length === 2, 'Stunde: Lieder im Level mit Stand: ' + rows.join(' | '));
  ok(/Lieder 0 von 2/.test(await p.textContent('#lessonCourse')), 'Stunde: Zähler Lieder 0 von 2');
  await p.evaluate(() => { document.querySelectorAll('#lessonCourse details[data-lc]').forEach((d) => { d.open = true; }); });
  if (shots) { await p.locator('#lessonCourse').scrollIntoViewIfNeeded(); await p.screenshot({ path: shots + '-stunde-390.png' }); }
  await p.click('#lessonCourse [data-act=lsAssign]'); await p.getByText('Abschlusslied aufgegeben').waitFor();
  await p.waitForFunction(() => S.file.assignments.some((a) => /Dritter Song V145 \(Easy\)/.test(a.free_text || '')));
  ok(true, 'Aufgeben in der Stunde: Dritter Song (Easy) als Hausaufgabe');

  // Schüler sieht seinen Weg mit Liedern
  const s = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); s.on('pageerror', (e) => errs.push(e.message));
  await s.goto(APP + '/#c=' + code); await s.getByRole('heading', { name: 'Heute üben' }).waitFor();
  await s.waitForSelector('.pr-path');
  ok(/2 von 2 Lektionen · 0 von 2 Liedern/.test(await s.textContent('.pr-path')), 'Weg Karte: Lektionen und Lieder');
  await s.click('.pr-path'); await s.waitForSelector('.ls-card');
  ok(/0 von 2 geschafft/.test(await s.textContent('.ls-card')) && !(await s.locator('.ls-card [data-act=lsAssign], .ls-card [data-act=lsDel]').count()), 'Schüler: Abschlusslieder ohne Lehrer Knöpfe');
  await s.locator('.ls-card').first().scrollIntoViewIfNeeded();
  if (shots) await s.screenshot({ path: shots + '-schueler-390.png' });
  ok(!errs.length, 'Keine JavaScript Fehler ' + errs.join(' | '));
  console.log('ALLE ' + n + ' SCHRITTE GRÜN (v145)'); await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
