// E2E ph-v155: Leadsheet bleibt zu bis zum Antippen, lange Bausteine scrollen am iPhone beim Abspielen und Üben mit
const { chromium } = require('playwright');
const APP = 'http://localhost:8080/', shots = process.argv[2]; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
(async () => {
  const api = async (tok, p, b) => { const r = await fetch(APP.replace(/\/$/, '') + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP.replace(/\/$/, ''), ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); return { status: r.status, data: await r.json() }; };
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).data.token;
  await api(t, '/api/t/songs/sync');
  const song = (await api(t, '/api/songs')).data.songs.find((x) => /^Der Sieg geh/.test(x.title));
  ok(!!song, 'Song mit Leadsheets da');
  await api(t, '/api/t/song/links/add', { song_id: song.id, version: 'Original', instrument: 'drums', lines: 'Original | https://youtu.be/AAAAAAAAAAA' });
  // Langer Baustein wie bei Antiteza: 10 Takte, am Handy 1 Takt pro Zeile
  const bars = 10, tracks = { hh: [], sn: [], bd: [] };
  for (let b = 0; b < bars; b++) { for (let k = 0; k < 16; k += 2) tracks.hh.push(b * 16 + k); tracks.sn.push(b * 16 + 4, b * 16 + 12); tracks.bd.push(b * 16, b * 16 + 8); }
  const pr = await api(t, '/api/t/song/part/save', { song_id: song.id, title: 'Langer Block', notation: { sig: '4/4', bars, bpm: 240, tracks } });
  ok(pr.status === 200, 'Langer Baustein angelegt');
  await api(t, '/api/t/song/bpm', { song_id: song.id, bpm: 240 });
  const sid = (await api(t, '/api/t/student/save', { first_name: 'Lang', instrument: 'Schlagzeug', birth_year: 2000 })).data.id;
  await api(t, '/api/t/assignments/new', { student_id: sid, items: [{ song_id: song.id, version: 'Original' }] });
  const code = (await api(t, '/api/t/access/create', { student_id: sid, role: 'student' })).data.code;
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined }); const errs = [];
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(APP + '#c=' + code); await p.getByRole('heading', { name: 'Heute üben' }).waitFor();
  await p.locator('[data-act=practice]').first().click(); await p.waitForSelector('section[aria-label=Leadsheet]');

  // 1. Leadsheet zu
  ok(await p.locator('section[aria-label=Leadsheet] iframe').count() === 0, 'Leadsheet ist zu, kein PDF geladen');
  const tg = p.locator('[data-act=lsToggle]');
  ok(await tg.getAttribute('aria-expanded') === 'false' && /Leadsheet anzeigen/.test(await tg.textContent()), 'Knopf "Leadsheet anzeigen" da');
  await tg.click();
  ok(await p.locator('section[aria-label=Leadsheet] iframe[src*="drive.google.com"]').count() === 1, 'Nach Antippen: PDF da');
  ok(await p.locator('[data-act=lsToggle]').getAttribute('aria-expanded') === 'true' && await p.locator('[data-act=lsKey]').count() === 2, 'Offen mit Tonarten');
  if (shots) { await p.locator('section[aria-label=Leadsheet]').scrollIntoViewIfNeeded(); await p.screenshot({ path: shots + '/v155-leadsheet-offen-390.png' }); }
  await p.locator('[data-act=lsKey]').filter({ hasText: 'G' }).click();
  ok(await p.locator('section[aria-label=Leadsheet] iframe').count() === 1, 'Tonart wechseln lässt es offen');
  await p.locator('[data-act=lsToggle]').click();
  ok(await p.locator('section[aria-label=Leadsheet] iframe').count() === 0, 'Wieder zu');
  if (shots) { await p.locator('section[aria-label=Leadsheet]').scrollIntoViewIfNeeded(); await p.screenshot({ path: shots + '/v155-leadsheet-zu-390.png' }); }
  await p.click('[data-act=minimize]'); await p.locator('[data-act=practice]').first().click(); await p.waitForSelector('section[aria-label=Leadsheet]');
  ok(await p.locator('section[aria-label=Leadsheet] iframe').count() === 0, 'Beim nächsten Öffnen wieder zu');

  // 2. Mitscrollen beim Abspielen im Song
  const lines = await p.evaluate(() => [...document.querySelectorAll('.nt-narrow .nt-lines svg.nt-svg')].filter((s) => s.getClientRects().length).length);
  ok(lines >= 10, 'Langer Baustein am iPhone ' + lines + ' Zeilen');
  const play = p.locator('[data-act=partPlay]').first();
  await play.scrollIntoViewIfNeeded(); await p.evaluate(() => { const s = document.querySelector('.nt-narrow .nt-lines'); s.scrollIntoView({ block: 'start' }); });
  const box = async () => p.evaluate(() => {
    const vis = [...document.querySelectorAll('.nt-narrow svg.nt-svg')].filter((s) => s.getClientRects().length);
    const cur = vis.find((s) => Number(s.querySelector('.nt-cursor').getAttribute('opacity')) > 0);
    if (!cur) return null; const r = cur.getBoundingClientRect(), nav = document.querySelector('.nav'), bottom = nav && nav.getClientRects().length ? nav.getBoundingClientRect().top : innerHeight;
    return { idx: vis.indexOf(cur), top: r.top, bottom: r.bottom, limit: bottom, y: scrollY };
  });
  const y0 = await p.evaluate(() => scrollY);
  await play.evaluate((el) => el.click());
  let seenLate = null, allVisible = true;
  for (let k = 0; k < 120; k++) { await p.waitForTimeout(250); const s = await box(); if (!s) continue; if (s.idx >= 7) seenLate = s; if (s.idx > 0 && (s.top < -2 || s.bottom > s.limit + 2)) { allVisible = false; console.log('nicht sichtbar', s); } if (s.idx >= 9) break; }
  ok(seenLate && seenLate.bottom <= seenLate.limit && seenLate.top >= 0, 'Seite scrollt mit: Zeile ' + (seenLate && seenLate.idx + 1) + ' sichtbar ' + JSON.stringify(seenLate));
  ok(allVisible, 'Aktuelle Zeile immer im sichtbaren Bereich');
  if (shots) await p.screenshot({ path: shots + '/v155-mitscrollen-390.png' });
  await p.evaluate(() => DrumNotation.stop());

  // 3. Mitscrollen in der Übung (Üben)
  await p.locator('[data-act=partPractice]').first().evaluate((el) => el.click());
  await p.waitForSelector('#practiceStaff .nt-narrow svg.nt-svg');
  await p.evaluate(() => { const top = document.scrollingElement; top.scrollTo(0, 0); document.querySelectorAll('.sheet').forEach((s) => { s.scrollTop = 0; }); });
  const st = await p.evaluate(() => { const vis = [...document.querySelectorAll('#practiceStaff svg.nt-svg')].filter((s) => s.getClientRects().length); const last = vis[vis.length - 1].getBoundingClientRect(); return { n: vis.length, lastBottom: last.bottom, h: innerHeight }; });
  ok(st.lastBottom > st.h, 'Übung: Noten länger als der Bildschirm (' + st.n + ' Zeilen)');
  await p.evaluate(() => document.querySelector('button[data-act=beatPlay]').click());
  let late = null, vis2 = true;
  for (let k = 0; k < 120; k++) { await p.waitForTimeout(250); const s = await p.evaluate(() => { const vis = [...document.querySelectorAll('#practiceStaff svg.nt-svg')].filter((x) => x.getClientRects().length); const cur = vis.find((x) => Number(x.querySelector('.nt-cursor').getAttribute('opacity')) > 0); if (!cur) return null; const r = cur.getBoundingClientRect(); return { idx: vis.indexOf(cur), top: r.top, bottom: r.bottom, h: innerHeight }; }); if (!s) continue; if (s.idx >= 7) late = s; if (s.idx > 0 && (s.top < -2 || s.bottom > s.h + 2)) { vis2 = false; console.log('nicht sichtbar', s); } if (s.idx >= 9) break; }
  ok(late && late.bottom <= late.h, 'Übung: späte Zeile ' + (late && late.idx + 1) + ' sichtbar');
  ok(vis2, 'Übung: aktuelle Zeile immer sichtbar');
  if (shots) await p.screenshot({ path: shots + '/v155-uebung-mitscrollen-390.png' });
  await p.evaluate(() => DrumNotation.stop());
  ok(!errs.length, 'Keine Seitenfehler ' + errs.join(' | '));
  await b.close(); console.log('ALLE ' + n + ' SCHRITTE GRÜN');
})().catch((e) => { console.error(e); process.exit(1); });
