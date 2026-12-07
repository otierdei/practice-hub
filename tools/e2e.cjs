// End to end Test: Lehrer legt an, Schüler übt, Eltern willigen ein. Läuft gegen tools/dev-server.mjs
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const APP = 'http://localhost:8080/';
const OUT = process.env.SHOTS || '.';
let n = 0; const ok = (m) => console.log('ok ' + (++n) + ' ' + m);

(async () => {
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const errors = [];
  const ctx = (opts) => b.newContext({ viewport: { width: 390, height: 844 }, permissions: ['microphone'], ...opts });

  // Lehrer am Mac
  const tc = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const t = await tc.newPage(); t.on('pageerror', (e) => errors.push('Lehrer: ' + e.message));
  await t.goto(APP);
  await t.fill('#code', 'lehrer2345xy'); await t.click('button[type=submit]');
  await t.getByRole('heading', { name: 'Heute', exact: true }).waitFor(); ok('Lehrer Login');

  // Übung anlegen
  await t.click('[data-tab=bibliothek]'); await t.click('[data-act=newExercise]');
  await t.fill('#e_title', 'Paradiddle Groove'); await t.fill('#e_cat', 'Grooves'); await t.selectOption('#e_src', 'youtube');
  await t.fill('#e_url', 'https://www.youtube.com/watch?v=beispiel'); await t.fill('#e_bpm', '96'); await t.click('#exerciseForm button[type=submit]');
  await t.getByText('Paradiddle Groove').waitFor(); ok('Übung angelegt');

  // Schüler anlegen, heute um jetzt
  const now = new Date(); const wd = ((now.getDay() + 6) % 7) + 1;
  const time = String(now.getHours()).padStart(2, '0') + ':' + String(Math.max(0, now.getMinutes() - 5)).padStart(2, '0');
  await t.click('[data-tab=schueler]'); await t.click('[data-act=newStudent]');
  await t.fill('#f_first', 'Jonas'); await t.fill('#f_birth', '2012'); await t.selectOption('#f_wd', String(wd)); await t.fill('#f_time', time);
  await t.click('#studentForm button[type=submit]');
  await t.getByRole('heading', { name: 'Jonas', exact: true }).waitFor(); ok('Schüler angelegt, Akte offen');

  // Links erzeugen
  await t.click('[data-act=newAccess][data-role=student]'); await t.locator('#newLink').waitFor();
  const studentLink = (await t.textContent('#newLink')).trim();
  await t.click('[data-act=newAccess][data-role=parent]');
  await t.waitForFunction((old) => document.querySelector('#newLink').textContent.trim() !== old, studentLink);
  const parentLink = (await t.textContent('#newLink')).trim();
  assert.match(studentLink, /#c=[A-Z0-9]{10}$/); assert.notEqual(studentLink, parentLink); ok('Schüler und Elternlink');
  await t.screenshot({ path: OUT + '/t-akte-1440.png' });

  // Stunde starten von Heute
  await t.click('[data-act=close]'); await t.click('[data-tab=heute]');
  await t.getByText('Gerade dran').waitFor(); ok('Heute zeigt Jonas als gerade dran');
  await t.click('section[aria-label="Gerade dran"] [data-act=lesson]');
  await t.getByText('Hausaufgabe hinzufügen').waitFor(); if (await t.locator('#warmBox').count()) { assert.equal(await t.locator('#warmBox').evaluate((d) => d.open), false); ok('Aufwärmen zugeklappt'); } assert.deepEqual(await t.locator('#a_ver option').allTextContents(), ['Original', 'Easy', 'Reel', 'Oti Playthrough', 'Fill', 'Eigene Bezeichnung …']); await t.selectOption('#a_ver', '__eigen'); assert.ok(await t.isVisible('#a_custom')); await t.selectOption('#a_ver', 'Original'); ok('Hausaufgabe: Versionen wie bei Songs'); { const sg = await t.evaluate(async () => { const r = await api('/api/t/song/create', { title: 'Tempo Song E2E' }); await api('/api/t/song/bpm', { song_id: r.id, bpm: 74 }); await api('/api/t/song/links/add', { song_id: r.id, lines: 'Original | https://youtu.be/e2eorig0001\nReel | https://youtu.be/e2ereel0001\nEasy | https://youtu.be/e2eeasy0001' }); S.songs = await api('/api/songs'); render(); return r.id; });
  await t.fill('#a_song', 'Tempo Song E2E'); assert.equal(await t.inputValue('#a_bpm'), '74'); assert.equal(await t.isDisabled('#a_from'), true);
  await t.click('#assignForm button[type=submit]'); await t.getByText('Tempo Song E2E (Original) aufgegeben').waitFor(); assert.match(await t.textContent('[data-sort="asg"] > [data-sort-id]:not([data-sort-id^="draft:"]):has-text("Tempo Song E2E")'), /Ziel 74/);
  await t.fill('#a_song', 'Tempo Song E2E'); await t.selectOption('#a_ver', 'Reel'); await t.click('#assignForm button[type=submit]'); await t.getByText('Tempo Song E2E (Reel) aufgegeben').waitFor();
  await t.fill('#a_song', 'Tempo Song E2E'); await t.selectOption('#a_ver', 'Reel'); await t.click('#assignForm button[type=submit]'); await t.getByText('Du hast diese Version schon aufgegeben').waitFor();
  { // Abgeschlossene Songs: Liste und Rückfrage beim erneuten Aufgeben (18.11.2026)
    await t.getByText('noch keiner').waitFor();
    await t.evaluate(() => { const sg = S.songs.songs.find((x) => x.title === 'Tempo Song E2E'); S.file.assignments.push({ id: 'fake-done', song_id: sg.id, song_version: 'Original', status: 'erledigt', done_at: '2026-10-12T10:00:00Z' }); openOverlay(S.overlay); });
    await t.click('#a_doneSongs summary'); await t.locator('#a_doneSongs .chip:has-text("Tempo Song E2E")').waitFor(); await t.locator('#a_doneSongs').screenshot({ path: OUT + '/t-songs-abgeschlossen.png' });
    let msg = ''; t.once('dialog', (d) => { msg = d.message(); d.dismiss(); });
    const before = await t.locator('[data-sort="asg"] > [data-sort-id]:has-text("Tempo Song E2E")').count();
    await t.fill('#a_song', 'Tempo Song E2E'); await t.selectOption('#a_ver', 'Easy'); await t.click('#assignForm button[type=submit]'); await t.waitForTimeout(400);
    assert.equal(msg, 'Schüler hat diesen Song schon einmal abgeschlossen, willst du ihn nochmal aufgeben?');
    assert.equal(await t.locator('[data-sort="asg"] > [data-sort-id]:has-text("Tempo Song E2E")').count(), before, 'Abbrechen gibt nicht auf');
    await t.evaluate(() => { S.file.assignments = S.file.assignments.filter((a) => a.id !== 'fake-done'); openOverlay(S.overlay); });
    ok('Abgeschlossene Songs sichtbar, Rückfrage beim erneuten Aufgeben, Abbrechen gibt nicht auf');
  }
  assert.equal(await t.locator('[data-sort="asg"] > [data-sort-id]:has-text("Tempo Song E2E")').count(), 2); ok('Song in zwei Versionen aufgeben (Original und Reel), gleiche Version blockiert');
  await t.evaluate(async () => { const sg = S.songs.songs.find((x) => x.title === 'Tempo Song E2E'); await api('/api/t/song/part/save', { song_id: sg.id, title: 'Chorus' }); });
  await t.fill('#a_song', 'Tempo Song E2E'); await t.selectOption('#a_ver', 'Original'); await t.locator('#a_part').waitFor();
  await t.selectOption('#a_part', { label: 'Baustein: Chorus' }); assert.equal(await t.inputValue('#a_from'), '45'); assert.equal(await t.inputValue('#a_bpm'), '74'); assert.equal(await t.isDisabled('#a_from'), false);
  await t.click('#assignForm button[type=submit]'); await t.getByText('Tempo Song E2E: Chorus aufgegeben').waitFor();
  assert.match(await t.textContent('[data-sort="asg"] > [data-sort-id]:has-text("Tempo Song E2E: Chorus")'), /Ziel 74/);
  await t.fill('#a_song', 'Tempo Song E2E'); await t.locator('#a_part').waitFor(); await t.selectOption('#a_part', { label: 'Baustein: Chorus' }); await t.click('#assignForm button[type=submit]'); await t.getByText('Du hast den Baustein schon aufgegeben').waitFor();
  ok('Baustein in der Stunde aufgeben: Auswahl nach Song, Tempo 45 bis Original Tempo, kein Doppel');
  await t.evaluate(async () => { for (const a of S.file.assignments.filter((x) => /Tempo Song E2E/.test(x.title || x.free_text))) await api('/api/t/assignment/delete', { id: a.id }); const f = await api('/api/t/student', { id: S.file.student.id }); f.course = S.file.course; S.file = f; openOverlay(lessonView); });
  await t.fill('#a_song', ''); assert.equal(await t.inputValue('#a_from'), '45'); ok('Song Hausaufgabe: nur Original Tempo, kein Bereich'); } if (await t.locator('#sugBox').count()) { assert.equal(await t.locator('#sugBox').evaluate((d) => d.open), false); ok('Vorschläge zugeklappt'); } assert.match(await t.textContent('#lessonPractice'), /Geübt seit .*: \d+ min an \d von 7 Tagen/); ok('Übungszeit oben in der Stunde');
  assert.equal(await t.inputValue('#a_from'), '45'); assert.equal(await t.inputValue('#a_bpm'), '100');
  await t.selectOption('#a_ex', { label: 'Grooves: Paradiddle Groove' });
  assert.equal(await t.inputValue('#a_from'), '45'); assert.equal(await t.inputValue('#a_bpm'), '96'); ok('Tempo Standard 45 bis 100, eigenes Ziel der Übung gilt');
  await t.fill('#a_min', '15'); await t.click('#assignForm button[type=submit]'); await t.getByText('Paradiddle Groove aufgegeben').waitFor();
  await t.fill('#a_free', 'Heilige Braut, Strophe mitspielen'); await t.click('#assignForm button[type=submit]');
  await t.getByText('Heilige Braut, Strophe mitspielen aufgegeben').waitFor();
  assert.equal(await t.locator('[data-sort="asg"] > [data-sort-id^="draft:"]').count(), 0, 'keine Entwürfe mehr, sofort gespeichert');
  { const items = t.locator('[data-sort="asg"] > [data-sort-id]'); const n = await items.count(); const h = await items.nth(n - 1).locator('[data-drag]').boundingBox(), first = await items.nth(0).boundingBox();
    await t.mouse.move(h.x + 10, h.y + h.height / 2); await t.mouse.down(); await t.mouse.move(h.x + 10, first.y + 3, { steps: 10 }); await t.mouse.up(); await t.getByText('Reihenfolge gespeichert').waitFor();
    const f = await t.evaluate(async () => (await api('/api/t/student', { id: S.file.student.id })).assignments.filter((a) => a.status === 'offen').map((a) => (a.title || a.free_text).slice(0, 7)));
    assert.equal(f[0], 'Heilige', 'neue Hausaufgabe ganz nach oben gezogen, ohne Stunde zu beenden');
    ok('Neue Hausaufgaben sofort gespeichert und zwischen alten sortierbar'); }
  await t.fill('#g_title', 'Groove sauber auf 96'); await t.click('#goalForm button[type=submit]');
  await t.fill('#l_shared', 'Hi Hat locker lassen.'); await t.fill('#l_priv', 'Wirkte müde');
  // Entwurf überlebt Neuladen
  await t.reload(); await t.click('[data-tab=heute]'); await t.click('section[aria-label="Gerade dran"] [data-act=lesson]');
  assert.equal(await t.inputValue('#l_shared'), 'Hi Hat locker lassen.'); ok('Stundenentwurf überlebt Neuladen');
  await t.screenshot({ path: OUT + '/t-stunde-1440.png' });
  await t.click('[data-act=finishLesson]'); await t.getByText(/Stunde (gespeichert|von heute ergänzt)/).waitFor(); ok('Stunde beendet');

  // Schüler am iPhone öffnet Link
  const sc = await ctx({ colorScheme: 'dark' }); const s = await sc.newPage(); s.on('pageerror', (e) => errors.push('Schüler: ' + e.message));
  await s.goto(studentLink);
  await s.getByRole('heading', { name: 'Heute üben' }).waitFor(); ok('Schüler Login per Link');
  { const code = studentLink.split('#c=')[1];
    assert.equal(new URL(s.url()).hash, '#c=' + code, 'Code bleibt im Browser für Zum Home Bildschirm');
    assert.equal(await s.getAttribute('link[rel=manifest]', 'href'), '/api/manifest?c=' + code + '&k=drums');
    assert.equal(await s.getAttribute('link[rel=apple-touch-icon]', 'href'), 'icon-drums-180.png', 'Schlagzeug Symbol für Schlagzeugschüler');
    const man = await s.evaluate(async () => (await fetch(document.querySelector('link[rel=manifest]').href)).json());
    assert.equal(man.start_url, '/#c=' + code); assert.equal(man.icons[0].src, '/icon-drums-180.png');
    const devs = () => s.evaluate(() => localStorage.getItem('ph_token'));
    const tok = await devs(); await s.reload(); await s.getByRole('heading', { name: 'Heute üben' }).waitFor(); assert.equal(await devs(), tok, 'Neuladen meldet nicht neu an');
    // Home Bildschirm App: eigener leerer Speicher, startet ohne Link. Ganzen Link einfügen geht.
    const hc = await ctx({}); const h = await hc.newPage(); await h.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { get: () => true }); });
    await h.goto(studentLink.split('#')[0]); await h.getByText('Home Bildschirm').waitFor();
    await h.fill('#code', studentLink); await h.click('#loginForm button[type=submit]'); await h.getByRole('heading', { name: 'Heute üben' }).waitFor();
    assert.equal(new URL(h.url()).hash, '', 'In der Home Bildschirm App kein Code in der Adresse');
    await h.goto('about:blank'); await h.goto(studentLink); await h.getByRole('heading', { name: 'Heute üben' }).waitFor(); assert.equal(new URL(h.url()).hash, '');
    await hc.close(); }
  ok('Link: Code bleibt im Browser, Manifest Start Link mit Code, Home Bildschirm App nimmt ganzen Link an');
  const body = await s.textContent('body');
  assert.ok(body.includes('Paradiddle Groove') && body.includes('Heilige Braut'));
  assert.equal(await s.locator('.task-title .asg-num').first().textContent(), '1.');   assert.ok(!body.includes('Wirkte müde'), 'private Notiz unsichtbar'); ok('Schüler sieht Hausaufgaben, nicht die private Notiz');
  await s.screenshot({ path: OUT + '/s-ueben-390-dark.png', fullPage: true });
  // Schüler schreibt eigenen Beat, Oti übernimmt ihn in die Bibliothek
  await s.click('[data-act=myBeatNew]'); await s.locator('#myBeatForm').waitFor();
  await s.fill('#mb_title', 'Jonas Fill E2E');
  await s.click('.nt-cell[data-nt=mb][data-k=sn][data-i="0"]'); await s.click('.nt-cell[data-nt=mb][data-k=bd][data-i="2"]');
  await s.click('#myBeatForm button[type=submit]'); await s.getByText('Jonas Fill E2E').first().waitFor();
  await s.click('.card:has-text("Jonas Fill E2E") [data-act=myBeatPlay]'); await s.waitForTimeout(300); await s.click('.card:has-text("Jonas Fill E2E") [data-act=myBeatPlay]');
  ok('Schüler schreibt eigenen Beat und spielt ihn ab');
  await t.evaluate(async () => { await openStudent(S.file.student.id); });
  await t.click('.card:has-text("Jonas Fill E2E") [data-act=beatEditT]'); await t.locator('#myBeatForm').waitFor(); await t.getByText('Beat von Jonas bearbeiten').waitFor();
  await t.click('.nt-cell[data-nt=mb][data-k=bd][data-i="0"]'); await t.click('#myBeatForm button[type=submit]'); await t.getByText('Beat gespeichert').waitFor();
  assert.ok(await t.evaluate(() => JSON.parse(S.file.beats.find((b) => b.title === 'Jonas Fill E2E').notation).tracks.bd.includes(0)), 'Oti Änderung gespeichert'); ok('Oti bearbeitet Schüler Beat vor der Übernahme');
  await t.click('.card:has-text("Jonas Fill E2E") [data-act=beatApprove]'); await t.getByText('Jetzt in der Bibliothek').first().waitFor();
  assert.ok(await t.evaluate(() => S.exercises.some((e) => e.title === 'Jonas Fill E2E')));
  await t.evaluate(() => closeOverlay());
  await s.reload(); await s.getByText('Von Oti in die Bibliothek übernommen').first().waitFor();
  ok('Oti übernimmt Schüler Beat, Schüler sieht übernommen');
  { // Push (18.11.2026): Karte unter Mehr, Antippen der Meldung (#s=ID) öffnet die Akte
    await t.click('[data-tab=mehr]'); await t.locator('#pushCard').waitFor(); await t.locator('#pushCard').screenshot({ path: OUT + '/t-push-karte.png' });
    const sid = await t.evaluate(() => S.data.students.find((x) => x.first_name === 'Jonas').id);
    await t.evaluate((sid) => { location.hash = 's=' + sid; return openFromHash(); }, sid);
    await t.getByRole('heading', { name: 'Jonas', exact: true }).waitFor(); assert.equal(await t.evaluate(() => location.hash), '');
    await t.evaluate(() => closeOverlay()); await t.click('[data-tab=heute]');
    ok('Benachrichtigungen unter Mehr, Meldung öffnet die Akte des Schülers'); }

  // Übungssitzung: Stoppuhr starten, 12 Minuten vorspulen, beenden
  await s.click('.card:has-text("Paradiddle Groove") [data-act=practice]');
  await s.waitForTimeout(300); // Stoppuhr startet beim Öffnen von selbst
  await s.evaluate(() => { const r = JSON.parse(localStorage.getItem('ph_run')); r.runningSince -= 12 * 60000; localStorage.setItem('ph_run', JSON.stringify(r)); });
  await s.click('[data-act=bpm][data-d="5"]');
  await s.click('[data-act=metronome]'); await s.waitForTimeout(400); await s.click('[data-act=metronome]');
  await s.waitForTimeout(300);
  assert.match(await s.textContent('#clockRing'), /12:0\d/); ok('Stoppuhr läuft mit Zeitstempeln');
  await s.screenshot({ path: OUT + '/s-session-390-dark.png' });
  // Neuladen mitten in der Sitzung verliert nichts
  await s.reload(); await s.click('[data-act=resumePractice]');
  assert.match(await s.textContent('#clockRing'), /12:\d\d/); ok('Laufende Sitzung überlebt Neuladen');
  await s.click('[data-act=endPractice]');
  await s.fill('#fin_bpm', '88'); await s.click('[data-act=feel][data-v="4"]'); await s.click('#finishForm button[type=submit]');
  await s.getByText('12 min gespeichert').waitFor(); ok('Sitzung gespeichert');
  await s.waitForFunction(() => (JSON.parse(localStorage.getItem('ph_outbox') || '[]')).length === 0); ok('Ausgang leer, Server hat die Sitzung');

  // Schutz der Übezeit (18.11.2026): Hintergrund, Herzschlag, 5 Minuten Stille, Aufwärmen
  {
    const el = () => s.evaluate(() => runElapsed(JSON.parse(localStorage.getItem('ph_run'))));
    const run = () => s.evaluate(() => JSON.parse(localStorage.getItem('ph_run')));
    const hide = (h) => s.evaluate((h) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => h ? 'hidden' : 'visible' }); document.dispatchEvent(new Event('visibilitychange')); }, h);
    await s.evaluate(() => localStorage.setItem('ph_noDraft', '1')); // Pausen Tests manipulieren die Uhr, keine Zwischenstände senden
    await s.click('.card:has-text("Paradiddle Groove") [data-act=practice]'); await s.waitForTimeout(300);
    assert.ok((await run()).runningSince, 'läuft');
    await hide(true); assert.equal((await run()).runningSince, null); assert.equal((await run()).paused, 'hidden');
    const e1 = await el(); await s.waitForTimeout(1500); assert.equal(await el(), e1, 'im Hintergrund zählt nichts');
    await hide(false); await s.getByText('Stoppuhr pausiert').waitFor(); ok('Bildschirm gesperrt: Stoppuhr pausiert, Zeit gespeichert, Hinweis');
    await s.click('#pausedNote [data-act=startStop]'); assert.ok((await run()).runningSince); assert.equal(await s.locator('#pausedNote').count(), 0);
    // App lief nicht: 10 Minuten seit Start, letztes Lebenszeichen vor 8 Minuten
    await s.evaluate(() => { const r = JSON.parse(localStorage.getItem('ph_run')); const n = Date.now(); r.accumulated = 0; r.runningSince = n - 10 * 60000; r.hb = n - 8 * 60000; localStorage.setItem('ph_run', JSON.stringify(r)); GUARD.last = n; });
    await s.waitForTimeout(1300); { const r = await run(); assert.equal(r.runningSince, null); assert.equal(r.paused, 'away'); const m = r.accumulated / 60000; assert.ok(m > 1.9 && m < 2.1, 'nur 2 min gezählt, war ' + m); }
    ok('Herzschlag: Zeit ohne laufende App zählt nicht');
    // 4 Minuten still: Warnung, Ich übe weiter
    await s.click('[data-act=startStop]'); await s.evaluate(() => { GUARD.last = Date.now() - 4 * 60000 - 1000; });
    await s.locator('#idleWarn').waitFor(); await s.evaluate(() => scrollTo(0, 0)); await s.screenshot({ path: OUT + '/s-schutz-warnung-390-dark.png' }); await s.click('[data-act=stillHere]'); await s.waitForTimeout(300); assert.equal(await s.locator('#idleWarn').count(), 0); assert.ok((await run()).runningSince);
    ok('4 Minuten Stille: Warnung, Ich übe weiter setzt zurück');
    // 5 Minuten still: Stopp, stille Minuten abgezogen
    await s.evaluate(() => { const r = JSON.parse(localStorage.getItem('ph_run')); const n = Date.now(); r.accumulated = 0; r.runningSince = n - 20 * 60000; r.hb = n; localStorage.setItem('ph_run', JSON.stringify(r)); GUARD.last = n - 5 * 60000 - 500; });
    await s.waitForTimeout(1300); { const r = await run(); assert.equal(r.runningSince, null); assert.equal(r.paused, 'idle'); const m = r.accumulated / 60000; assert.ok(m > 14.9 && m < 15.1, '15 min gezählt, war ' + m); }
    await s.getByText('5 Minuten ohne Metronom').waitFor(); await s.evaluate(() => scrollTo(0, 0)); await s.screenshot({ path: OUT + '/s-schutz-pause-390-dark.png' }); ok('5 Minuten ohne Metronom, Beat, Video: Stoppuhr stoppt, Stille zählt nicht');
    // Metronom zählt als Aktivität
    await s.click('#pausedNote [data-act=startStop]'); await s.evaluate(() => { GUARD.last = Date.now() - 4 * 60000 - 1000; });
    await s.click('[data-act=metronome]'); await s.waitForTimeout(1300); assert.equal(await s.locator('#idleWarn').count(), 0); await s.click('[data-act=metronome]');
    ok('Laufendes Metronom hält die Stoppuhr am Leben');
    // Aufwärmen: nur mit Metronom oder Übung
    await s.evaluate(() => { const r = JSON.parse(localStorage.getItem('ph_run')); S.data.assignments.find((x) => x.id === r.assignment_id).category = 'Aufwärmen'; });
    await s.waitForTimeout(1300); assert.equal((await run()).runningSince, null, 'Aufwärmen ohne Ton steht');
    const w0 = await el(); await s.waitForTimeout(1200); assert.equal(await el(), w0);
    await s.click('[data-act=metronome]'); await s.waitForTimeout(2300); assert.ok((await run()).runningSince, 'läuft mit Metronom'); assert.ok(await el() > w0 + 1000);
    await s.click('[data-act=metronome]'); await s.waitForTimeout(1300); assert.equal((await run()).runningSince, null, 'steht wieder');
    await s.getByText('Beim Aufwärmen läuft die Zeit nur').waitFor();
    ok('Aufwärmen: Stoppuhr läuft nur mit Metronom oder Übung');
    await s.evaluate(() => scrollTo(0, 0)); await s.screenshot({ path: OUT + '/s-schutz-aufwaermen-390-dark.png' });
    await s.evaluate(() => { localStorage.removeItem('ph_run'); }); await s.reload(); await s.getByRole('heading', { name: 'Heute üben' }).waitFor();
    // Ganzer Song: keine Tempo Frage am Ende
    await s.evaluate(() => { S.data.assignments.push({ id: 'fake-song', song_id: 'fake', title: 'Ganzer Song', status: 'offen', minutes_per_day: 10, subs: [] }); startPractice('fake-song'); const r = store.get('run'); r.runningSince -= 2 * 60000; store.set('run', r); });
    await s.click('[data-act=endPractice]'); await s.locator('#finishForm').waitFor(); assert.equal(await s.locator('#fin_bpm').count(), 0, 'keine Tempo Frage bei ganzem Song');
    ok('Ganzer Song: keine Tempo Frage am Ende');
    // Eigenen Baustein beim Üben schreiben (18.11.2026): Song zeigt Baustein, freie Aufgabe Beat, nach dem Speichern zurück in die Übung
    await s.evaluate(() => { clearInterval(tickTimer); localStorage.removeItem('ph_run'); closeAskEnd(); S.overlay = null; render(); });
    await s.evaluate(() => { startPractice('fake-song'); });
    assert.equal(await s.locator('#practiceWrite [data-act=myBeatNew][data-song="fake"]').count(), 1, 'Song: Baustein schreiben mit Song');
    await s.evaluate(() => { clearInterval(tickTimer); localStorage.removeItem('ph_run'); S.overlay = null; S.data.assignments.push({ id: 'fake-free', free_text: 'Freies Üben E2E', status: 'offen', minutes_per_day: 10 }); startPractice('fake-free'); });
    await s.click('#practiceWrite [data-act=myBeatNew]'); await s.locator('#myBeatForm').waitFor();
    await s.click('[data-act=close]'); await s.locator('#clockRing').waitFor(); ok('Zurück aus dem Beat führt in die laufende Übung');
    await s.click('#practiceWrite [data-act=myBeatNew]'); await s.fill('#mb_title', 'Fill aus Übung E2E');
    await s.click('.nt-cell[data-nt=mb][data-k=sn][data-i="0"]'); await s.click('#myBeatForm button[type=submit]');
    await s.locator('#clockRing').waitFor(); assert.ok(await s.evaluate(() => !!localStorage.getItem('ph_run')), 'Übung läuft weiter');
    assert.ok(await s.evaluate(() => S.data.my_beats.some((b) => b.title === 'Fill aus Übung E2E')));
    await s.evaluate(() => scrollTo(0, 0)); await s.locator('#practiceWrite').screenshot({ path: OUT + '/s-baustein-in-uebung.png' });
    ok('Beim Üben eigenen Beat oder Baustein schreiben, gespeichert, zurück in der Übung');
    // Video außerhalb der App: Uhr hält an, beim Zurückkommen Frage (18.11.2026)
    await s.evaluate(() => { clearInterval(tickTimer); localStorage.removeItem('ph_run'); S.overlay = null; S.data.assignments.push({ id: 'fake-ext', free_text: 'Mitspielen E2E', url: 'https://example.com/video', status: 'offen', minutes_per_day: 10 }); startPractice('fake-ext'); });
    const extClick = () => s.evaluate(() => { document.addEventListener('click', (e) => { if (e.target.closest('a[href^="https://example.com"]')) e.preventDefault(); }, { once: true }); document.querySelector('.sheet a[href="https://example.com/video"], a[href="https://example.com/video"]').click(); });
    await extClick();
    { const r = await s.evaluate(() => JSON.parse(localStorage.getItem('ph_run'))); assert.equal(r.runningSince, null); assert.equal(r.paused, 'ext'); }
    await s.evaluate(() => { const r = JSON.parse(localStorage.getItem('ph_run')); r.accumulated = 60000; r.extSince = Date.now() - 6 * 60000; localStorage.setItem('ph_run', JSON.stringify(r)); openOverlay(practiceView); });
    await s.getByText('Hast du beim Video mitgespielt?').waitFor(); await s.evaluate(() => scrollTo(0, 0)); await s.locator('#extAsk').screenshot({ path: OUT + '/s-extern-frage.png' });
    await s.click('[data-act=extYes]'); { const r = await s.evaluate(() => JSON.parse(localStorage.getItem('ph_run'))); assert.ok(r.runningSince); const m = r.accumulated / 60000; assert.ok(m > 6.9 && m < 7.1, '1 + 6 min, war ' + m); }
    await extClick();
    await s.evaluate(() => { const r = JSON.parse(localStorage.getItem('ph_run')); r.extSince = Date.now() - 40 * 60000; localStorage.setItem('ph_run', JSON.stringify(r)); openOverlay(practiceView); });
    const acc0 = await s.evaluate(() => JSON.parse(localStorage.getItem('ph_run')).accumulated);
    await s.click('[data-act=extNo]'); assert.equal(await s.evaluate(() => JSON.parse(localStorage.getItem('ph_run')).accumulated), acc0, 'Nein zählt nichts');
    ok('Video außerhalb: Uhr pausiert, Ja zählt die Zeit draußen (höchstens 15 min), Nein zählt nichts');
    await s.evaluate(() => { clearInterval(tickTimer); localStorage.removeItem('ph_run'); }); await s.reload(); await s.getByRole('heading', { name: 'Heute üben' }).waitFor();
    await s.evaluate(() => { clearInterval(tickTimer); localStorage.removeItem('ph_run'); localStorage.removeItem('ph_noDraft'); }); await s.reload(); await s.getByRole('heading', { name: 'Heute üben' }).waitFor();
  }

  // Unterrichtsmodus: nur Oti schaltet, im Modus zählt Üben nicht
  assert.equal(await s.locator('[data-act=lessonModeOn]').count(), 0); ok('Kein Unterrichtsmodus Schalter beim Schüler');
  await t.evaluate(async () => { await openLesson(S.file.student.id); });
  assert.match(await t.textContent('body'), /Unterrichtsmodus beim Schüler an/);
  await s.evaluate(async () => { await refreshLessonMode(); }); await s.getByText('Oti hat die Stunde gestartet').waitFor();
  { const before = await s.evaluate(() => S.data.sessions.length);
    await s.evaluate(() => startPractice(null)); await s.waitForTimeout(200);
    await s.evaluate(() => { const r = JSON.parse(localStorage.getItem('ph_run')); r.runningSince -= 5 * 60000; localStorage.setItem('ph_run', JSON.stringify(r)); });
    await s.click('[data-act=endPractice]'); await s.getByText('nicht als Übungszeit gespeichert').waitFor(); await s.click('#finishForm button[type=submit]');
    await s.getByText('Unterricht: zählt nicht als Übungszeit').waitFor();
    assert.equal(await s.evaluate(() => JSON.parse(localStorage.getItem('ph_outbox') || '[]').length), 0);
    assert.equal(await s.evaluate(() => S.data.sessions.length), before); }
  await t.click('[data-act=teacherLive][data-v="0"]'); await t.getByText('Unterrichtsmodus beim Schüler aus').first().waitFor();
  await s.evaluate(async () => { await refreshLessonMode(); }); await s.getByText('Unterricht läuft').waitFor({ state: 'detached' });
  await t.evaluate(() => { S.lesson = null; closeOverlay(); });
  ok('Unterrichtsmodus: Stunde bei Oti öffnen schaltet ihn beim Schüler an, Aus Knopf schaltet ab');

  // Offline üben, dann nachsenden
  await sc.setOffline(true);
  await s.evaluate(() => startPractice(null)); await s.waitForTimeout(200);
  await s.evaluate(() => { const r = JSON.parse(localStorage.getItem('ph_run')); r.runningSince -= 5 * 60000; localStorage.setItem('ph_run', JSON.stringify(r)); });
  await s.click('[data-act=endPractice]'); await s.click('#finishForm button[type=submit]');
  await s.getByText('wird gesendet').waitFor(); ok('Offline: Sitzung wartet im Ausgang');
  await sc.setOffline(false); await s.waitForTimeout(300); await s.evaluate(() => window.dispatchEvent(new Event('online')));
  await s.waitForFunction(() => (JSON.parse(localStorage.getItem('ph_outbox') || '[]')).length === 0); ok('Online: Sitzung nachgesendet');

  await s.click('[data-tab=fortschritt]'); await s.getByText('Tempo').waitFor();
  assert.ok((await s.textContent('body')).includes('88')); ok('Fortschritt zeigt 88 von 96 BPM');
  await s.screenshot({ path: OUT + '/s-fortschritt-390-dark.png', fullPage: true });

  // Eltern
  const pc = await ctx({ colorScheme: 'light' }); const p = await pc.newPage(); p.on('pageerror', (e) => errors.push('Eltern: ' + e.message));
  await p.goto(parentLink);
  await p.getByText('Elternansicht').waitFor();
  assert.ok(!(await p.textContent('body')).includes('Wirkte müde'));
  await p.screenshot({ path: OUT + '/p-390-light.png', fullPage: true });
  await p.click('[data-act=consent]'); await p.getByText('Einwilligung gegeben').waitFor(); ok('Eltern geben Einwilligung');
  assert.equal(await p.locator('[data-act=startStop], [data-act=practice]').count(), 0); ok('Eltern haben keine Übe Buttons');

  // Lehrer sieht Übezeit
  await t.click('[data-tab=schueler]'); await t.reload(); await t.click('[data-tab=schueler]');
  await t.getByText('17 min seit letzter Stunde').waitFor(); ok('Lehrer sieht 17 min (12 + 5)');
  await t.screenshot({ path: OUT + '/t-schueler-1440.png' });
  // Lehrer: Link an Hausaufgabe hängen und Schüleransicht als Vorschau
  await t.locator('[data-act=student]').first().click(); await t.locator('.sheet [data-act=preview]').waitFor();
  {
    await t.locator('[data-act=addLink]').first().click();
    await t.locator('input[id^=lki_]').first().fill('youtu.be/dQw4w9WgXcQ');
    await t.locator('[data-act=saveLink]').first().click(); await t.getByText('Link gespeichert').waitFor(); ok('Lehrer hängt YouTube Link an Hausaufgabe');
    const before = await t.evaluate(() => S.file.sessions.length);
    await t.click('.sheet [data-act=preview]'); await t.getByText('Simulation als').waitFor();
    assert.ok(await t.locator('.thumb').count() >= 1); ok('Vorschau zeigt Schüleransicht mit Videobild');
    await t.locator('[data-act=practice]').first().click(); await t.waitForTimeout(300);
    await t.evaluate(() => { const r = JSON.parse(localStorage.getItem('ph_pv_run')); r.runningSince -= 5 * 60000; localStorage.setItem('ph_pv_run', JSON.stringify(r)); });
    await t.click('[data-act=endPractice]'); await t.click('[data-act=feel][data-v="4"]'); await t.click('#finishForm button[type=submit]');
    await t.getByText('5 min gespeichert').waitFor();
    await t.click('[data-act=endPreview]');
    assert.equal(await t.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ph_pv_')).length), 0, 'Sandbox geleert');
    assert.equal(await t.evaluate(() => S.role), 'teacher');
    const after = (await t.evaluate(() => api('/api/t/student', { id: S.file.student.id }))).sessions.length;
    assert.equal(after, before, 'Simulation schreibt nichts in die Datenbank'); ok('Simulation: als Schüler üben, nichts gespeichert, Lehrer danach zurück');
    await t.click('[data-act=close]');
  }
  // Import aus Datei (Beispieldaten)
  const seedPath = require('path').join(require('os').tmpdir(), 'ph-seed-test.json');
  require('fs').writeFileSync(seedPath, JSON.stringify([{ first_name: 'Testa', weekday: 2, lesson_time: '10:00', lesson_minutes: 40, instrument: 'Gitarre', profile_note: 'Beispiel', lessons: [{ date: '2025-01-01', minutes: 40, notes_teacher: 'Alt 1' }, { date: '2025-01-08', notes_teacher: 'Alt 2' }], assignments: [{ free_text: 'Akkorde G C D' }] }, { first_name: 'Jonas', lessons: [] }]));
  await t.click('[data-tab=mehr]'); await t.setInputFiles('#importFile', seedPath);
  await t.getByText('Fertig: 1 Schüler, 2 Stunden, 1 Hausaufgaben importiert.').waitFor(); ok('Import aus Datei, vorhandene Schüler übersprungen');
  const tm = await b.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light' }); const tp = await tm.newPage();
  await tp.goto(APP); await tp.fill('#code', 'LEHRER2345XY'); await tp.click('button[type=submit]'); await tp.getByRole('heading', { name: 'Heute', exact: true }).waitFor();
  await tp.screenshot({ path: OUT + '/t-heute-390-light.png', fullPage: true });

  // Noten Editor: Lehrer schreibt einen Beat, gibt ihn als Hausaufgabe, Schüler sieht und spielt ihn
  await t.click('[data-tab=bibliothek]'); await t.click('[data-act=newExercise]'); await t.click('[data-act=addBeat]');
  await t.fill('#e_title', 'Rock Beat 1');
  await t.click('.nt-cell[data-k=bd][data-i="10"]');
  assert.equal(await t.getAttribute('.nt-cell[data-k=bd][data-i="10"]', 'aria-pressed'), 'true');
  await t.click('.nt-cell[data-k=ho][data-i="14"]');
  assert.equal(await t.getAttribute('.nt-cell[data-k=hh][data-i="14"]', 'aria-pressed'), 'false', 'HiHat zu und offen schließen sich aus');
  await t.selectOption('#ex-tp1', '8'); await t.getByText('8tel Triole auf Schlag 2').waitFor();
  assert.equal(await t.isDisabled('.nt-cell[data-k=sn][data-i="7"]'), true, '4. Feld der Triole gesperrt'); await t.click('.nt-cell[data-k=sn][data-i="5"]'); await t.click('.nt-cell[data-k=sn][data-i="6"]');
  assert.match(await t.textContent('#ex .nt-grid tr'), /2tate/); assert.ok(await t.locator('#ex .nt-staff text:text-is("3")').count() >= 1, 'Triolen 3 im Notenbild');
  await t.selectOption('#ex-tp1', '16'); assert.equal(await t.locator('#ex [data-k=sn][data-tup^="1:"]').count(), 6, '16tel Triole: 6 Felder');
  await t.click('#ex [data-k=sn][data-tup="1:0"]'); await t.click('#ex [data-k=sn][data-tup="1:3"]'); assert.equal(await t.getAttribute('#ex [data-k=sn][data-tup="1:3"]', 'aria-pressed'), 'true');
  assert.equal(await t.locator('#ex .nt-staff text:text-is("3")').count(), 2, '16tel Triole: zweimal 3');
  await t.selectOption('#ex-tp2', 'q'); assert.equal(await t.locator('#ex [data-k=cr][data-tup^="2:"]').count(), 3, 'Viertel Triole: 3 Felder über 2 Schläge'); assert.equal(await t.isDisabled('#ex-tp3'), true);
  await t.click('#ex [data-k=cr][data-tup="2:1"]');
  const saved = await t.evaluate(() => JSON.parse(JSON.stringify(S.nt.ex))); assert.deepEqual(saved.tup, [{ g: 1, t: '16' }, { g: 2, t: 'q' }]); assert.deepEqual(saved.tupn, { sn: ['1:0', '1:3'], cr: ['2:1'] });
  await t.click('[data-nt-act=play]'); await t.waitForTimeout(400); await t.click('[data-nt-act=play]');
  await t.selectOption('#ex-tp2', ''); await t.selectOption('#ex-tp1', ''); assert.equal(await t.locator('#ex [data-tup]').count(), 0, 'zurück auf normal');
  ok('Editor: 8tel, 16tel und Viertel Triolen pro Schlag, Felder, Notenbild mit 3, Abspielen');
  await t.selectOption('#ex-bars', '2'); await t.click('[data-nt-bar="1"]');
  assert.equal(await t.isChecked('[data-nt-ctl=repeat]'), true, 'neuer Takt wiederholt den ersten'); ok('Editor: Schläge setzen, 2 Takte, Takt 2 wiederholt');
  await t.click('[data-nt-act=play]'); await t.waitForTimeout(500); await t.click('[data-nt-act=play]');
  await t.screenshot({ path: OUT + '/t-beat-editor-1440.png', fullPage: true });
  await t.click('#exerciseForm button[type=submit]'); await t.getByText('Rock Beat 1').waitFor();
  assert.ok(await t.locator('.item:has-text("Rock Beat 1") .nt-svg:visible').count() === 1); ok('Beat gespeichert, Notenbild in der Bibliothek');
  await t.click('[data-tab=heute]'); await t.click('section[aria-label="Gerade dran"] [data-act=lesson]');
  await t.selectOption('#a_ex', { label: 'Grooves: Rock Beat 1' }); await t.click('#assignForm button[type=submit]');
  await t.click('[data-act=finishLesson]'); await t.getByText(/Stunde (gespeichert|von heute ergänzt)/).waitFor();
  { await t.click('[data-tab=schueler]'); await t.click('[data-act=student]:has-text("Jonas")'); await t.locator('[data-sort="asg"] [data-drag]').first().waitFor();
    const ids0 = await t.locator('[data-sort="asg"] > [data-sort-id]').evaluateAll((els) => els.map((e) => e.dataset.sortId));
    const h = t.locator('[data-sort="asg"] > [data-sort-id] >> nth=0').locator('[data-drag] .asg-num'); const last = t.locator('[data-sort="asg"] > [data-sort-id]').last();
    await t.locator('[data-sort="asg"]').evaluate((el) => el.scrollIntoView({ block: 'center' })); await t.waitForTimeout(150);
    const hb = await h.boundingBox(), lb = await last.boundingBox();
    await t.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2); await t.mouse.down(); await t.mouse.move(hb.x + 5, lb.y + lb.height - 2, { steps: 8 }); await t.mouse.up();
    await t.getByText('Reihenfolge gespeichert').waitFor();
    const ids1 = await t.locator('[data-sort="asg"] > [data-sort-id]').evaluateAll((els) => els.map((e) => e.dataset.sortId));
    assert.equal(ids1[ids1.length - 1], ids0[0]); assert.notDeepEqual(ids1, ids0);
    await s.reload(); await s.getByRole('heading', { name: 'Heute üben' }).waitFor();
    const sIds = await s.evaluate(() => S.data.assignments.filter((a) => a.status === 'offen').map((a) => a.id));
    assert.deepEqual(sIds.filter((x) => ids1.includes(x)), ids1, 'Schüler sieht dieselbe Reihenfolge'); ok('Hausaufgaben per Ziehen sortiert, Schüler sieht die Reihenfolge');
    await t.click('[data-act=close]'); }
  const card = s.locator('.card:has-text("Rock Beat 1")'); assert.equal(await card.locator('.nt-svg:visible').count(), 2, 'Handy: 1 Takt pro Zeile'); ok('Schüler sieht die Noten');
  await card.locator('[data-act=practice]').click(); await s.click('[data-act=beatPlay]');
  await s.waitForTimeout(600); assert.equal(await s.getAttribute('[data-act=beatPlay]', 'aria-label'), 'Stoppen'); assert.equal(await s.getAttribute('[data-act=beatPlay]', 'class'), 'play-btn lg', 'große Play Taste'); await s.click('[data-act=beatPlay]'); assert.equal(await s.getAttribute('[data-act=beatPlay]', 'aria-label'), 'Abspielen'); ok('Schüler spielt den Beat ab (Play Taste)');
  await s.click('[data-act=beatClick]'); assert.equal(await s.getAttribute('[data-act=beatClick]', 'aria-pressed'), 'true');
  await s.click('[data-act=beatPlay]'); await s.waitForTimeout(1500);
  assert.ok(await s.locator('#beats .met-dot.on').count() === 1, 'Punkt leuchtet im Beat'); assert.match(await s.textContent('#trk'), /[1-9]\d* Takte/);
  assert.ok(await s.locator('.met-btn.swing[data-act=beatClick]').count() === 1, 'Pendel schwingt im Beat');
  await s.click('[data-act=beatPlay]'); await s.waitForTimeout(400); assert.equal(await s.locator('.met-btn.swing').count(), 0, 'Pendel steht nach Stopp');
  await s.click('[data-act=metronome]'); await s.waitForTimeout(400); assert.equal(await s.locator('.met-start.swing[data-act=metronome]').count(), 1); await s.click('[data-act=metronome]');
  ok('Metronom im Beat: Klick an, Punkte laufen mit, Tracker zählt Takte, Pendel zeigt Metronom an');
  { const b0 = Number(await s.textContent('#bpmVal'));
    await s.click('[data-act=beatPlay]'); await s.waitForTimeout(300);
    await s.fill('#ma_bars', '1'); await s.fill('#ma_add', '10'); await s.fill('#ma_max', '300'); await s.check('#ma_on'); await s.dispatchEvent('#ma_on', 'change');
    await s.waitForFunction((b) => Number(document.querySelector('#bpmVal').textContent) >= b + 10, b0, { timeout: 12000 });
    await s.click('[data-act=beatPlay]'); await s.uncheck('#ma_on'); await s.click('[data-act=bpm][data-d="-5"]').catch(() => {});
    ok('Automatik im laufenden Beat einschalten macht ihn schneller'); }
  await s.selectOption('#met_sig', '3/4'); assert.equal(await s.locator('#beats .met-dot').count(), 3);
  await s.click('#beats .met-dot >> nth=1'); assert.ok(await s.locator('#beats .met-dot >> nth=1').evaluate((d) => d.classList.contains('acc0')));
  await s.click('[data-act=metSub][data-v="3"]'); await s.selectOption('#met_sound', 'holz');
  await s.click('[data-act=metronome]'); await s.waitForTimeout(700); assert.equal(await s.locator('#beats .met-dot.on').count(), 1); await s.click('[data-act=metronome]');
  assert.equal(await s.evaluate(() => DrumNotation.loadSamples().then(() => fetch('samples/hh.mp3').then((r) => r.ok))), true);
  await s.selectOption('#met_sig', '4/4'); ok('Metronom: Taktart, Betonung, Triolen, Klang, Samples geladen');
  await s.screenshot({ path: OUT + '/s-beat-390-dark.png', fullPage: true });
  await s.click('[data-act=minimize]'); await s.locator('#askEnd').waitFor(); await s.click('#askEnd [data-act=askEndClose]');
  assert.equal(await s.locator('#askEnd').count(), 0); await s.click('[data-act=minimize]'); await s.click('#askEnd [data-act=endPractice]');
  await s.locator('#finishForm').waitFor(); await s.click('[data-act=backToPractice]'); await s.click('[data-act=minimize]'); await s.click('#askEnd [data-force="1"]');
  assert.equal(await s.locator('#askEnd').count(), 0); ok('Zurück fragt: Sitzung beenden? Ja führt zum Abschluss, Nein läuft weiter');

  // Song Chart: Teile und Wiederholungstakte
  await t.click('[data-tab=bibliothek]'); await t.click('[data-act=newExercise]'); await t.click('[data-act=addBeat]'); await t.click('[data-nt-act=stick][data-p="RL"]');
  assert.deepEqual(await t.evaluate(() => Object.values(S.nt.ex.stick).join('')), 'RLRLRLRL'); assert.equal(await t.locator('.nt-stickrow .nt-stick').first().textContent(), 'R');
  await t.click('[data-nt-act=stick][data-p="RRLL"]'); assert.equal(await t.evaluate(() => Object.values(S.nt.ex.stick).join('')), 'RRLLRRLL');
  assert.ok(await t.locator('#ex .nt-staff text:text-is("L")').count() >= 4, 'Sticking unter den Noten');
  await t.click('#ex [data-nt-act=mode][data-m="a"]'); await t.click('#ex .nt-cell[data-k=hh][data-i="0"]'); await t.click('#ex [data-nt-act=mode][data-m="s"]'); await t.click('#ex .nt-cell[data-k=hh][data-i="2"]');
  assert.deepEqual(await t.evaluate(() => S.nt.ex.dyn), { 'hh:0': 'a', 'hh:2': 's' }); assert.equal(await t.getAttribute('#ex .nt-cell[data-k=hh][data-i="0"]', 'data-dyn'), 'a');
  await t.click('#ex [data-nt-act=mode][data-m=""]'); await t.click('#ex .nt-cell[data-k=hh][data-i="2"]'); assert.deepEqual(await t.evaluate(() => S.nt.ex.dyn), { 'hh:0': 'a' }, 'Note weg, Dynamik weg');
  await t.click('#ex [data-nt-act=mode][data-m="a"]'); await t.click('#ex .nt-cell[data-k=sn][data-i="9"]'); assert.ok(await t.evaluate(() => S.nt.ex.tracks.sn.includes(9)));
  await t.click('#ex .nt-cell[data-k=sn][data-i="9"]'); assert.ok(await t.evaluate(() => !S.nt.ex.tracks.sn.includes(9) && !S.nt.ex.dyn['sn:9']), 'im Betont Modus wieder entfernbar');
  await t.click('#ex [data-nt-act=mode][data-m="f"]'); await t.click('#ex .nt-cell[data-k=sn][data-i="12"]');
  assert.deepEqual(await t.evaluate(() => S.nt.ex.flam), { 'sn:12': 1 }); assert.equal(await t.textContent('#ex .nt-cell[data-k=sn][data-i="12"]'), 'fl', 'Flam sofort im Raster');
  assert.ok(await t.locator('#ex .nt-cell.nt-sel[data-k=sn][data-i="12"]').count() === 1 && await t.locator('#ex .nt-selmark').count() >= 1, 'angetippter Schlag markiert'); assert.ok(await t.locator('#ex .nt-grace').count() >= 1, 'Vorschlagsnote im Notenbild');
  await t.click('#ex [data-nt-act=play]'); await t.waitForTimeout(400); await t.click('#ex [data-nt-act=play]');
  await t.click('#ex .nt-cell[data-k=sn][data-i="12"]'); assert.ok(await t.evaluate(() => !S.nt.ex.tracks.sn.includes(12) && !S.nt.ex.flam['sn:12']));
  await t.click('#ex [data-nt-act=mode][data-m=""]'); await t.click('#ex .nt-cell[data-k=ss][data-i="6"]'); await t.click('#ex .nt-cell[data-k=tr][data-i="14"]');
  assert.ok(await t.evaluate(() => S.nt.ex.tracks.ss.includes(6) && S.nt.ex.tracks.tr.includes(14)), 'Sidestick und Tom Rim gesetzt');
  await t.click('#ex [data-nt-act=mode][data-m="f"]');
  await t.click('#ex .nt-cell[data-k=sn][data-i="12"]'); ok('Flam setzen, Vorschlagsnote zeigen, abspielen, wieder entfernen');
  await t.click('#ex [data-nt-act=mode][data-m=""]');
  await t.locator('#ex .nt-grid-wrap').screenshot({ path: __dirname + '/../t-dynamik-1440.png' }); ok('Beat Dynamik: betont und leise'); await t.click('[data-act=close]'); ok('Beat Sticking: R L und R R L L per Knopf');
  await t.click('[data-tab=bibliothek]'); await t.fill('#libQ', 'rock'); await t.waitForTimeout(100);
  assert.equal(await t.locator('#libList details[open] .item').count(), 1); assert.ok(await t.locator('#libList').textContent().then((x) => x.includes('Rock Beat 1')));
  await t.fill('#libQ', ''); await t.click('[data-act=libCat][data-v="Grooves"]'); assert.ok(await t.locator('#libList details').count() === 1);
  await t.click('[data-act=libCat][data-v=""]'); ok('Bibliothek: Suche und Kategorien');
  await t.click('[data-tab=bibliothek]'); await t.click('[data-act=newExercise]'); await t.click('[data-act=addBeat]'); await t.fill('#e_title', 'Song Chart Test');
  await t.selectOption('#ex-bars', '8'); await t.click('[data-nt-bar="4"]'); await t.fill('#ex-mark', 'Refrain'); await t.press('#ex-mark', 'Tab');
  await t.click('[data-nt-bar="4"]'); await t.uncheck('[data-nt-ctl=repeat]'); await t.click('.nt-cell[data-k=cr][data-i="64"]');
  assert.equal(await t.locator('#ex .nt-svg:visible').count(), 4, 'Laptop: 2 Takte pro Zeile, 8 Takte = 4 Zeilen');
  await t.click('#exerciseForm button[type=submit]'); await t.getByText('Song Chart Test').waitFor(); ok('Song Chart mit Teil und Wiederholungen gespeichert');

  // Gitarre: Akkorde, Schlagmuster, Tab
  await t.click('[data-act=newExercise]'); await t.click('[data-act=exTpl][data-v=guitar]'); await t.click('[data-act=addGuitar]'); await t.fill('#e_title', 'Worship Pattern G');
  await t.selectOption('#gx-add', 'Bm'); await t.click('[data-gt-act=addChord]');
  assert.ok((await t.textContent('#gx')).includes('Bm (Hm)'));
  assert.equal(await t.locator('#gx .gt-scell').count(), 0, 'Schlagmuster optional, erst nach Hinzufügen'); await t.click('#gx [data-gt-act=strumOn]');
  await t.click('#gx [data-gt-act=strumOff]'); assert.equal(await t.locator('#gx .gt-scell').count(), 0); await t.click('#gx [data-gt-act=strumOn]');
  await t.click('.gt-scell[data-gt-s="1"]'); await t.click('.gt-tcell[data-gt-t="5,0"]'); await t.click('[data-gt-act=fret][data-f="3"]');
  assert.ok((await t.textContent('#gx .gt-tab')).includes('3'));
  await t.click('[data-gt-act=playStrum]'); await t.waitForTimeout(400); await t.click('[data-gt-act=playStrum]');
  await t.click('#gx [data-gt-act=scaleOn]'); assert.equal(await t.locator('#gx .gt-sdot').count(), 12, 'A Moll Pentatonik Box 1: 12 Töne');
  await t.selectOption('#gx-stype', 'dur'); await t.selectOption('#gx-sroot', '7'); assert.equal(await t.locator('#gx .gt-sdot').count(), 17, 'G Dur Box wie Norbert (Grundton E Saite)');
  assert.match(await t.textContent('#gx'), /G Dur \(Ionisch\), Box, Grundton E Saite/); assert.match(await t.textContent('#gx'), /Töne: G A H C D E F#/); assert.match(await t.textContent('#gx'), /Zahlen oben = Finger/);
  await t.selectOption('#gx-ssys', '3nps'); assert.equal(await t.locator('#gx .gt-sdot').count(), 18, 'G Dur 3 Töne pro Saite');
  await t.selectOption('#gx-spos', '3'); assert.match(await t.textContent('#gx'), /Lage 3/);
  await t.click('[data-gt-act=playScale]'); await t.waitForTimeout(600); assert.equal(await t.locator('#gx .gt-sdot.on').count(), 1, 'Punkt leuchtet beim Abspielen'); await t.click('[data-gt-act=playScale]');
  await t.selectOption('#gx-spos', '1'); await t.click('[data-gt-act=scaleTab]'); await t.getByText('Tonleiter als Tabs übernommen').waitFor();
  ok('Tonleiter: Art, Grundton, Lage, Griffbrett, Abspielen, als Tabs übernehmen');
  await t.screenshot({ path: OUT + '/t-gitarre-1440.png', fullPage: true });
  await t.click('#exerciseForm button[type=submit]'); await t.getByText('Worship Pattern G').waitFor(); ok('Gitarren Übung mit Akkorden, Muster und Tab gespeichert');
  // Jonas auf Gitarre umstellen und Übung geben
  await t.click('[data-tab=schueler]'); await t.click('text=Jonas'); await t.click('[data-act=editStudent]'); await t.selectOption('#f_instr', 'Gitarre'); await t.click('#studentForm button[type=submit]');
  await t.getByText('Gitarre ·').waitFor();
  await t.click('.btn.primary[data-act=lesson]'); await t.selectOption('#a_ex', { label: 'Gitarre: Worship Pattern G' }); await t.click('#assignForm button[type=submit]'); await t.click('[data-act=finishLesson]'); await t.getByText(/Stunde (gespeichert|von heute ergänzt)/).waitFor();
  await s.reload(); await s.getByRole('heading', { name: 'Heute üben' }).waitFor();
  assert.equal(await s.locator('nav [data-tab=stimmen]').count(), 1, 'Gitarrenschüler hat Stimmen'); ok('Gitarrenschüler sieht Tab Stimmen');
  await s.locator('.card:has-text("Worship Pattern G") [data-act=practice]').click();
  assert.ok(await s.locator('#practiceGuitar .gt-chord').count() >= 5); await s.click('[data-act=gtPlay][data-mode=strum]'); await s.waitForTimeout(400); ok('Schüler sieht Akkorde und spielt Schlagmuster');
  await s.click('[data-act=gtPlay][data-mode=strum]'); assert.equal(await s.locator('#practiceGuitar .gt-sdot').count(), 18, 'Schüler sieht das Griffbrett'); await s.click('[data-act=gtPlay][data-mode=scale]'); await s.waitForFunction(() => document.querySelectorAll('#practiceGuitar .gt-sdot.on').length === 1, null, { timeout: 10000 }); // erst 4 Klicks Einzählen (ph-v107) await s.click('[data-act=gtPlay][data-mode=scale]'); ok('Schüler sieht und spielt die Tonleiter');
  await s.screenshot({ path: OUT + '/s-gitarre-390-dark.png' });
  await s.click('[data-act=minimize]'); if (await s.locator('#askEnd').count()) await s.click('#askEnd [data-force="1"]'); await s.click('[data-tab=stimmen]'); await s.click('[data-act=tuner]'); await s.waitForTimeout(1500);
  await s.selectOption('#capoKey', 'A'); assert.ok((await s.textContent('body')).includes('Capo 2')); ok('Stimmgerät startet, Capo Helfer rechnet A = G mit Capo 2');
  await s.screenshot({ path: OUT + '/s-stimmen-390-dark.png', fullPage: true });
  await s.click('[data-tab=ueben]');

  // Sperren
  await t.click('[data-tab=schueler]'); await t.click('[data-act=student]:has-text("Jonas")'); await t.click('.item:has-text("Schüler") [data-act=revoke]'); await t.locator('.toast', { hasText: 'Gesperrt' }).waitFor();
  await s.reload(); await s.getByText('Anmelden').waitFor(); ok('Gesperrter Schüler fliegt raus');

  // Baustein mit Notenbild (Claude Antwort lokal gestellt)
  await t.reload(); await t.getByRole('heading', { name: 'Heute', exact: true }).waitFor();
  await t.click('[data-tab=songs]'); await t.click('[data-act=songNew]'); await t.fill('#sn_title', 'Am Kreuz'); await t.click('#songNewForm button[type=submit]');
  await t.waitForTimeout(600); if (!(await t.getByText('Baustein hinzufügen').count())) await t.getByText('Am Kreuz').first().click();
  { assert.match(await t.textContent('[data-act=songTeach]'), /Im Unterricht/); await t.click('[data-act=songKindSet][data-v=worship]'); await t.getByText('Gespeichert').first().waitFor();
    assert.equal(await t.getAttribute('[data-act=songKindSet][data-v=worship]', 'aria-pressed'), 'true');
    await t.click('[data-act=close]'); await t.click('[data-act=songLang][data-v=unterricht]'); await t.click('[data-act=songKind][data-v=worship]');
    assert.match(await t.textContent('#songList'), /Am Kreuz/); await t.click('[data-act=songKind][data-v=andere]'); assert.doesNotMatch(await t.textContent('#songList'), /Am Kreuz/);
    await t.click('#songSugBox summary'); await t.locator('#songSugBox').getByText(/Keine weiteren Vorschläge|Stunde/).first().waitFor();
    await t.click('[data-act=songKind][data-v=worship]'); await t.locator('#songList').getByText('Am Kreuz').first().click(); await t.getByText('Baustein hinzufügen').waitFor();
    ok('Reiter Unterricht: Worship und Andere, Kategorie im Song umstellen, Vorschläge aus Notizen'); }
  await t.getByText('Baustein hinzufügen').waitFor(); await t.fill('#pt_notes', 'Hinweis bleibt');
  await t.setInputFiles('#pt_img', __dirname + '/../t-akte-1440.png'); await t.getByText('2 Beispiele erkannt').waitFor();
  assert.equal(await t.inputValue('#pt_title'), 'Beispiel 1'); assert.equal(await t.inputValue('#pt_notes'), 'Hinweis bleibt');
  await t.click('[data-act=ptPick][data-i="1"]'); await t.click('#partForm button[type=submit]'); await t.getByText('Baustein gespeichert').waitFor();
  assert.equal(await t.locator('[data-act=partPlay]').count(), 1); ok('Notenbild transkribiert, Beispiel gewählt, Baustein mit Noten gespeichert');
  { const sid = await t.evaluate(() => S.song.song.id); await t.evaluate(async (sid) => { await api('/api/t/song/links/add', { song_id: sid, lines: 'Original | https://youtu.be/abcdefghijk', version: 'Original' }).catch(() => {}); }, sid);
    const st = await t.evaluate(() => S.data.students[0].id);
    // Jonas ist oben auf Gitarre gestellt; Bausteine und Schlagzeug Videos gibt es nur für Schlagzeug (ph-v107)
    await t.evaluate(async (st) => { const x = (await api('/api/t/student', { id: st })).student; await api('/api/t/student/save', { ...x, instrument: 'Schlagzeug' }); }, st);
    await t.evaluate(async ([st, sid]) => { await api('/api/t/lesson/finish', { student_id: st, date: localDate(), new_assignments: [{ song_id: sid, version: 'Original', start_bpm: 45, target_bpm: 100 }] }); S.file = await api('/api/t/student', { id: st }); }, [st, sid]);
    const aid = await t.evaluate((sid) => S.file.assignments.find((a) => a.song_id === sid).id, sid);
    const keep = await t.evaluate(() => S.overlay);
    await t.evaluate(async (aid) => { const b = document.createElement('button'); b.dataset.act = 'asgDetail'; b.dataset.id = aid; document.body.append(b); b.click(); }, aid);
    await t.locator('.sheet [data-act=partPlay]').first().waitFor(); await t.locator('.sheet .yt iframe').first().waitFor({ state: 'attached' });
    ok('Song Hausaufgabe zeigt Video und Bausteine direkt');
    await t.click('.sheet summary:has-text("Metronom und Tempo")'); await t.evaluate(() => setBpm(60));
    await t.click('.sheet [data-act=partPlay]'); await t.waitForTimeout(300); assert.equal(await t.evaluate(() => DrumNotation.isPlaying()), true);
    await t.click('.sheet [data-act=bpm][data-d="5"]'); assert.equal(await t.textContent('#bpmVal'), '65'); await t.click('.sheet [data-act=partPlay]'); ok('Baustein spielt im Metronom Tempo, Plus ändert live');
    await t.evaluate(async (sid) => { S.song = await api('/api/song', { id: sid }); openOverlay(songView); }, sid); }
  await t.selectOption('#lk_ver', '__eigen'); await t.fill('#lk_custom', 'Drumcam'); await t.fill('#lk_lines', 'https://youtu.be/bcdefghijkl'); await t.click('#linksForm button[type=submit]');
  await t.locator('[data-act=songVer][data-v="Drumcam"]').first().waitFor(); await t.click('[data-act=songVer][data-v="Drumcam"] >> nth=0');
  await t.click('[data-act=linkEdit]'); await t.fill('#le_title', 'Probe Drumcam'); await t.selectOption('#le_ver', 'Oti Playthrough'); await t.click('#linkEditForm button[type=submit]');
  await t.getByText('Probe Drumcam').first().waitFor(); assert.ok(!(await t.locator('#lk_ver option', { hasText: 'Mittel' }).count())); ok('Videos: eigene Version, Titel und Version ändern, Mittel weg');
  await t.click('[data-act=partEdit]'); await t.fill('#pe_title', 'Groove Vers neu'); await t.click('#pe [data-k=sn][data-i="2"]'); await t.click('#partEditForm button[type=submit]');
  await t.getByText('Gespeichert, gilt überall').waitFor(); assert.ok((await t.evaluate(() => JSON.parse(S.song.parts[0].notation).tracks.sn)).includes(2)); assert.equal(await t.evaluate(() => S.song.parts[0].title), 'Groove Vers neu'); ok('Baustein bearbeiten: Titel und Noten');
  await t.evaluate(async () => { const sid = S.song.song.id, st = S.data.students[0]; S.previewFrom = S.overlay; S.file = await api('/api/t/student', { id: st.id }); startPreview(await api('/api/t/preview', { id: st.id })); S.song = await api('/api/song', { id: sid }); openOverlay(songView); });
  await t.click('[data-act=partPractice]'); await t.locator('#clockRing').waitFor(); assert.match(await t.textContent('.sheet h1'), /Am Kreuz: Groove Vers neu/);
  await t.evaluate(() => { const r = JSON.parse(localStorage.getItem('ph_pv_run')); r.runningSince -= 3 * 60000; localStorage.setItem('ph_pv_run', JSON.stringify(r)); });
  await t.evaluate(() => { const p = S.song.parts[0]; startPractice(null, { id: 'block2', title: 'Am Kreuz: Block 2', notation: p.notation, notes: '', song_id: S.song.song.id, factor: 1, bpm: 60 }); });
  assert.match(await t.textContent('.sheet h1'), /Block 2/); assert.match(await t.textContent('#clockRing'), /3:0\d/); ok('Zweiten Baustein im gleichen Song üben: springt nicht zurück, Zeit läuft weiter');
  await t.evaluate(() => { S.song.song.bpm = 70; MET.bpm = 200; });
  await t.click('[data-act=endPractice]'); assert.equal(await t.inputValue('#fin_bpm'), '70', 'höchstens Original Tempo'); await t.getByText('Original Tempo des Songs: 70 BPM').waitFor();
  await t.fill('#fin_bpm', '150'); await t.click('#finishForm button[type=submit]'); await t.getByText('3 min gespeichert').waitFor();
  assert.equal(await t.evaluate(() => S.data.sessions[0].bpm_reached), 70, 'gespeichert höchstens Original Tempo'); ok('Baustein: Tempo Frage höchstens Original Tempo des Songs');
  assert.match(await t.evaluate(() => S.data.sessions[0].note), /^Bausteine: Am Kreuz: Groove Vers neu, Am Kreuz: Block 2/); 
  { // Aufwärmen: nach der vorgegebenen Zeit stoppen Metronom und Beat, Hinweis erscheint, weiter üben möglich
    await t.evaluate(async () => { const a = S.data.assignments.find((x) => x.status === 'offen' && x.exercise_id) || S.data.assignments[0]; a.category = 'Aufwärmen'; a.minutes_per_day = 1; store.del('run'); await startPractice(a.id); });
    await t.evaluate(() => { const r = store.get('run'); r.runningSince -= 61000; store.set('run', r); metStart(); });
    await t.locator('#goalDone').waitFor(); assert.equal(await t.evaluate(() => MET.playing), false, 'Metronom gestoppt');
    await t.evaluate(() => metStart()); await t.waitForTimeout(600); assert.equal(await t.evaluate(() => MET.playing), true, 'weiter üben möglich');
    await t.evaluate(() => { metStop(); clearInterval(tickTimer); store.del('run'); closeOverlay(); });
    ok('Aufwärmen: Zeit erfüllt stoppt Metronom einmal, danach weiter'); }
  await t.click('[data-act=endPreview]'); ok('Baustein üben wie eine Übung (Stoppuhr, Sitzung mit Notiz)');
  await t.click('[data-act=close]');

  // Horizontaler Überlauf am iPhone
  for (const [pg, name] of [[s, 'Schüler'], [p, 'Eltern'], [tp, 'Lehrer iPhone']]) {
    const over = await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(over, false, name + ' scrollt seitlich');
  }
  ok('Kein seitliches Scrollen bei 390 px');

  // Reiner Gitarrenschüler: Stunde ohne Schlagzeug Teile, Gitarren Übung schreiben und aufgeben
  await t.evaluate(async () => { const sid = S.data.students[0].id; S.file = await api('/api/t/student', { id: sid }); const f = S.file.student;
    await api('/api/t/student/save', { ...f, id: f.id, instrument: 'Gitarre' }); await openLesson(sid); });
  assert.equal(await t.locator('#warmBox').count(), 0);
  assert.ok(await t.evaluate(() => [...document.querySelectorAll('#a_ex option')].every((o) => !o.value || (S.exercises.find((e) => e.id === o.value) || {}).category !== 'Aufwärmen')), 'Gitarrenschüler ohne Schlagzeug Übungen'); assert.equal(await t.locator('[data-act=lessonBeat]').count(), 0); assert.equal(await t.locator('#sugBox').count(), 0);
  await t.click('[data-act=lessonGuitar]'); await t.locator('#lg').waitFor();
  await t.fill('#a_free', 'G C Wechsel E2E'); await t.click('#assignForm button[type=submit]'); await t.getByText('G C Wechsel E2E aufgegeben').waitFor();
  assert.equal(await t.locator('#lg').count(), 0);
  // Schüler (Simulation): Akkordwechsel Trainer in der Gitarren Übung
  await t.click('.sheet [data-act=preview]'); await t.getByText('Simulation als').waitFor();
  await t.locator('.card:has-text("G C Wechsel E2E") [data-act=practice]').first().click();
  assert.equal(await t.locator('#beats').count(), 1, 'Metronom bei Gitarren Übung');
  { const v = await t.getAttribute('[data-act=gtTempo] >> nth=-1', 'data-v'); await t.click('[data-act=gtTempo] >> nth=-1'); assert.equal(await t.textContent('#bpmVal'), v); }
  await t.click('[data-act=chgStart]'); for (let i = 0; i < 3; i++) await t.click('[data-act=chgTap]');
  await t.evaluate(() => { S.chg.end = Date.now(); }); await t.getByText('3 Wechsel in einer Minute').first().waitFor();
  assert.match(await t.textContent('#chgBox'), /Bestwert 3/);
  await t.evaluate(() => { clearInterval(tickTimer); store.del('run'); endPreviewState(); S.previewFrom = null; closeOverlay(); });
  // Oti: Gitarre zum Song
  await t.evaluate(async () => { const sg = S.songs.songs[0]; S.song = await api('/api/song', { id: sg.id }); openOverlay(songView); });
  await t.click('[data-act=songGtEdit][data-v="1"]'); await t.fill('#sgt_key', 'A'); await t.fill('#sgt_sheet', 'Vers: G D Em C');
  await t.click('#sg [data-gt-act=addChord]'); await t.click('#songGtForm button[type=submit]'); await t.getByText('Gitarre gespeichert').first().waitFor();
  assert.match(await t.textContent('body'), /Tonart A/); assert.match(await t.textContent('body'), /Vers: G D Em C/);
  await t.click('[data-act=songInstr][data-v=guitar]'); await t.fill('#lk_lines', 'Original | https://youtu.be/dQw4w9WgXcQ'); await t.click('#linksForm button[type=submit]'); await t.waitForFunction(() => S.song.links.some((l) => l.instrument === 'guitar'));
  await t.locator('.sheet img[src*=dQw4w9WgXcQ]').first().waitFor(); assert.equal(await t.locator('.sheet img[src*=dQw4w9WgXcQ]').count(), 1, 'Gitarren Video bei Gitarre');
  await t.click('[data-act=songInstr][data-v=drums]'); assert.equal(await t.locator('.sheet img[src*=dQw4w9WgXcQ]').count(), 0, 'Schlagzeug zeigt keine Gitarren Videos');
  await t.click('[data-act=songRename][data-v="1"]'); await t.fill('#sr_title', 'E2E Umbenannt'); await t.click('#songRenameForm button[type=submit]');
  await t.locator('.sheet h1', { hasText: 'E2E Umbenannt' }).waitFor();
  await t.evaluate(async () => { const r = await api('/api/t/song/create', { title: 'E2E Wegwerf Song' }); await openSong(r.id); });
  await t.click('[data-act=songDelete]'); await t.click('[data-act=songDelete]'); await t.getByText('Song gelöscht').first().waitFor();
  assert.ok(await t.evaluate(() => !S.songs.songs.some((x) => x.title === 'E2E Wegwerf Song')));
  await t.evaluate(async () => { const sg = S.songs.songs.find((x) => x.title === 'E2E Umbenannt'); await openSong(sg.id); });
  await t.evaluate(() => closeOverlay());
  await t.evaluate(async () => { const f = S.file.student; await api('/api/t/exercise/save', { title: 'Gitarre E2E Akkorde', category: 'Gitarre', source_type: 'noten', notation: { kind: 'guitar', v: 1, bpm: 60, chords: ['G', 'C'] } });
    S.exercises = (await api('/api/t/exercises')).exercises; await api('/api/t/student/save', { ...f, id: f.id, instrument: 'Schlagzeug' }); S.lesson = null; closeOverlay(); await openLesson(f.id); });
  assert.equal(await t.locator('#a_ex option', { hasText: 'Gitarre E2E Akkorde' }).count(), 0, 'Schlagzeugschüler ohne Gitarren Übungen');
  await t.evaluate(() => { S.lesson = null; closeOverlay(); });
  ok('Gitarrenschüler: keine Beats, Gitarren Übung aufgeben, Akkordwechsel Trainer, Gitarre zum Song');

  // Roadmap (23.11.2026): iReal Import im Song, Player mit Schlagzeug, Gitarre, Capo, Nashville, Abspielen, Loop; Playlist Import
  await t.evaluate(async () => { closeOverlay(); const r = await api('/api/t/song/create', { title: 'Blues - Simple' }); S.songs = await api('/api/songs'); await openSong(r.id); });
  await t.locator('#rm_link').fill('irealb://Blues%20-%20Simple%3DExercise%3D%3DShuffle%3DA%3D4%3D1r34LbKcu7X7EZL7XyQKyX7AZL%20lcKQyX7ZDL%20x%20ZL%20x%20ZL%20lcQKcl%20A44T%5ByQ%7CD7XyQ%7CA7XyQKcl%20%20Z%20%3D%3D90%3D6===');
  await t.click('#rmImportForm button[type=submit]'); await t.getByText('Roadmap übernommen').first().waitFor();
  assert.match(await t.textContent('.rm-cheat'), /Blues/);
  await t.click('[data-act=rmOpen]'); await t.locator('.rm-bar').first().waitFor();
  assert.equal(await t.locator('.rm-bar').count(), 12, '12 Takte Blues');
  await t.click('[data-act=rmView][data-v=guitar]'); assert.match(await t.textContent('.rm-grid'), /A7/);
  await t.click('#rmOpts summary');
  await t.click('[data-act=rmSemi][data-v="-1"]'); await t.click('[data-act=rmSemi][data-v="-1"]'); assert.match(await t.textContent('.rm-grid'), /G7/, 'zwei Halbtöne tiefer');
  await t.click('[data-act=rmSemi][data-v="0"]');
  const capoBtn = t.locator('[data-act=rmCapo]').nth(1); await capoBtn.click(); assert.ok(await t.locator('.gt-chord').count() > 0 || await t.locator('.rm-shapes svg').count() > 0, 'Griffbilder');
  await t.click('[data-act=rmView][data-v=nash]'); assert.match(await t.textContent('.rm-grid'), /17/, 'Nashville 1 7');
  await t.click('[data-act=rmView][data-v=drums]');
  await t.click('[data-act=rmBpm][data-v="5"]'); assert.equal(await t.textContent('#rmBpm'), '95');
  await t.click('[data-act=rmCountIn][data-v="0"]');
  await t.click('[data-act=rmPlay]'); await t.locator('.rm-bar.on').first().waitFor({ timeout: 4000 });
  await t.click('[data-act=rmPlay]'); assert.equal(await t.locator('.rm-bar.on').count(), 0, 'Stopp setzt Cursor zurück');
  await t.click('[data-act=rmLoop][data-v="0"]'); assert.equal(await t.locator('.rm-sec.loop').count(), 1);
  await t.click('[data-act=rmTrainer]'); assert.equal(await t.getAttribute('[data-act=rmTrainer]', 'aria-pressed'), 'true');
  await t.click('[data-act=rmClose]'); await t.locator('[data-act=rmOpen]').waitFor();
  await t.evaluate(() => closeOverlay()); await t.click('[data-tab=songs]'); await t.click('[data-act=songLang][data-v=unterricht]');
  await t.locator('#rmPlBox summary').click(); await t.locator('#rmpl_link').fill('irealb://Blues%20-%20Simple%3DExercise%3D%3DShuffle%3DA%3D4%3D1r34LbKcu7X7EZL7XyQKyX7AZL%20lcKQyX7ZDL%20x%20ZL%20x%20ZL%20lcQKcl%20A44T%5ByQ%7CD7XyQ%7CA7XyQKcl%20%20Z%20%3D%3D90%3D6==='); await t.selectOption('#rmpl_kind', 'jazz');
  await t.click('#rmPlForm button[type=submit]'); await t.getByText(/1 von 1 Songs übernommen/).first().waitFor();
  assert.ok(await t.evaluate(() => S.songs.songs.some((x) => x.title === 'Blues - Simple' && x.kind === 'jazz' && x.rm)), 'Kategorie Jazz und Roadmap');
  await t.click('[data-act=songKind][data-v=jazz]'); assert.match(await t.textContent('#songList'), /Blues - Simple/);
  ok('Roadmap: iReal Import, Player (Schlagzeug, Gitarre, Capo, Nashville, Abspielen, Loop), Playlist als Jazz Einstieg');

  // Kurs: Lektion hinzufügen und bearbeiten, Level anlegen
  await t.evaluate(() => closeOverlay()); await t.click('[data-tab=bibliothek]'); await t.click('[data-act=course][data-course=drums]');
  if (await t.locator('[data-act=clAdd]').count() === 0) { await t.fill('#lv_name', 'E2E Level'); await t.click('#levelAddForm button[type=submit]'); await t.getByText('Level angelegt').first().waitFor(); }
  await t.locator('[data-act=clAdd]').first().click(); await t.fill('#cl_title', 'E2E Lektion Neu'); await t.fill('#cl_body', 'Ziel: Testen');
  await t.click('#clForm button[type=submit]'); await t.getByText('Lektion gespeichert').first().waitFor(); assert.match(await t.textContent('.sheet h1'), /E2E Lektion Neu/);
  await t.click('[data-act=clEdit]'); await t.fill('#cl_title', 'E2E Lektion Geändert'); await t.click('#clForm button[type=submit]');
  await t.locator('.sheet h1', { hasText: 'E2E Lektion Geändert' }).waitFor();
  assert.ok(await t.evaluate(() => { const ls = courseOf().lessons; return ls.map((l) => l.num).every((n, i) => n === i + 1); }), 'Nummern lückenlos');
  await t.evaluate(() => closeOverlay()); ok('Kurs: Lektion hinzufügen, bearbeiten, Nummern lückenlos');

  assert.deepEqual(errors, []); ok('Keine JavaScript Fehler');
  await b.close();
  console.log('ALLE ' + n + ' E2E SCHRITTE GRÜN');
})().catch((e) => { console.error('FEHLER', e); process.exit(1); });
