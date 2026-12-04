// E2E ph-v150: Übungen in Kurslektionen wie Song Bausteine (Abspielen, Metronom, Vorlauf, Üben mit Tempo), Lehrer bearbeitet und schreibt Beats
// in der Lektion, Elemente als Pfad verschieben, Gitarren Tabs mit Metronom an/aus und Üben. Braucht e2e-v148 vorher (Brewster Kurs).
// Mit Ordner als Argument auch Screenshots.
const { chromium } = require('playwright');
const APP = 'http://localhost:8080', out = process.argv[2]; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
(async () => {
  const api = async (tok, p, b) => { const r = await fetch(APP + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP, ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); const j = await r.json(); if (!r.ok) throw new Error(p + ' ' + JSON.stringify(j)); return j; };
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).token;
  // Schlagzeug: Level, Lektion 3/4 und 6/8 Beats mit Text, Beat Übung und Video
  let c = await api(t, '/api/course', { course: 'drums' });
  if (!c.levels.length) await api(t, '/api/t/course/level/add', { course: 'drums', name: 'Grundlagen' });
  const lid = (await api(t, '/api/t/course/lesson/add', { course: 'drums', level: 1, title: '3/4 und 6/8 Beats' })).id;
  const beat = { v: 2, sig: '3/4', bars: 1, bpm: 72, tracks: { hh: [0, 2, 4, 6, 8, 10], sn: [4], bd: [0] } };
  const ex = (await api(t, '/api/t/exercise/save', { title: '3/4 Beat 1', category: 'Grooves', source_type: 'noten', target_bpm: 100, notation: beat })).id;
  await api(t, '/api/t/course/item/save', { lesson_id: lid, kind: 'text', title: 'Zähle 1 2 3' });
  const exItem = (await api(t, '/api/t/course/item/save', { lesson_id: lid, kind: 'exercise', exercise_id: ex, title: '3/4 Beat 1' })).id;
  const { id: sid } = await api(t, '/api/t/student/save', { first_name: 'Walzer', birth_year: 2001, weekday: 2, lesson_time: '17:00', instrument: 'Schlagzeug' });
  await api(t, '/api/t/course/assign', { student_id: sid, lesson_id: lid, status: 'offen' });
  const { code } = await api(t, '/api/t/access/create', { student_id: sid, role: 'student' });

  const b = await chromium.launch(); const errs = [];
  const yt = (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270"><rect width="480" height="270" fill="#8b7a66"/></svg>' });
  const page = async (vp) => { const p = await b.newPage({ viewport: vp, deviceScaleFactor: 2 }); p.on('pageerror', (e) => errs.push(e.message)); await p.route('https://i.ytimg.com/**', yt); await p.route('https://www.youtube.com/**', (r) => r.fulfill({ body: '' })); return p; };

  // Schüler Schlagzeug
  const p = await page({ width: 390, height: 844 });
  await p.goto(APP + '/#c=' + code); await p.waitForFunction(() => typeof S !== 'undefined' && S.role === 'student' && S.data && S.course, null, { timeout: 8000 });
  await p.evaluate((lid) => { S.lessonId = lid; openOverlay(courseLessonView); }, lid); await p.waitForTimeout(300);
  const ctl = '.ex-item .ctl-row';
  ok(await p.locator(ctl + ' [data-act=exPlay]').count() === 1 && await p.locator(ctl + ' [data-act=beatClick]').count() === 1 && await p.locator(ctl + ' [data-act=countIn]').count() === 1, 'Beat in der Lektion: Abspielen, Metronom Knopf, Vorlauf wie bei Song Bausteinen');
  ok(await p.locator(ctl + ' [data-act=exPractice]').count() === 1, 'Üben Knopf am Beat');
  ok(await p.locator('[data-drag]').count() === 0, 'Schüler sieht keine Griffe');
  await p.click(ctl + ' [data-act=beatClick]'); ok(await p.evaluate(() => metSet().beatClick) === true, 'Metronom im Beat einschalten');
  await p.click(ctl + ' [data-act=exPlay]'); await p.waitForTimeout(400); ok(await p.evaluate(() => DrumNotation.isPlaying()), 'Beat spielt in der Lektion');
  await p.click(ctl + ' [data-act=exPlay]'); ok(await p.evaluate(() => !DrumNotation.isPlaying()), 'Beat stoppt');
  if (out) await p.screenshot({ path: `${out}/v150-1-lektion-beat-390.png`, fullPage: true });
  await p.click(ctl + ' [data-act=exPractice]'); await p.waitForTimeout(400);
  ok(await p.evaluate(() => S.overlay === practiceView && !!document.querySelector('#bpmVal') && !!document.querySelector('#practiceStaff')), 'Üben öffnet den Übe Bildschirm mit Noten und Tempo');
  ok(await p.evaluate(() => MET.bpm) === 72, 'Start im Tempo des Beats (72)');
  await p.click('[data-act=bpm][data-d="5"]'); ok(await p.evaluate(() => MET.bpm) === 77, 'Tempo +5 geht');
  ok(await p.locator('.sheet [data-act=beatClick]').count() >= 1 && await p.locator('.sheet [data-act=countIn]').count() === 1, 'Metronom an/aus und Vorlauf im Übe Bildschirm');
  ok(/Ziel 100/.test(await p.textContent('#bpmVal + span')), 'Ziel Tempo der Übung angezeigt');
  ok(await p.evaluate(() => runNote(store.get('run'))) === 'Übung: 3/4 Beat 1', 'Sitzung wird als Übung gespeichert');
  await p.click('[data-act=beatPlay]'); await p.waitForTimeout(300); ok(await p.evaluate(() => DrumNotation.isPlaying()), 'Beat läuft im Übe Bildschirm');
  if (out) await p.screenshot({ path: `${out}/v150-2-ueben-beat-390.png`, fullPage: true });
  await p.click('[data-act=beatPlay]');

  // Schüler Gitarre (aus e2e-v148): Tabs mit Metronom an/aus und Üben
  const gs = (await api(t, '/api/home')).students.find((x) => x.first_name === 'Lincoln');
  ok(!!gs, 'Gitarrenschüler aus e2e-v148 vorhanden');
  const gcode = (await api(t, '/api/t/access/create', { student_id: gs.id, role: 'student' })).code;
  const g = await page({ width: 390, height: 844 });
  await g.goto(APP + '/#c=' + gcode); await g.waitForFunction(() => typeof S !== 'undefined' && S.role === 'student' && S.data && S.course, null, { timeout: 8000 });
  await g.evaluate(() => { S.lessonId = S.course.lessons[0].id; openOverlay(courseLessonView); }); await g.waitForTimeout(300);
  ok(await g.locator('.ex-item [data-act=gtPrev][data-mode=tab]').count() === 1 && await g.locator('.ex-item [data-act=gtClick]').count() === 1 && await g.locator('.ex-item [data-act=exPractice]').count() === 1, 'Tab Übung: Mitspielen, Metronom Knopf, Üben');
  ok(await g.evaluate(() => gtClickOn()) === true, 'Metronom beim Mitspielen standardmäßig an');
  await g.click('.ex-item [data-act=gtClick]'); ok(await g.evaluate(() => gtClickOn()) === false && await g.getAttribute('.ex-item [data-act=gtClick]', 'aria-pressed') === 'false', 'Metronom aus');
  await g.click('.ex-item [data-act=gtPrev][data-mode=tab]'); await g.waitForTimeout(300); ok(await g.evaluate(() => Guitar.isPlaying()), 'Tabs spielen');
  await g.click('.ex-item [data-act=gtClick]'); ok(await g.evaluate(() => gtClickOn()) === true, 'Metronom während des Spielens wieder an');
  await g.click('.ex-item [data-act=gtPrev][data-mode=tab]');
  if (out) await g.screenshot({ path: `${out}/v150-3-lektion-tab-390.png`, fullPage: true });
  await g.click('.ex-item [data-act=exPractice]'); await g.waitForTimeout(400);
  ok(await g.evaluate(() => S.overlay === practiceView && !!document.querySelector('#bpmVal') && !!document.querySelector('#practiceGuitar')), 'Üben öffnet Tab mit Tempo und Metronom');
  ok(await g.locator('.sheet [data-act=gtClick]').count() === 1 && await g.locator('.sheet [data-act=gtTempo]').count() >= 2, 'Metronom Knopf und Tempo Stufen im Übe Bildschirm');
  const b0 = await g.evaluate(() => MET.bpm); await g.click('[data-act=bpm][data-d="-5"]'); ok(await g.evaluate(() => MET.bpm) === b0 - 5, 'Tab Tempo langsamer');
  await g.click('[data-act=gtPlay][data-mode=tab]'); await g.waitForTimeout(300); ok(await g.evaluate(() => Guitar.isPlaying()), 'Tabs spielen im Übe Bildschirm');
  if (out) await g.screenshot({ path: `${out}/v150-4-ueben-tab-390.png`, fullPage: true });
  await g.evaluate(() => Guitar.stop());

  // Lehrer: Pfad sortieren, Beat bearbeiten, neuen Beat in der Lektion schreiben
  const tp = await page({ width: 1440, height: 900 });
  await tp.goto(APP); await tp.fill('#code', 'LEHRER2345XY'); await tp.press('#code', 'Enter'); await tp.waitForFunction(() => typeof S !== 'undefined' && S.role === 'teacher' && S.data);
  await tp.evaluate(async (lid) => { S.courseKey = 'drums'; await reloadCourse(); S.lessonId = lid; openOverlay(courseLessonView); }, lid); await tp.waitForTimeout(300);
  ok(await tp.locator('[data-sort-kind=lessonItems] > [data-sort-id]').count() === 2 && await tp.locator('[data-drag]').count() === 2, 'Lehrer sieht Griffe an allen Elementen');
  const h = await tp.locator('[data-sort-id="' + exItem + '"] [data-drag]').boundingBox(), first = await tp.locator('[data-sort-kind=lessonItems] > [data-sort-id]').first().boundingBox();
  await tp.mouse.move(h.x + h.width / 2, h.y + h.height / 2); await tp.mouse.down(); await tp.mouse.move(h.x + h.width / 2, first.y + 4, { steps: 8 }); await tp.mouse.up(); await tp.waitForTimeout(500);
  const order = (await api(t, '/api/course', { course: 'drums' })).lessons.find((x) => x.id === lid).items.map((i) => i.kind);
  ok(order.join() === 'exercise,text', 'Beat nach oben gezogen, Reihenfolge auf dem Server ' + order.join());
  await tp.click('[data-act=exEditLesson]'); await tp.waitForTimeout(300);
  ok(await tp.locator('#exerciseForm').count() === 1 && await tp.inputValue('#exerciseForm [name=title]') === '3/4 Beat 1', 'Noten bearbeiten öffnet den Editor mit dem Beat');
  await tp.click('.sheet [data-act=close]'); await tp.waitForTimeout(300);
  ok(await tp.evaluate(() => S.overlay === courseLessonView), 'Abbrechen führt zurück in die Lektion');
  await tp.click('[data-act=itemKind][data-v=exercise]'); await tp.click('[data-act=exNewLesson][data-v=drums]'); await tp.waitForTimeout(300);
  await tp.fill('#exerciseForm [name=title]', '6/8 Beat 1');
  await tp.evaluate(() => { const n = DrumNotation.empty('6/8', 1, 60); n.tracks.hh = [0, 2, 4, 6, 8, 10]; n.tracks.bd = [0]; n.tracks.sn = [6]; S.nt.ex = n; });
  await tp.click('#exerciseForm button[type=submit]'); await tp.waitForTimeout(600);
  const items = (await api(t, '/api/course', { course: 'drums' })).lessons.find((x) => x.id === lid).items;
  ok(await tp.evaluate(() => S.overlay === courseLessonView) && items.length === 3 && items[2].exercise && items[2].exercise.title === '6/8 Beat 1', 'Neuer Beat gespeichert, in der Bibliothek und an der Lektion');
  if (out) await tp.screenshot({ path: `${out}/v150-5-lehrer-pfad-1440.png`, fullPage: true });
  ok(!errs.length, 'keine Seitenfehler ' + errs.join(' | '));
  console.log('ALLE ' + n + ' SCHRITTE GRÜN'); await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
