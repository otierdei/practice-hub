// Kurs: Level, Lektionen, Inhalte (Video, Song, Text) und Fortschritt pro Schüler
import { slug } from './songs.js';

export const COURSE_SCHEMA = `
CREATE TABLE IF NOT EXISTS game_progress (
  student_id TEXT NOT NULL,
  game TEXT NOT NULL,          -- 'noten' (Notenspiel) oder 'werte' (Notenwerte Spiel)
  data TEXT NOT NULL,          -- { done: [Stufen], total, cert }
  updated_at TEXT NOT NULL,
  PRIMARY KEY (student_id, game)
);
-- Spielzeit in Lernspielen (25.11.2026): extra Zeitkontingent, zählt nicht als Übezeit
CREATE TABLE IF NOT EXISTS game_time (
  student_id TEXT NOT NULL,
  local_date TEXT NOT NULL,
  game TEXT NOT NULL,
  seconds INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (student_id, local_date, game)
);
CREATE TABLE IF NOT EXISTS lesson_windows (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  until TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lesson_windows_student ON lesson_windows (student_id, until);
CREATE TABLE IF NOT EXISTS course_levels (
  course TEXT NOT NULL,
  level INTEGER NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (course, level)
);
CREATE TABLE IF NOT EXISTS course_lessons (
  id TEXT PRIMARY KEY,
  course TEXT NOT NULL,
  level INTEGER NOT NULL,
  num INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS lesson_items (
  id TEXT PRIMARY KEY,
  lesson_id TEXT NOT NULL,
  kind TEXT NOT NULL,          -- video, song, text, material (nur Lehrer), exercise (url = Übungs ID aus der Bibliothek)
  title TEXT NOT NULL,
  url TEXT,
  song_title TEXT,
  notes TEXT,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS student_lessons (
  student_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  status TEXT NOT NULL,        -- offen, fertig
  assigned_at TEXT NOT NULL,
  done_at TEXT,
  PRIMARY KEY (student_id, lesson_id)
);
CREATE TABLE IF NOT EXISTS student_course_path (
  student_id TEXT PRIMARY KEY, -- Kurs als Weg (ph-v137): nach "Geschafft" wird die nächste Lektion automatisch aufgegeben
  course TEXT NOT NULL,
  set_at TEXT NOT NULL
);
-- Abschlusslieder pro Level (ph-v145, Otis Wunsch 30.11.2026): Level erst geschafft, wenn alle Lektionen und alle Abschlusslieder geschafft sind
CREATE TABLE IF NOT EXISTS course_level_songs (
  course TEXT NOT NULL,
  level INTEGER NOT NULL,
  song_id TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (course, level, song_id)
);
CREATE INDEX IF NOT EXISTS i_course_lessons ON course_lessons(course, num);
CREATE INDEX IF NOT EXISTS i_lesson_items ON lesson_items(lesson_id, sort);
`;

const KINDS = ['video', 'song', 'text', 'material', 'exercise'];
const s200 = (v, max = 200) => (v == null ? null : String(v).trim().slice(0, max) || null);

// Easy zählt in Level 1 bis 3, ab Level 4 nur Original (Otis Entscheidung 30.11.2026). Andere Versionen (Original, Playthrough, Reel) zählen immer.
export const EASY_MAX_LEVEL = 3;
export const versionCounts = (version, level) => String(version || '').trim().toLowerCase() !== 'easy' || level <= EASY_MAX_LEVEL;
// Abschlusslieder eines Kurses, für einen Schüler mit Stand: done (abgeschlossen in passender Version oder bei der Einstufung gekonnt), open (als Hausaufgabe offen)
export async function levelSongs(s, course, studentId) {
  const rows = await s.all('SELECT c.level, c.song_id, c.sort, sg.title FROM course_level_songs c LEFT JOIN songs sg ON sg.id = c.song_id WHERE c.course = ? ORDER BY c.level, c.sort, sg.title', course);
  if (!studentId || !rows.length) return rows.map((r) => ({ level: r.level, song_id: r.song_id, title: r.title || r.song_id }));
  const [asg, known] = await Promise.all([
    s.all(`SELECT x.song_id, x.version, a.status FROM assignments a JOIN assignment_songs x ON x.assignment_id = a.id LEFT JOIN assignment_parts ap ON ap.assignment_id = a.id WHERE a.student_id = ? AND ap.part_id IS NULL`, studentId),
    s.all('SELECT song_id, version FROM student_known_songs WHERE student_id = ?', studentId),
  ]);
  return rows.map((r) => {
    const done = asg.some((a) => a.song_id === r.song_id && a.status === 'erledigt' && versionCounts(a.version, r.level)) || known.some((k) => k.song_id === r.song_id && versionCounts(k.version, r.level));
    const open = !done && asg.some((a) => a.song_id === r.song_id && a.status === 'offen');
    return { level: r.level, song_id: r.song_id, title: r.title || r.song_id, done, open };
  });
}

export async function courseData(s, course, studentId, teacher = false) {
  const [levels, lessons, items, songs, mine, lvSongs] = await Promise.all([
    s.all('SELECT level, name FROM course_levels WHERE course = ? ORDER BY level', course),
    s.all('SELECT id, level, num, title, body FROM course_lessons WHERE course = ? ORDER BY num', course),
    s.all('SELECT i.id, i.lesson_id, i.kind, i.title, i.url, i.song_title, i.notes, i.sort FROM lesson_items i JOIN course_lessons l ON l.id = i.lesson_id WHERE l.course = ? ORDER BY i.sort, i.id', course),
    s.all('SELECT id, title FROM songs'),
    studentId ? s.all('SELECT lesson_id, status, assigned_at, done_at FROM student_lessons WHERE student_id = ?', studentId) : [],
    levelSongs(s, course, studentId),
  ]);
  const bySlug = {}; for (const x of songs) bySlug[slug(x.title)] = bySlug[slug(x.title)] || x.id;
  const exIds = [...new Set(items.filter((i) => i.kind === 'exercise' && i.url).map((i) => i.url))];
  const exById = {};
  for (let k = 0; k < exIds.length; k += 50) {
    const part = exIds.slice(k, k + 50);
    for (const e of await s.all(`SELECT id, title, category, notation, target_bpm, notes, url, source_type FROM exercises WHERE id IN (${part.map(() => '?').join(',')})`, ...part)) exById[e.id] = e;
  }
  const byLesson = {};
  for (const it of items) { if (it.kind === 'material' && !teacher) continue; if (it.kind === 'exercise') { it.exercise = exById[it.url] || null; if (!it.exercise) continue; } if (it.kind === 'song') it.song_id = bySlug[slug(it.song_title || it.title)] || null; (byLesson[it.lesson_id] = byLesson[it.lesson_id] || []).push(it); }
  for (const l of lessons) l.items = byLesson[l.id] || [];
  const progress = {}; for (const m of mine) progress[m.lesson_id] = m;
  for (const lv of levels) lv.songs = lvSongs.filter((x) => x.level === lv.level);
  return { course, levels, lessons, progress, level: studentId ? currentLevel(levels, lessons, progress) : null };
}

// Aktuelles Level: das niedrigste mit einer noch nicht fertigen Lektion oder einem noch nicht geschafften Abschlusslied (lv.songs mit done)
export function currentLevel(levels, lessons, progress) {
  for (const lv of levels) {
    const ls = lessons.filter((l) => l.level === lv.level), sg = lv.songs || [];
    if (!ls.length && !sg.length) continue; // leere Level überspringen
    const done = ls.filter((l) => progress[l.id] && progress[l.id].status === 'fertig').length, sdone = sg.filter((x) => x.done).length;
    if (done < ls.length || sdone < sg.length) return { level: lv.level, name: lv.name, done, total: ls.length, songs_done: sdone, songs_total: sg.length };
  }
  const last = levels[levels.length - 1];
  return last ? { level: last.level, name: last.name, done: 1, total: 1, complete: true } : null;
}

export async function courseImport(s, b, now, uid) {
  const course = ['drums', 'guitar', 'indie', 'funk', 'brewster', 'worship'].includes(b.course) ? b.course : 'drums';
  const have = await s.first('SELECT COUNT(*) AS n FROM course_lessons WHERE course = ?', course);
  if (have.n && !b.replace) throw Object.assign(new Error('Der Kurs hat schon Lektionen.'), { status: 409 });
  const stmts = [];
  if (b.replace) {
    stmts.push(['DELETE FROM lesson_items WHERE lesson_id IN (SELECT id FROM course_lessons WHERE course = ?)', [course]]);
    stmts.push(['DELETE FROM course_lessons WHERE course = ?', [course]]);
    stmts.push(['DELETE FROM course_levels WHERE course = ?', [course]]);
  }
  for (const lv of (b.levels || []).slice(0, 20)) stmts.push(['INSERT INTO course_levels (course, level, name) VALUES (?, ?, ?)', [course, +lv.level, s200(lv.name, 60)]]);
  let n = 0;
  for (const l of (b.lessons || []).slice(0, 100)) {
    const id = uid();
    stmts.push(['INSERT INTO course_lessons (id, course, level, num, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, course, +l.level, +l.num, s200(l.title, 120), s200(l.body, 2000), now()]]);
    (l.items || []).slice(0, 30).forEach((it, i) => {
      if (!KINDS.includes(it.kind)) return;
      stmts.push(['INSERT INTO lesson_items (id, lesson_id, kind, title, url, song_title, notes, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [uid(), id, it.kind, s200(it.title, 160), s200(it.url, 500), s200(it.song_title, 160), s200(it.notes, 500), i]]);
    });
    n++;
  }
  for (let i = 0; i < stmts.length; i += 90) await s.batch(stmts.slice(i, i + 90));
  return { lessons: n };
}

// Kurs als Weg (ph-v137): die erste noch nicht geschaffte Lektion in Kursreihenfolge aufgeben (falls sie nicht schon offen ist).
// ph-v145: Ein Level ist erst nach seinen Abschlussliedern fertig. Sind alle Lektionen eines Levels geschafft, die Lieder aber nicht,
// kommt keine Lektion des nächsten Levels, sondern die fehlenden Abschlusslieder ({ songs: [...] }, der Aufrufer gibt sie als Hausaufgabe auf).
export async function pathAdvance(s, sid, course, now) {
  const next = await s.first(`SELECT cl.id, cl.level, sl.status FROM course_lessons cl LEFT JOIN student_lessons sl ON sl.lesson_id = cl.id AND sl.student_id = ? WHERE cl.course = ? AND (sl.status IS NULL OR sl.status != 'fertig') ORDER BY cl.level, cl.num LIMIT 1`, sid, course);
  const songs = (await levelSongs(s, course, sid)).filter((x) => !x.done && (!next || x.level < next.level));
  if (songs.length) { const lv = Math.min(...songs.map((x) => x.level)); return { songs: songs.filter((x) => x.level === lv && !x.open), level: lv }; }
  if (!next || next.status === 'offen') return null;
  await s.run(`INSERT INTO student_lessons (student_id, lesson_id, status, assigned_at, done_at) VALUES (?, ?, 'offen', ?, NULL)
    ON CONFLICT(student_id, lesson_id) DO UPDATE SET status = 'offen', done_at = NULL`, sid, next.id, now);
  return next.id;
}
