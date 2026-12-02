// E2E ph-v147 Gitarre: Barré Griffe F#m (Fism), C#m (Cism), B (H) mit Griffbild, deutschem Namen und Klang
const { chromium } = require('playwright');
const APP = 'http://localhost:8080', shots = process.argv[2]; let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FEHLER Schritt ' + n + ': ' + m); process.exit(1); } console.log('ok ' + n + ' ' + m); };
(async () => {
  const b = await chromium.launch(); const errs = [];
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(APP); await p.waitForFunction(() => window.Guitar && window.Guitar.CHORDS);
  for (const [c, de, dots, base] of [['F#m', 'Fism', 2, '1'], ['C#m', 'Cism', 3, '4'], ['B', 'H', 3, '1']]) {
    const r = await p.evaluate(([c]) => { const svg = Guitar.chordSVG(c); return { known: !!Guitar.CHORDS[c], eigener: svg.includes('eigener Akkord'), label: Guitar.label(c), rect: (svg.match(/<rect /g) || []).length, dots: (svg.match(/<circle [^>]*fill="currentColor"/g) || []).length, base: (svg.match(/<text [^>]*>(\d+)<\/text>/) || [])[1] || '1' }; }, [c]);
    ok(r.known && !r.eigener, c + ': Griffbild vorhanden');
    ok(r.label === c + ' (' + de + ')', c + ': Name ' + r.label);
    ok(r.rect === 1 && r.dots === dots, c + ': ein Barré Balken und ' + dots + ' Finger (' + r.rect + ', ' + r.dots + ')');
    ok(r.base === base, c + ': Lage ' + r.base);
  }
  // Klang: Griff klingt mit den richtigen Tönen (Grundton plus Terz und Quinte), nicht mit dem G Ersatz
  const tones = await p.evaluate(() => { const OPEN = [40, 45, 50, 55, 59, 64]; const pc = (c) => [...new Set(Guitar.CHORDS[c].map((f, s) => (f < 0 ? null : (OPEN[s] + f) % 12)).filter((x) => x !== null))].sort((a, b) => a - b).join(','); return { fism: pc('F#m'), cism: pc('C#m'), h: pc('B') }; });
  ok(tones.fism === '1,6,9', 'F#m Töne Fis A Cis (' + tones.fism + ')');
  ok(tones.cism === '1,4,8', 'C#m Töne Cis E Gis (' + tones.cism + ')');
  ok(tones.h === '3,6,11', 'B (H) Töne H Dis Fis (' + tones.h + ')');
  await p.evaluate(() => Guitar.strum('C#m', 'D'));
  if (shots) { await p.setViewportSize({ width: 760, height: 260 }); await p.setContent('<body style="background:#fff;color:#222;font-family:sans-serif;display:flex;gap:12px;padding:20px">' + await p.evaluate(() => ['F#m', 'C#m', 'B', 'Bm'].map((c) => Guitar.chordSVG(c, 1.4)).join('')) + '</body>'); await p.screenshot({ path: shots + '/v147-griffe.png' }); }
  ok(!errs.length, 'keine Seitenfehler ' + errs.join(' | '));
  console.log('ALLE ' + n + ' SCHRITTE GRÜN'); await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
