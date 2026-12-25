// Reste gelöschter Schüler (25.12.2026). Vor v164 blieben beim Löschen einzelne Zeilen und Vornamen im Protokoll stehen.
// Zählen ist der Normalfall. Entfernt wird nur mit confirm: true und nur, wenn die Zahl noch zur gezeigten passt.
const BY_STUDENT = ['news_seen', 'song_editors', 'student_beats', 'game_progress', 'game_time', 'student_app', 'chord_changes', 'access', 'consents',
  'practice_sessions', 'student_streak', 'student_push_subs', 'student_push_prefs', 'student_push_log', 'lesson_windows', 'assignments', 'goals', 'lessons',
  'student_songs', 'student_level', 'student_assessment', 'student_known_songs', 'student_lessons', 'student_course_path', 'cancellations',
  'worship_students', 'trial_students', 'student_setlist_answer', 'student_missions'];
const BY_PARENT = [
  ['assignment_songs', 'assignment_id', 'assignments'], ['assignment_parts', 'assignment_id', 'assignments'], ['assignment_review', 'assignment_id', 'assignments'],
  ['assignment_instr', 'assignment_id', 'assignments'], ['assignment_checks', 'assignment_id', 'assignments'], ['assignment_order', 'assignment_id', 'assignments'],
  ['student_beat_official', 'beat_id', 'student_beats'], ['devices', 'access_id', 'access'], ['student_mission_steps', 'student_mission_id', 'student_missions'],
];
const LOG_ENTITIES = ['students', 'lessons', 'access', 'assignments', 'goals', 'consents', 'cancellations', 'student_beats', 'student_missions'];

// Geräte mit access_id 'teacher' sind Otis eigene Anmeldungen und nie ein Rest.
// [Name, Tabelle, Bedingung, Änderung statt Löschen]. Zuerst Tabellen mit Schüler, dann was daran hängt, zuletzt das Protokoll.
export const LEFTOVER_RULES = [
  ...BY_STUDENT.map((t) => [t, t, 'student_id IS NOT NULL AND student_id NOT IN (SELECT id FROM students)']),
  ...BY_PARENT.map(([t, col, parent]) => [t, t, `${col} IS NOT NULL AND ${col} NOT IN (SELECT id FROM ${parent} WHERE student_id IN (SELECT id FROM students))${t === 'devices' ? " AND access_id <> 'teacher'" : ''}`]),
  ['song_part_history', 'song_part_history', 'student_id IS NOT NULL AND student_id NOT IN (SELECT id FROM students)', 'student_id = NULL'],
  // "gelöscht" selbst bleibt als Nachweis stehen, es enthält keinen Namen. Importierte Stunden tragen die Schüler ID statt der Stunden ID.
  ...LOG_ENTITIES.map((t) => ['log: ' + t, 'log', `entity = '${t}' AND summary IS NOT NULL AND NOT (entity = 'students' AND action = 'delete') AND entity_id NOT IN (SELECT id FROM ${t}) AND entity_id NOT IN (SELECT id FROM students)`, 'summary = NULL']),
  ['log: song_editors', 'log', "entity = 'song_editors' AND summary IS NOT NULL AND NOT EXISTS (SELECT 1 FROM students WHERE instr(log.summary, students.first_name || ' darf ') = 1)", 'summary = NULL'],
];

export async function countLeftovers(s) {
  const parts = {}; let total = 0;
  for (const [name, table, where] of LEFTOVER_RULES) {
    const n = (await s.first(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`)).n;
    if (n) { parts[name] = n; total += n; }
  }
  return { total, parts };
}

export async function cleanLeftovers(s, log) {
  // Eine Runde: erst Schüler Tabellen, dann hängen auch deren Kinder in der Luft und werden von den späteren Regeln erfasst
  await s.batch(LEFTOVER_RULES.map(([, table, where, set]) => [set ? `UPDATE ${table} SET ${set} WHERE ${where}` : `DELETE FROM ${table} WHERE ${where}`, []]).concat([log]));
  return countLeftovers(s);
}
