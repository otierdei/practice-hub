// E2E ph-v156: Bausteinzeile am iPhone, Knöpfe Bearbeiten/Entfernen in eigener Zeile, kein Überlappen mit langem Titel
const { chromium } = require('playwright');
const APP = 'http://localhost:8080/', shots = process.argv[2]; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
(async () => {
  const api = async (tok, p, b) => { const r = await fetch(APP.replace(/\/$/, '') + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP.replace(/\/$/, ''), ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); return { status: r.status, data: await r.json() }; };
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).data.token;
  await api(t, '/api/t/songs/sync');
  const song = (await api(t, '/api/songs')).data.songs[0];
  ok(!!song, 'Song da');
  for (const title of ['Intro', 'Post Chorus Beat', 'Bridge Aufbau mit Toms und Crash']) {
    const r = await api(t, '/api/t/song/part/save', { song_id: song.id, title, notation: { sig: '4/4', bars: 1, bpm: 80, tracks: { hh: [0, 2, 4, 6, 8, 10, 12, 14], sn: [4, 12], bd: [0, 8] } } });
    ok(r.status === 200, 'Baustein ' + title);
  }
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined }); const errs = [];
  const check = async (w) => {
    const p = await b.newPage({ viewport: { width: w, height: 900 }, deviceScaleFactor: 2 }); p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(APP); await p.fill('#code', 'LEHRER2345XY'); await p.press('#code', 'Enter');
    await p.waitForFunction(() => typeof S !== 'undefined' && S.role === 'teacher' && S.data);
    await p.evaluate((id) => openSong(id), song.id); await p.waitForSelector('[data-sort-kind=parts] .task-row');
    const rows = await p.evaluate(() => [...document.querySelectorAll('[data-sort-kind=parts] .card.task')].map((c) => {
      const tt = c.querySelector('.task-title').getBoundingClientRect(), acts = c.querySelector('.task-acts'), a = acts.getBoundingClientRect(), card = c.getBoundingClientRect();
      const btns = [...acts.querySelectorAll('.btn')].map((x) => ({ fits: x.scrollWidth <= x.clientWidth + 1, r: x.getBoundingClientRect() }));
      const overlap = !(tt.right <= a.left || a.right <= tt.left || tt.bottom <= a.top || a.bottom <= tt.top);
      return { title: c.querySelector('.task-title').textContent, overlap, below: a.top >= tt.bottom - 1, btnsFit: btns.every((x) => x.fits), inCard: btns.every((x) => x.r.right <= card.right + 1), titleW: tt.width };
    }));
    for (const r of rows) {
      ok(!r.overlap, w + 'px ' + r.title + ': Titel überlappt Knöpfe nicht');
      ok(r.btnsFit && r.inCard, w + 'px ' + r.title + ': Knopftext passt, Knöpfe in der Karte');
      if (w <= 600) ok(r.below && r.titleW > 90, w + 'px ' + r.title + ': Knöpfe unter dem Titel, Titel ' + Math.round(r.titleW) + 'px breit');
      else ok(!r.below, w + 'px ' + r.title + ': Knöpfe in derselben Zeile');
    }
    if (shots) { await p.locator('[data-sort-kind=parts]').scrollIntoViewIfNeeded(); await p.screenshot({ path: shots + '/v156-bausteine-' + w + '.png' }); }
    await p.close();
  };
  await check(390); await check(320); await check(1440);
  ok(!errs.length, 'Keine Seitenfehler ' + errs.join(' | '));
  await b.close(); console.log('ALLE ' + n + ' SCHRITTE GRÜN');
})().catch((e) => { console.error(e); process.exit(1); });
