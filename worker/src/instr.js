// Zwei Instrumente (07.12.2026, Otis Wunsch für Andrei): Schüler mit Schlagzeug und Gitarre schalten oben zwischen Drums und Gitarre um.
// Jede Hausaufgabe gehört zu genau einem Instrument. Neue Hausaufgaben bekommen das Instrument, das Oti in der Stunde gewählt hat;
// alte werden abgeleitet (Mission, Gitarrennoten, Baustein, Videos des Songs), Oti kann sie in der Hausaufgabe umstellen.
export const INSTR_SCHEMA = `
CREATE TABLE IF NOT EXISTS assignment_instr (
  assignment_id TEXT PRIMARY KEY,
  instrument TEXT NOT NULL
);
`;

export const isDualInstr = (ins) => /Schlagzeug/.test(String(ins || '')) && /Gitarre/.test(String(ins || ''));
export const normMode = (m) => (m === 'guitar' || m === 'drums' ? m : null);
const GUITAR_COURSES = ['guitar', 'indie', 'funk', 'brewster', 'worship'];
export const courseInstr = (c) => (GUITAR_COURSES.includes(c) ? 'guitar' : 'drums');

function guitarNotation(n) {
  if (!n) return false;
  try { const o = typeof n === 'string' ? JSON.parse(n) : n; return !!o && o.kind === 'guitar'; } catch (e) { return false; }
}

// Leitet das Instrument jeder Hausaufgabe ab und schreibt es als a.instr dazu
export async function tagAssignments(s, studentId, list) {
  if (!list || !list.length) return list;
  const [tags, ms, links] = await Promise.all([
    s.all('SELECT ai.assignment_id, ai.instrument FROM assignment_instr ai JOIN assignments a ON a.id = ai.assignment_id WHERE a.student_id = ?', studentId),
    s.all('SELECT sms.assignment_id, m.instrument FROM student_mission_steps sms JOIN student_missions sm ON sm.id = sms.student_mission_id JOIN missions m ON m.id = sm.mission_id WHERE sm.student_id = ? AND sms.assignment_id IS NOT NULL', studentId),
    s.all(`SELECT l.song_id, l.version, COALESCE(i.instrument, 'drums') AS instr FROM song_links l LEFT JOIN song_link_instr i ON i.link_id = l.id
           WHERE l.song_id IN (SELECT x.song_id FROM assignment_songs x JOIN assignments a ON a.id = x.assignment_id WHERE a.student_id = ?)`, studentId),
  ]);
  const tag = new Map(tags.map((r) => [r.assignment_id, r.instrument]));
  const mis = new Map(ms.map((r) => [r.assignment_id, r.instrument]));
  const low = (v) => String(v || '').trim().toLowerCase();
  for (const a of list) a.instr = deriveInstr(a, tag, mis, links, low);
  return list;
}

function deriveInstr(a, tag, mis, links, low) {
  if (tag.has(a.id)) return tag.get(a.id) === 'guitar' ? 'guitar' : 'drums';
  if (mis.has(a.id)) return mis.get(a.id) === 'guitar' ? 'guitar' : 'drums';
  if (a.category === 'Gitarre' || guitarNotation(a.notation)) return 'guitar';
  if (a.part_id) return 'drums';
  if (a.song_id) {
    const v = low(a.song_version !== undefined ? a.song_version : a.version);
    const fit = links.filter((l) => l.song_id === a.song_id && (!v || low(l.version) === v));
    if (fit.length && fit.every((l) => l.instr === 'guitar')) return 'guitar';
  }
  return 'drums';
}

// Ansicht auf ein Instrument zuschneiden. Ohne gültigen Modus oder bei nur einem Instrument bleibt alles, wie es ist.
export function applyMode(data, mode) {
  const st = data && data.student;
  if (!st || !isDualInstr(st.instrument)) return data;
  st.dual = true; st.instrument_real = st.instrument;
  const m = normMode(mode);
  if (!m) return data;
  st.mode = m; st.instrument = m === 'guitar' ? 'Gitarre' : 'Schlagzeug';
  const other = new Set((data.assignments || []).filter((a) => a.instr && a.instr !== m).map((a) => a.id));
  if (data.assignments) data.assignments = data.assignments.filter((a) => !other.has(a.id));
  if (data.sessions) data.sessions = data.sessions.filter((x) => !x.assignment_id || !other.has(x.assignment_id));
  if (data.missions) data.missions = data.missions.filter((x) => (x.instrument === 'guitar' ? 'guitar' : 'drums') === m);
  if (data.open_lessons) data.open_lessons = data.open_lessons.filter((l) => courseInstr(l.course) === m);
  if (m === 'guitar') { if (data.my_beats) data.my_beats = []; if (data.beats) data.beats = []; }
  return data;
}
