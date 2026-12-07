// E2E ph-v152 Metronom: großer Startknopf ganz oben im Metronom (Gitarrenübung), lauter Klick nur für Oti bis zum iPhone Test
const { chromium } = require('playwright');
const APP = 'http://localhost:8080/', shots = process.argv[2]; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
(async () => {
  const api = async (tok, p, b) => { const r = await fetch(APP.replace(/\/$/, '') + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP.replace(/\/$/, ''), ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b || {}) }); return { status: r.status, data: await r.json() }; };
  const t = (await api(null, '/api/login', { code: 'LEHRER2345XY' })).data.token;
  const sid = (await api(t, '/api/t/student/save', { first_name: 'Gita', instrument: 'Gitarre', birth_year: 2000 })).data.id;
  const code = (await api(t, '/api/t/access/create', { student_id: sid, role: 'student' })).data.code;
  const notes = []; for (let i = 0; i < 32; i++) notes.push({ s: i % 6, f: (i * 3) % 12, p: i });
  const ex = (await api(t, '/api/t/exercise/save', { title: 'Lange Tab Übung', category: 'Gitarre', source_type: 'noten', target_bpm: 90, notation: JSON.stringify({ kind: 'guitar', bpm: 80, chords: ['G', 'C', 'D', 'Em'], tab: { bars: 8, notes } }) })).data.id;
  await api(t, '/api/t/assignments/new', { student_id: sid, items: [{ exercise_id: ex, target_bpm: 90, start_bpm: 60, minutes_per_day: 10 }] });
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined }); const errs = [];
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(APP + '#c=' + code); await p.getByRole('heading', { name: 'Heute üben' }).waitFor();
  await p.locator('[data-act=practice]').first().click(); await p.waitForSelector('section[aria-label=Metronom]');
  const first = await p.evaluate(() => document.querySelector('section[aria-label=Metronom]').firstElementChild.dataset.act);
  ok(first === 'metronome', 'Startknopf ist das erste Element im Metronom');
  ok(await p.locator('section[aria-label=Metronom] [data-act=metronome]').count() === 1, 'Nur ein Startknopf');
  const bx = await p.locator('.met-start').boundingBox(); ok(bx.width > 300 && bx.height >= 56, 'Startknopf groß: ' + Math.round(bx.width) + 'x' + Math.round(bx.height));
  await p.click('.met-start'); await p.waitForTimeout(500);
  ok(await p.locator('.met-start').getAttribute('aria-pressed') === 'true' && /stoppen/.test(await p.textContent('.met-start')), 'Läuft, Knopf zeigt Stoppen');
  if (shots) { await p.locator('section[aria-label=Metronom]').scrollIntoViewIfNeeded(); await p.screenshot({ path: shots + '/v152-1-metronom-gitarre-390.png' }); }
  // Schüler: Klick ohne Verstärker (bis Oti am iPhone bestätigt)
  ok(await p.evaluate(() => DrumNotation.clickDest() === window.__phAudio.destination), 'Schüler: Klick noch normal laut');
  await p.click('.met-start'); await p.waitForTimeout(300);
  ok(await p.locator('.met-start').getAttribute('aria-pressed') === 'false' && /starten/.test(await p.textContent('.met-start')), 'Gestoppt');
  // Oti: lauter Klick
  const tp = await b.newPage({ viewport: { width: 1440, height: 900 } }); tp.on('pageerror', (e) => errs.push(e.message));
  await tp.goto(APP); await tp.fill('#code', 'LEHRER2345XY'); await tp.press('#code', 'Enter'); await tp.getByRole('heading', { name: 'Heute', exact: true }).waitFor();
  ok(await tp.evaluate(() => { DrumNotation.audio(); return DrumNotation.clickDest() !== window.__phAudio.destination; }), 'Oti: Klick läuft über den Verstärker');
  // Lautheit messen (offline): Verstärker etwa 7 dB lauter, Spitze höchstens 1
  const m = await tp.evaluate(async () => {
    async function run(boost) {
      const c = new OfflineAudioContext(1, 48000, 48000); let dest = c.destination;
      if (boost) { DrumNotation.setBoost(true); dest = DrumNotation.clickDest(c); }
      for (const tt of [0.1, 0.6]) { const o = c.createOscillator(), g = c.createGain(); o.frequency.value = 1600; g.gain.setValueAtTime(0.0001, tt); g.gain.exponentialRampToValueAtTime(0.6, tt + 0.003); g.gain.exponentialRampToValueAtTime(0.0001, tt + 0.05); o.connect(g).connect(dest); o.start(tt); o.stop(tt + 0.07); }
      const d = (await c.startRendering()).getChannelData(0); let pk = 0, e = 0; for (const x of d) { pk = Math.max(pk, Math.abs(x)); e += x * x; } return { pk, db: 10 * Math.log10(e) };
    }
    const a = await run(false), z = await run(true); return { gain: z.db - a.db, peak: z.pk };
  });
  ok(m.gain > 6 && m.peak <= 1.0001, 'Lauter Klick: +' + m.gain.toFixed(1) + ' dB, Spitze ' + m.peak.toFixed(3));
  ok(!errs.length, 'Keine Seitenfehler ' + errs.join(' | '));
  await b.close(); console.log('ALLE ' + n + ' SCHRITTE GRÜN');
})().catch((e) => { console.error(e); process.exit(1); });
