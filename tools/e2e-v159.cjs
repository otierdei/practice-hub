// E2E ph-v159 Neues Design Lehreransicht und Mein Space. Optional: Pfad für Screenshots als Argument.
const { chromium } = require('playwright');
const APP = 'http://localhost:8080', shots = process.argv[2]; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
(async () => {
  const api = async (tok, p, b) => { const r = await fetch(APP + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP, ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); const j = await r.json(); if (!r.ok) throw new Error(p + ' ' + JSON.stringify(j)); return j; };
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).token;
  const wd = ((new Date().getDay() + 6) % 7) + 1, nowM = new Date().getHours() * 60 + new Date().getMinutes(), at = (d) => { const m = Math.max(0, Math.min(1439, nowM + d)); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
  const ex = await api(t, '/api/t/exercise/save', { title: 'Paradiddle Groove', category: 'Technik', source_type: 'link', url: 'https://example.com/a', target_bpm: 90 });
  await api(t, '/api/t/exercise/save', { title: 'Linear Fill', category: 'Fills', source_type: 'link', url: 'https://example.com/b', target_bpm: 110 });
  const add = async (first_name, by, day, time, instrument, tasks, days) => {
    const { id } = await api(t, '/api/t/student/save', { first_name, birth_year: by, weekday: day, lesson_time: time, instrument, lesson_minutes: 45 });
    await api(t, '/api/t/consent', { student_id: id, how: 'liegt vor' }).catch(() => {});
    if (tasks.length) await api(t, '/api/t/assignments/new', { student_id: id, items: tasks });
    const { code } = await api(t, '/api/t/access/create', { student_id: id, role: 'student' }); const tok = (await api(null, '/api/login', { code })).token;
    for (const [k, m] of days) { const d = new Date(Date.now() - k * 864e5); await api(tok, '/api/session/add', { client_id: first_name + k, seconds: m * 60, local_date: d.toISOString().slice(0, 10), started_at: d.toISOString(), ended_at: d.toISOString() }); }
    return { id, code };
  };
  const lena = await add('Lena', 2005, wd, at(-5), 'Schlagzeug', [{ exercise_id: ex.id, target_bpm: 90 }, { free_text: 'Way Maker: Groove Strophe', url: 'https://youtu.be/dQw4w9WgXcQ' }, { free_text: 'Fill in den Chorus' }], [[1, 25], [2, 30], [4, 18], [5, 22]]);
  await add('Maximilian', 2008, wd, at(55), 'Gitarre', [{ free_text: 'Akkordwechsel G und C' }], [[0, 20], [3, 40]]);
  await add('Jana', 2016, wd, at(115), 'Schlagzeug', [{ free_text: 'Ghost Notes ganz leise' }], [[4, 8]]);
  await add('Paul', 2009, wd % 7 + 1, '17:15', 'Schlagzeug und Gitarre', [], []);
  const b = await chromium.launch(); const errs = [];
  const open = async (w, hgt, scheme) => { const c = await b.newContext({ viewport: { width: w, height: hgt }, colorScheme: scheme, deviceScaleFactor: w < 500 ? 2 : 1 }); const p = await c.newPage(); p.on('pageerror', (e) => errs.push(e.message)); await p.route('https://i.ytimg.com/**', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360"><rect width="480" height="360" fill="#53606b"/></svg>' })); await p.goto(APP); await p.fill('#code', 'LEHRER2345XY'); await p.press('#code', 'Enter'); await p.waitForFunction(() => typeof S !== 'undefined' && S.role === 'teacher' && S.data && S.songs !== undefined && S.exercises); await p.waitForTimeout(300); return p; };
  const over = (p) => p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  for (const [w, hgt, scheme] of [[390, 844, 'light'], [390, 844, 'dark'], [1440, 900, 'dark'], [1440, 900, 'light'], [820, 1180, 'light']]) {
    const tag = w + ' ' + scheme, p = await open(w, hgt, scheme); const shot = async (x) => { if (shots) await p.screenshot({ path: `${shots}-${w}-${scheme}-${x}.png` }); };
    ok(await p.evaluate(() => document.documentElement.classList.contains('pro')), tag + ': neues Design an');
    ok((await p.locator('.nav button').allTextContents()).join('|') === 'Heute|Schüler|Bibliothek|Mein Space|Mehr', tag + ': fünf Punkte in der Leiste');
    ok(await p.locator('section[aria-label="Gerade dran"] h2').textContent() === 'Lena' && /95 min geübt/.test(await p.textContent('.now')), tag + ': Lena ist dran, mit Übezeit');
    ok(await p.locator('.sr').count() === 2 && await over(p) <= 0, tag + ': zwei weitere Stunden, nichts läuft über'); await shot('1heute');
    await p.click('.more summary'); ok(await p.locator('.menu [data-act=cancel]').count() === 3 && await p.locator('.menu').isVisible() && await over(p) <= 0, tag + ': Absagen im Menü'); await p.click('h1'); ok(!(await p.locator('.menu').isVisible()), tag + ': Menü schließt');
    await p.click('.nav [data-tab=schueler]'); ok(await p.locator('.sr').count() === 4 && await over(p) <= 0, tag + ': Schüler nach Tagen'); await shot('2schueler');
    await p.fill('#stuQ', 'pau'); ok(await p.locator('.sr:visible').count() === 1, tag + ': Suche findet Paul');
    await p.click('.nav [data-tab=bibliothek]'); ok(await p.locator('.cover').count() === 3 && await over(p) <= 0, tag + ': Bibliothek mit Kursen'); await shot('3bib');
    await p.click('.seg [data-tab=songs]'); ok(await p.locator('.nav [aria-current=page]').textContent() === 'Bibliothek' && await p.locator('#songQ').count() === 1 && await over(p) <= 0, tag + ': Songs in der Bibliothek'); await shot('4songs');
    await p.click('.nav [data-tab=mehr]'); ok(await over(p) <= 0, tag + ': Mehr'); await shot('5mehr');
    await p.click('.nav [data-tab=heute]'); await p.click('.now [data-act=lesson]'); await p.waitForSelector('#lessonClock');
    ok(await p.locator('.item.asg .lt').count() === 3 && await over(p) <= 0, tag + ': Stunde mit Bild pro Aufgabe'); await shot('6stunde');
    ok(await p.locator('.lh-end').isVisible() === (w >= 700), tag + ': Stunde beenden oben nur auf großem Bildschirm');
    await p.click('[data-act=giveTask]'); ok(await p.evaluate(() => document.activeElement.id) === 'a_song', tag + ': Aufgabe geben springt zum Song');
    await p.click('[data-act=closeLesson]'); await p.click('.nav [data-tab=schueler]'); await p.click('[data-act=student]:has-text("Lena")'); await p.waitForSelector('.weeks'); ok(await p.evaluate(() => { const s = document.querySelector('.sheet'); return s.scrollWidth <= s.clientWidth; }), tag + ': Akte'); await shot('7akte');
    await p.click('.sheet [data-act=preview]'); await p.waitForSelector('.preview-bar'); ok(!(await p.evaluate(() => document.documentElement.classList.contains('pro'))), tag + ': Schüleransicht behält bisheriges Design');
    await p.click('[data-act=endPreview]'); await p.waitForFunction(() => S.role === 'teacher'); await p.evaluate(() => closeOverlay());
    await p.click('.nav [data-act=selfOpen]'); await p.waitForSelector('.self-head'); await p.waitForFunction(() => S.data && S.course);
    ok(await p.locator('.nav [aria-current=page]').textContent() === 'Mein Space' && await over(p) <= 0, tag + ': Mein Space'); await shot('8space');
    await p.click('.nav [data-act=selfBack][data-v=bibliothek]'); await p.locator('.cover').first().waitFor(); ok(await p.locator('.cover').count() === 3, tag + ': zurück direkt in die Bibliothek');
    await p.context().close();
  }
  // Mein Space: eigene Übungen
  const p = await open(390, 844, 'dark');
  await p.click('.nav [data-act=selfOpen]'); await p.waitForSelector('.self-head'); await p.waitForFunction(() => S.data && S.course);
  await p.click('.round[data-act=selfAdd]'); await p.waitForSelector('#selfAddForm'); await p.click('#selfAddForm button[type=submit]'); ok(await p.locator('#selfAddForm').count() === 1, 'leere Übung wird nicht angelegt');
  await p.selectOption('#sa_ex', { label: 'Fills: Linear Fill' }); await p.fill('#sa_bpm', '110'); await p.click('#selfAddForm button[type=submit]'); await p.locator('.card.task:has-text("Linear Fill")').waitFor(); ok(true, 'Übung aus der Bibliothek liegt in Mein Space');
  await p.click('.round[data-act=selfAdd]'); await p.fill('#sa_title', 'Moeller Bewegung'); await p.fill('#sa_url', 'https://youtu.be/dQw4w9WgXcQ'); await p.click('#selfAddForm button[type=submit]'); await p.locator('.card.task:has-text("Moeller Bewegung")').waitFor(); ok(await p.locator('.card.task').count() === 2, 'eigene Übung mit Video angelegt');
  if (shots) await p.screenshot({ path: shots + '-space-voll.png', fullPage: true });
  await p.click('.card.task:has-text("Moeller") [data-act=toggleDone]'); await p.click('details summary:has-text("Erledigt")'); await p.click('[data-act=selfDel]'); await p.getByText('Entfernt').waitFor(); ok(await p.locator('text=Moeller Bewegung').count() === 0, 'erledigte Übung entfernt');
  await p.reload(); await p.waitForSelector('.self-head'); ok(await p.locator('.card.task').count() === 1, 'bleibt nach Neuladen');
  ok(!(await api(t, '/api/home')).students.some((x) => /^self/.test(x.id)), 'Mein Space taucht nicht in der Schülerliste auf');
  // Testzugang: Schalter in der Akte, Schüleransicht zeigt nur Songs mit Bausteinen
  { const s1 = (await api(t, '/api/t/song/create', { title: 'Zz Mit Baustein' })).id, s2 = (await api(t, '/api/t/song/create', { title: 'Zz Ohne Baustein' })).id; await api(t, '/api/t/song/part/save', { song_id: s1, title: 'Groove' }); await api(t, '/api/t/song/links/add', { song_id: s2, lines: 'Original | https://youtu.be/dQw4w9WgXcQ' });
    const v = await open(390, 844, 'light'); await v.evaluate((id) => openStudent(id), lena.id); await v.click('[data-act=trial]'); await v.locator('[data-act=trial][aria-pressed=true]').waitFor(); ok(true, 'Testzugang an');
    await v.click('.sheet [data-act=preview]'); await v.waitForSelector('.preview-bar'); await v.click('nav [data-ptab=songs]'); const tx = await v.textContent('#songList'); ok(/Zz Mit Baustein/.test(tx) && !/Zz Ohne Baustein/.test(tx), 'Vorschau: nur Songs mit Bausteinen');
    await v.click('[data-act=endPreview]'); await v.waitForFunction(() => S.role === 'teacher'); ok(await v.evaluate(() => S.songs.songs.some((x) => x.title === 'Zz Ohne Baustein')), 'Lehrer sieht danach wieder alle Songs'); await v.context().close(); }
  // Testzugang Einwilligung: Elternteil stimmt beim ersten Öffnen mit einem Knopf zu
  { const id = (await api(t, '/api/t/student/save', { first_name: 'Testkind' })).id, { code } = await api(t, '/api/t/access/create', { student_id: id, role: 'student' }); await api(t, '/api/t/student/trial', { id, on: true });
    const c = await b.newContext({ viewport: { width: 390, height: 844 } }); const q = await c.newPage(); q.on('pageerror', (e) => errs.push(e.message)); await q.goto(APP + '/#c=' + code);
    await q.waitForSelector('[data-act=consent][data-parent]'); await q.waitForTimeout(500); await q.screenshot({ path: '/tmp/einwilligung.png' });
    ok(await q.locator('nav').count() === 0, 'Vor der Einwilligung keine Leiste'); ok(await q.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Einwilligung ohne Überlauf');
    await q.click('[data-act=consent]'); await q.locator('nav').first().waitFor(); ok(await q.locator('[data-act=consent]').count() === 0, 'Nach einem Tippen startet die App'); await q.waitForTimeout(700); await q.screenshot({ path: '/tmp/danach.png' });
    await q.reload(); await q.locator('nav').first().waitFor(); ok(await q.locator('[data-act=consent]').count() === 0, 'Frage kommt nicht wieder'); await c.close(); }
  // Symbole pro Aufgabenart
  const kinds = await p.evaluate(() => [{ url: '/notenspiel.html', category: 'Noten lesen' }, { song_id: 'x', title: 'Echo (Easy)' }, { song_id: 'x', part_id: 'y', title: 'Yellow: Wechsel' }, { category: 'Aufwärmen', title: 'Aufwärmen 1: RL KK' }, { category: 'Schüler Beats', title: 'Aufwärmung' }, { category: 'Gitarre Tonleitern', title: 'Tonleiter' }, { category: 'Fills Mittel', title: 'Fill 8' }, { category: 'Rudiments', title: 'Flam Übung 2' }, { category: 'Grooves', title: 'Beat 1' }, { category: 'Kurs L15', title: 'Paradiddle Fill' }, { url: 'https://musora.com/x', title: 'Method' }, { free_text: 'Snapshots einstellen' }].map(taskKind).join('|'));
  ok(kinds === 'spiel|song|baustein|warm|warm|gitarre|fill|technik|beat|fill|video|text', 'jede Aufgabenart hat ihr Symbol: ' + kinds);
  // Schüler: unverändert
  const c = await b.newContext({ viewport: { width: 390, height: 844 } }); const q = await c.newPage(); q.on('pageerror', (e) => errs.push(e.message)); await q.goto(APP + '/#c=' + lena.code); await q.locator('h1:has-text("Heute üben")').waitFor();
  ok(!(await q.evaluate(() => document.documentElement.classList.contains('pro'))) && (await q.locator('.nav button').allTextContents()).join('|') === 'Üben|Songs|Fortschritt|Stunden', 'Schüler sieht die bisherige Ansicht');
  ok(errs.length === 0, 'keine Konsolenfehler ' + errs.join(' | ')); console.log('ALLE ' + n + ' E2E V159 SCHRITTE GRÜN'); await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
