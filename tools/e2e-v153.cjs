// E2E ph-v153 Leadsheet beim Üben: Song Hausaufgabe zeigt das Leadsheet direkt unter dem Video, Tonart wählbar und gemerkt (Schlagzeug und Gitarre)
const { chromium } = require('playwright');
const APP = 'http://localhost:8080/', shots = process.argv[2]; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
(async () => {
  const api = async (tok, p, b) => { const r = await fetch(APP.replace(/\/$/, '') + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP.replace(/\/$/, ''), ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); return { status: r.status, data: await r.json() }; };
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).data.token;
  await api(t, '/api/t/songs/sync');
  const song = (await api(t, '/api/songs')).data.songs.find((x) => /^Der Sieg geh/.test(x.title));
  ok(!!song, 'Song mit zwei Leadsheets (A und G) da');
  await api(t, '/api/t/song/links/add', { song_id: song.id, version: 'Original', instrument: 'drums', lines: 'Original | https://youtu.be/AAAAAAAAAAA' });
  await api(t, '/api/t/song/links/add', { song_id: song.id, version: 'Playthrough', instrument: 'guitar', lines: 'Playthrough | https://youtu.be/BBBBBBBBBBB' });
  const mk = async (name, instrument, version) => { const id = (await api(t, '/api/t/student/save', { first_name: name, instrument, birth_year: 2000 })).data.id; const r = await api(t, '/api/t/assignments/new', { student_id: id, items: [{ song_id: song.id, version }] }); if (!r.data.ids || !r.data.ids.length) throw new Error('Aufgeben: ' + JSON.stringify(r.data)); return (await api(t, '/api/t/access/create', { student_id: id, role: 'student' })).data.code; };
  const cd = await mk('Drumi', 'Schlagzeug', 'Original'), cg = await mk('Gitti', 'Gitarre', 'Playthrough');
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined }); const errs = [];
  for (const [code, who] of [[cd, 'Schlagzeug'], [cg, 'Gitarre']]) {
    const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(APP + '#c=' + code); await p.getByRole('heading', { name: 'Heute üben' }).waitFor();
    await p.locator('[data-act=practice]').first().click(); await p.waitForSelector('section[aria-label=Leadsheet]');
    const order = await p.evaluate(() => { const yt = document.querySelector('.yt'), ls = document.querySelector('section[aria-label=Leadsheet]'); return !!(yt && ls && (yt.compareDocumentPosition(ls) & Node.DOCUMENT_POSITION_FOLLOWING)); });
    ok(order, who + ': Leadsheet direkt unter dem Video');
    await p.click('[data-act=lsToggle]'); // ab ph-v155 zu bis zum Antippen
    ok(await p.locator('section[aria-label=Leadsheet] iframe[src*="drive.google.com/file/d/"][src$="/preview"]').count() === 1, who + ': PDF eingebettet');
    ok(await p.locator('[data-act=lsKey]').count() === 2, who + ': zwei Tonarten wählbar');
    const yt0 = await p.evaluate(() => { window.__yt = document.querySelector('.yt iframe'); return true; });
    const g = p.locator('[data-act=lsKey]').filter({ hasText: 'G' });
    await g.click();
    ok(await g.getAttribute('aria-pressed') === 'true' && /· G/.test(await p.textContent('[data-act=lsToggle]')), who + ': auf G umgeschaltet');
    ok(await p.evaluate(() => document.querySelector('.yt iframe') === window.__yt), who + ': Video läuft weiter (nicht neu geladen)');
    if (shots) { await p.locator('section[aria-label=Leadsheet]').scrollIntoViewIfNeeded(); await p.screenshot({ path: shots + '/v153-' + who + '-390.png' }); }
    await p.click('[data-act=minimize]'); await p.locator('[data-act=practice]').first().click(); await p.waitForSelector('section[aria-label=Leadsheet]');
    ok(/Leadsheet[^·]*· G/.test(await p.textContent('[data-act=lsToggle]')), who + ': G bleibt gemerkt');
    await p.close();
  }
  ok(!errs.length, 'Keine Seitenfehler ' + errs.join(' | '));
  await b.close(); console.log('ALLE ' + n + ' SCHRITTE GRÜN');
})().catch((e) => { console.error(e); process.exit(1); });
