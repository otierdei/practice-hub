import { INSTR_SCHEMA, tagAssignments, applyMode, normMode, isDualInstr, courseInstr } from './instr.js';
import { COURSE_SCHEMA, courseData, courseImport, pathAdvance, EASY_MAX_LEVEL } from './course.js';
import { transcribeImage } from './transcribe.js';
import { SONG_SCHEMA, syncSongs, songsHome, setlistAnswer, songDetail, parseLinkLines, slug, songSuggestions, trialSongs } from './songs.js';
// Practice Hub Worker v1 (04.11.2026)
// Rechte werden bei jeder Anfrage aus dem Gerätetoken abgeleitet, nie aus der Anfrage.

import { SCHEMA } from './schema.js';
import { newVapidKeys, sendPush } from './webpush.js';
import { MISSION_SCHEMA, missionApi, missionDeleteStudentStatements } from './missions.js';
import { ROADMAP_SCHEMA, cleanRoadmap } from './roadmap.js';
import { countLeftovers, cleanLeftovers } from './leftovers.js';
import { PROGRESS_SCHEMA, PUSH_SCHEMA, DEFAULT_PREFS, cleanPrefs, studentReminders, streakDays, berlinNow } from './progress.js';

const DAY = 86400000;
const TOKEN_DAYS = 180;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CONSENT_VERSION = 'v1 04.11.2026';
const COURSES = ['drums', 'guitar', 'indie', 'funk', 'brewster', 'worship'];

// ---------- kleine Helfer ----------
const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const str = (v, max = 200) => (v == null ? null : String(v).trim().slice(0, max) || null);
const int = (v, min, max) => {
  if (v === '' || v == null) return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, n));
};
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isTime = (v) => typeof v === 'string' && /^\d{2}:\d{2}$/.test(v);

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function randomCode(len = 10) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function isMinor(birthYear, year = new Date().getFullYear()) {
  if (!birthYear) return 1; // ohne Angabe vorsichtig als minderjährig behandeln
  return year - birthYear <= 16 ? 1 : 0;
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// ---------- Speicher: dünne Schnittstelle über D1 ----------
function store(env) {
  const db = env.DB;
  return {
    all: async (sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [],
    first: (sql, ...a) => db.prepare(sql).bind(...a).first(),
    run: (sql, ...a) => db.prepare(sql).bind(...a).run(),
    batch: (list) => db.batch(list.map(([sql, a]) => db.prepare(sql).bind(...(a || [])))),
  };
}

// ---------- CORS ----------
function corsHeaders(env, req) {
  const origin = req.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const ok = allowed.includes(origin);
  return ok
    ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Max-Age': '86400', Vary: 'Origin' }
    : { Vary: 'Origin' };
}
function json(data, status, cors) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors } });
}

// ---------- Anmeldung ----------
async function login(env, s, body, ip) {
  const since = new Date(Date.now() - 15 * 60000).toISOString();
  const tries = await s.first('SELECT COUNT(*) AS n FROM attempts WHERE ip = ? AND at > ?', ip, since);
  if ((tries?.n || 0) >= 10) throw new HttpError(429, 'Zu viele Versuche. Bitte in 15 Minuten nochmal.');
  const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length < 8) throw new HttpError(400, 'Der Code ist zu kurz.');
  const hash = await sha256(code);
  let accessId = null, role = null, name = null;
  // Lehrer Code: nur als Cloudflare Secret TEACHER_CODE (nie im Repo). Gleiche Bereinigung wie bei der Eingabe.
  // TEACHER_CODE_HASH bleibt nur als Rückfall für alte Einrichtungen, falls kein Secret gesetzt ist.
  const teacherCode = String(env.TEACHER_CODE || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const teacherHash = teacherCode.length >= 8 ? await sha256(teacherCode) : (env.TEACHER_CODE_HASH || null);
  if (teacherHash && hash === teacherHash) {
    accessId = 'teacher'; role = 'teacher'; name = 'Oti';
  } else {
    const a = await s.first(
      `SELECT a.id, a.role, a.label, st.first_name FROM access a JOIN students st ON st.id = a.student_id
       WHERE a.code_hash = ? AND a.revoked_at IS NULL AND st.status != 'archiviert'`, hash);
    if (a) { accessId = a.id; role = a.role; name = a.role === 'parent' ? (a.label || 'Eltern') : a.first_name; }
  }
  if (!accessId) {
    await s.run('INSERT INTO attempts (ip, at) VALUES (?, ?)', ip, now());
    throw new HttpError(401, 'Dieser Link oder Code ist ungültig oder wurde gesperrt.');
  }
  const token = randomToken();
  const t = now();
  await s.run('INSERT INTO devices (id, access_id, token_hash, created_at, last_seen, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    uid(), accessId, await sha256(token), t, t, new Date(Date.now() + TOKEN_DAYS * DAY).toISOString());
  return { token, role, name };
}

async function authenticate(env, s, req) {
  const m = /^Bearer (.+)$/.exec(req.headers.get('Authorization') || '');
  if (!m) throw new HttpError(401, 'Bitte neu anmelden.');
  const d = await s.first('SELECT * FROM devices WHERE token_hash = ?', await sha256(m[1]));
  if (!d || d.expires_at < now()) throw new HttpError(401, 'Anmeldung abgelaufen. Bitte deinen Link neu öffnen.');
  if (Date.parse(d.last_seen) < Date.now() - DAY) {
    await s.run('UPDATE devices SET last_seen = ?, expires_at = ? WHERE id = ?', now(), new Date(Date.now() + TOKEN_DAYS * DAY).toISOString(), d.id);
  }
  if (d.access_id === 'teacher') {
    // Nach einem Wechsel des Lehrer Codes: TEACHER_SESSIONS_AFTER (ISO Datum) sperrt alle älteren Lehrer Anmeldungen
    if (env.TEACHER_SESSIONS_AFTER && d.created_at < String(env.TEACHER_SESSIONS_AFTER)) throw new HttpError(401, 'Bitte neu anmelden.');
    return { role: 'teacher', deviceId: d.id, accessId: 'teacher' };
  }
  const a = await s.first(
    `SELECT a.id, a.role, a.student_id, a.label FROM access a JOIN students st ON st.id = a.student_id
     WHERE a.id = ? AND a.revoked_at IS NULL AND st.status != 'archiviert'`, d.access_id);
  if (!a) throw new HttpError(401, 'Dieser Zugang wurde gesperrt.');
  return { role: a.role, studentId: a.student_id, accessId: a.id, label: a.label, deviceId: d.id };
}

// ---------- Push an Oti (Otis Wunsch 18.11.2026): neuer Schüler Beat ----------
const PUSH_SUBJECT = 'https://practice-hub.othniel-erdei.workers.dev/';
async function vapidKeys(s) {
  const hit = await s.first("SELECT v FROM push_config WHERE k = 'vapid'"); if (hit) return JSON.parse(hit.v);
  await s.run("INSERT OR IGNORE INTO push_config (k, v) VALUES ('vapid', ?)", JSON.stringify(await newVapidKeys()));
  return JSON.parse((await s.first("SELECT v FROM push_config WHERE k = 'vapid'")).v);
}
export async function sendStudentReminders(env, date = new Date(), send = null) {
  const s = store(env); const v = await vapidKeys(s);
  return studentReminders(s, send || ((x, payload) => sendPush({ endpoint: x.endpoint, keys: { p256dh: x.p256dh, auth: x.auth } }, payload, v, PUSH_SUBJECT, { topic: payload.tag })), date);
}
export async function pushTeacher(s, payload) {
  const subs = await s.all('SELECT * FROM push_subs'); if (!subs.length) return { sent: 0 };
  const v = await vapidKeys(s); let sent = 0;
  for (const x of subs) {
    let r; try { r = await sendPush({ endpoint: x.endpoint, keys: { p256dh: x.p256dh, auth: x.auth } }, payload, v, PUSH_SUBJECT, { topic: payload.tag }); } catch (e) { r = { ok: false, gone: false }; }
    if (r.gone || (!r.ok && x.fails >= 9)) await s.run('DELETE FROM push_subs WHERE id = ?', x.id);
    else if (r.ok) { sent++; await s.run('UPDATE push_subs SET last_ok = ?, fails = 0 WHERE id = ?', now(), x.id); }
    else await s.run('UPDATE push_subs SET fails = fails + 1 WHERE id = ?', x.id);
  }
  return { sent };
}
const logRow = (who, action, entity, id, summary) => [
  'INSERT INTO log (at, by_role, by_id, action, entity, entity_id, summary) VALUES (?, ?, ?, ?, ?, ?, ?)',
  [now(), who.role, who.accessId || null, action, entity, id, str(summary, 300)],
];

const missions = (s, who) => missionApi({ s, who, now, uid, str, int, HttpError, logRow, newAssignmentStatements, orderAppend, cleanUrl });

// ---------- Lesen für Schüler und Eltern ----------
// Läuft gerade eine Stunde bei Oti? Dann ist der Schüler im Unterrichtsmodus.
// ---------- Neu seit dem letzten Besuch (Otis Wunsch 21.11.2026) ----------
// Was Schüler selbst schreiben: Notiz nach dem Üben, eigenes Ziel (neu oder erreicht), Beat (neu oder bearbeitet).
// Gesehen merkt sich der Server pro Schüler, damit iPhone und Mac gleich zählen. Ohne Eintrag: die letzten 7 Tage.
export async function teacherNews(s) {
  const floor = new Date(Date.now() - 30 * DAY).toISOString(), fresh = new Date(Date.now() - 7 * DAY).toISOString();
  const seen = Object.fromEntries((await s.all('SELECT student_id, seen_at FROM news_seen')).map((r) => [r.student_id, r.seen_at]));
  const studs = await s.all("SELECT id, first_name FROM students WHERE status NOT IN ('archiviert', 'selbst')");
  const since = (id) => { const x = seen[id] || fresh; return x > floor ? x : floor; };
  const ok = new Map(studs.map((x) => [x.id, x]));
  const items = [];
  const notes = await s.all(`SELECT ps.id, ps.student_id, ps.note, ps.created_at, ps.seconds, COALESCE(e.title, a.free_text) AS title
    FROM practice_sessions ps LEFT JOIN assignments a ON a.id = ps.assignment_id LEFT JOIN exercises e ON e.id = COALESCE(ps.exercise_id, a.exercise_id)
    WHERE ps.created_at > ? AND ps.note IS NOT NULL AND TRIM(ps.note) != '' ORDER BY ps.created_at DESC LIMIT 300`, floor);
  for (const n of notes) items.push({ kind: 'note', id: n.id, student_id: n.student_id, at: n.created_at, title: n.title || '', text: n.note, minutes: Math.round((n.seconds || 0) / 60) });
  const goals = await s.all(`SELECT g.id, g.student_id, g.title, g.status, g.created_at, g.reached_at FROM goals g
    WHERE (g.created_at > ? OR g.reached_at > ?) AND g.id IN (SELECT entity_id FROM log WHERE entity = 'goals' AND action = 'create' AND by_role = 'student') LIMIT 300`, floor, floor);
  for (const g of goals) {
    if (g.created_at > floor) items.push({ kind: 'goal', id: g.id, student_id: g.student_id, at: g.created_at, text: g.title });
    if (g.status === 'erreicht' && g.reached_at && g.reached_at > floor) items.push({ kind: 'goal_done', id: g.id, student_id: g.student_id, at: g.reached_at, text: g.title });
  }
  const beats = await s.all(`SELECT b.id, b.student_id, b.title, b.created_at, b.updated_at, sg.title AS song FROM student_beats b LEFT JOIN songs sg ON sg.id = b.song_id
    WHERE b.updated_at > ? ORDER BY b.updated_at DESC LIMIT 300`, floor);
  for (const b of beats) items.push({ kind: b.updated_at > b.created_at ? 'beat_edit' : 'beat', id: b.id, student_id: b.student_id, at: b.updated_at, text: b.title, song: b.song || '' });
  // Freigegebene Songs (02.12.2026): Bausteine, die Schüler direkt im Song geändert oder hinzugefügt haben
  const parts = await s.all(`SELECT h.id, h.student_id, h.action, h.at, h.song_id, COALESCE(p.title, h.title) AS title, sg.title AS song FROM song_part_history h
    LEFT JOIN song_parts p ON p.id = h.part_id LEFT JOIN songs sg ON sg.id = h.song_id WHERE h.at > ? AND h.student_id IS NOT NULL AND h.action IN ('create', 'update') ORDER BY h.at DESC LIMIT 300`, floor);
  for (const h of parts) items.push({ kind: h.action === 'create' ? 'part_add' : 'part_edit', id: h.id, student_id: h.student_id, at: h.at, text: h.title || '', song: h.song || '', song_id: h.song_id });
  const groups = new Map();
  for (const it of items.sort((a, b) => (a.at < b.at ? 1 : -1))) {
    const st = ok.get(it.student_id); if (!st || it.at <= since(it.student_id)) continue;
    if (!groups.has(st.id)) groups.set(st.id, { student_id: st.id, first_name: st.first_name, items: [] });
    const g = groups.get(st.id); if (g.items.length < 20) g.items.push(it);
  }
  return [...groups.values()];
}
// Pop-up an Oti. Ein Tag pro Schüler: eine neue Meldung ersetzt die alte, statt dass sich fünf stapeln. Fehler dürfen das Speichern nie stören.
async function notifyTeacher(s, studentId, body) {
  try {
    const st = await s.first('SELECT first_name FROM students WHERE id = ?', studentId);
    await pushTeacher(s, { title: (st ? st.first_name : 'Schüler') + ' hat etwas geschrieben', body, tag: 'neu-' + studentId, url: './#s=' + studentId, ts: Date.now() });
  } catch (e) { console.log('Push:', e && e.message); }
}

async function lessonLive(s, studentId) {
  const t = now(); const w = await s.first('SELECT until FROM lesson_windows WHERE student_id = ? AND started_at <= ? AND until > ? ORDER BY until DESC LIMIT 1', studentId, t, t);
  return w ? w.until : null;
}
// Freigabe (02.12.2026): darf dieser Schüler die Bausteine des Songs bearbeiten und ergänzen?
async function canEditSong(s, studentId, songId) {
  return !!(studentId && songId && await s.first('SELECT 1 AS x FROM song_editors WHERE student_id = ? AND song_id = ?', studentId, songId));
}
// Versionen eines Songs aus Videos und Bausteinen (wie in der App)
async function songVersionList(s, songId) {
  const r = await s.all('SELECT version FROM song_links WHERE song_id = ? UNION SELECT v.version FROM song_part_version v JOIN song_parts p ON p.id = v.part_id WHERE p.song_id = ?', songId, songId);
  return r.map((x) => x.version).filter(Boolean);
}
// Verlauf je Baustein auf die letzten 20 Stände begrenzen
const pruneHistory = (partId) => [["DELETE FROM song_part_history WHERE part_id = ? AND action != 'create' AND id NOT IN (SELECT id FROM song_part_history WHERE part_id = ? AND action != 'create' ORDER BY at DESC LIMIT 20)", [partId, partId]]];
// Eigene Beats eines Schülers, mit Songtitel
function myBeats(s, studentId) {
  return s.all('SELECT b.id, b.song_id, b.title, b.notation, b.created_at, b.updated_at, sg.title AS song_title, o.part_id, o.exercise_id, o.approved_at FROM student_beats b LEFT JOIN songs sg ON sg.id = b.song_id LEFT JOIN student_beat_official o ON o.beat_id = b.id WHERE b.student_id = ? ORDER BY b.updated_at DESC LIMIT 100', studentId);
}
// Aufgegebene Kurslektionen aller Kurse (ph-v138): Schüler "Deine Aufgaben", Schüleransicht und seit ph-v140 die Hausaufgaben Liste in der Stunde
function openLessons(s, sid) {
  return s.all(`SELECT cl.id, cl.course, cl.level, cl.num, cl.title,
      (SELECT COUNT(*) FROM lesson_items i WHERE i.lesson_id = cl.id AND i.kind = 'video') AS videos,
      (SELECT COUNT(*) FROM lesson_items i WHERE i.lesson_id = cl.id AND i.kind = 'song') AS songs
    FROM student_lessons sl JOIN course_lessons cl ON cl.id = sl.lesson_id WHERE sl.student_id = ? AND sl.status = 'offen' ORDER BY sl.assigned_at, cl.level, cl.num`, sid);
}

async function studentView(s, studentId, role, mode) {
  const st = await s.first('SELECT id, first_name, birth_year, is_minor, weekday, lesson_time, lesson_minutes, level, instrument FROM students WHERE id = ?', studentId);
  if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
  const since = new Date(Date.now() - 370 * DAY).toISOString();
  const [assignments, sessions, goals, lessons, consent] = await Promise.all([
    s.all(`SELECT a.id, a.exercise_id, a.free_text, CASE WHEN ap.part_id IS NULL AND sb.bpm IS NOT NULL THEN sb.bpm ELSE a.target_bpm END AS target_bpm, sb.bpm AS song_bpm, a.start_bpm, a.minutes_per_day, a.due_date, a.status, a.done_at, a.created_at,
             COALESCE(e.title, psg.title || ': ' || sp.title) AS title, e.category, e.source_type, COALESCE(e.url, sp.url) AS url, e.book_ref, COALESCE(sp.notes, e.notes) AS exercise_notes, COALESCE(spn.notation, e.notation) AS notation, c.student_done_at, (SELECT 1 FROM assignment_review rv WHERE rv.assignment_id = a.id) AS review, x.song_id, x.version AS song_version, ap.part_id
           FROM assignments a LEFT JOIN exercises e ON e.id = a.exercise_id LEFT JOIN assignment_checks c ON c.assignment_id = a.id LEFT JOIN assignment_songs x ON x.assignment_id = a.id LEFT JOIN assignment_order o ON o.assignment_id = a.id LEFT JOIN assignment_parts ap ON ap.assignment_id = a.id LEFT JOIN song_parts sp ON sp.id = ap.part_id LEFT JOIN songs psg ON psg.id = sp.song_id LEFT JOIN song_part_notation spn ON spn.part_id = ap.part_id LEFT JOIN (SELECT s0.id AS song_id, COALESCE((SELECT bpm FROM song_meta WHERE song_id = s0.id), (SELECT MAX(bpm) FROM song_files WHERE song_id = s0.id)) AS bpm FROM songs s0) sb ON sb.song_id = x.song_id
           WHERE a.student_id = ? AND (a.status = 'offen' OR a.done_at > ?) ORDER BY (o.sort IS NULL) DESC, o.sort, a.created_at DESC`, studentId, new Date(Date.now() - 21 * DAY).toISOString()),
    s.all(`SELECT id, client_id, assignment_id, exercise_id, started_at, local_date, seconds, bpm_reached, feeling, note
           FROM practice_sessions WHERE student_id = ? AND started_at > ? ORDER BY started_at DESC`, studentId, since),
    s.all('SELECT id, title, status, reached_at FROM goals WHERE student_id = ? ORDER BY created_at', studentId),
    s.all('SELECT id, date, minutes, notes_shared FROM lessons WHERE student_id = ? ORDER BY date DESC LIMIT 60', studentId),
    s.first(`SELECT given_at FROM consents WHERE student_id = ? AND kind = 'app' ORDER BY given_at DESC LIMIT 1`, studentId),
  ]);
  const live = await lessonLive(s, studentId);
  const trial = role === 'student' ? [...((await trialSongs(s, studentId)) || [])] : [];
  const my_beats = await myBeats(s, st.id);
  const changes = await s.all('SELECT chords, count, created_at FROM chord_changes WHERE student_id = ? ORDER BY created_at DESC LIMIT 60', st.id);
  const app = await s.first('SELECT app_name, color FROM student_app WHERE student_id = ?', st.id);
  const mis = await missions(s, { role }).forStudent(st.id);
  const streak_days = await streakDays(s, st.id);
  const game_time = await s.all('SELECT local_date, game, seconds FROM game_time WHERE student_id = ? AND local_date >= ? ORDER BY local_date DESC', studentId, since.slice(0, 10));
  const pp = await s.first('SELECT days, hour FROM student_push_prefs WHERE student_id = ?', st.id);
  const push = { prefs: pp ? { days: JSON.parse(pp.days), hour: pp.hour } : DEFAULT_PREFS, subs: (await s.first('SELECT COUNT(*) AS n FROM student_push_subs WHERE student_id = ?', st.id)).n };
  const lvRow = await s.first('SELECT level FROM student_level WHERE student_id = ?', studentId);
  const open_lessons = await openLessons(s, studentId);
  await tagAssignments(s, st.id, assignments);
  const parent_consent = role === 'student' && !!st.is_minor && !consent && !!(await s.first('SELECT 1 AS t FROM trial_students WHERE student_id = ?', studentId));
  return applyMode({ parent_consent, trial_songs: trial.length ? trial : null, open_lessons, level: lvRow ? lvRow.level : null, game_time, streak_days, push, role, app: app || null, icon: instrIcon(st.instrument), changes, missions: mis, student: st, assignments, sessions, goals, lessons, my_beats, lesson_live: live, consent: consent ? consent.given_at : null, consentVersion: CONSENT_VERSION, canGoal: role === 'student' && canSetGoals(st) }, mode);
}

// Alle Schüler dürfen eigene Ziele eintragen (Altersgrenze auf Otis Wunsch entfernt)
export function canSetGoals(st) { return !!st; }

async function addSession(s, who, b) {
  const clientId = str(b.client_id, 64);
  if (!clientId) throw new HttpError(400, 'client_id fehlt.');
  const seconds = int(b.seconds, 1, 6 * 3600);
  if (!seconds) throw new HttpError(400, 'Die Übezeit fehlt.');
  // ph-v158 (21.12.2026): kaputte Zeitangaben retten statt ablehnen; eine abgelehnte Sitzung blockierte am Handy alle folgenden
  let started = str(b.started_at, 40), ended = str(b.ended_at, 40);
  if (!ended || isNaN(Date.parse(ended))) ended = now();
  if (!started || isNaN(Date.parse(started))) started = new Date(Date.parse(ended) - seconds * 1000).toISOString();
  if (!isDate(b.local_date)) b = { ...b, local_date: started.slice(0, 10) };
  let assignmentId = str(b.assignment_id, 64), exerciseId = str(b.exercise_id, 64), gone = false;
  if (assignmentId) {
    const a = await s.first('SELECT id, exercise_id, student_id FROM assignments WHERE id = ?', assignmentId);
    if (a && a.student_id !== who.studentId) throw new HttpError(403, 'Diese Hausaufgabe gehört nicht zu dir.');
    // Hausaufgabe inzwischen gelöscht: Zeit trotzdem speichern, ohne Aufgabe
    if (!a) { assignmentId = null; exerciseId = null; gone = true; } else exerciseId = a.exercise_id;
  } else if (exerciseId) {
    const e = await s.first('SELECT id FROM exercises WHERE id = ?', exerciseId);
    if (!e) exerciseId = null;
  }
  // Unterrichtsmodus: Üben während der Stunde zählt nicht als Übungszeit. Beginnt die Sitzung vor der Stunde, zählt nur die Zeit davor.
  let secs = seconds;
  const w = await s.first('SELECT started_at, until FROM lesson_windows WHERE student_id = ? AND until > ? AND started_at < ? ORDER BY started_at LIMIT 1', who.studentId, started, ended);
  if (w) {
    if (started >= w.started_at) return { ok: true, in_lesson: true };
    secs = Math.min(seconds, Math.floor((Date.parse(w.started_at) - Date.parse(started)) / 1000));
    if (secs < 1) return { ok: true, in_lesson: true };
  }
  // Zwischenstand (ph-v143, Otis Wunsch 30.11.2026): die App schickt jede Minute und beim Verlassen den Stand unter derselben client_id.
  // Gleiche client_id aktualisiert: Sekunden wachsen nur, Gefühl, Tempo und Notiz kommen mit dem Speichern.
  const draft = !!b.draft;
  if (gone && !draft) b = { ...b, note: ['Aufgabe inzwischen gelöscht', str(b.note, 460)].filter(Boolean).join(' · ') };
  const dup = await s.first('SELECT id, student_id, seconds, note FROM practice_sessions WHERE client_id = ?', clientId);
  if (dup) {
    if (dup.student_id !== who.studentId) throw new HttpError(409, 'Konflikt.');
    const grow = secs > dup.seconds;
    if (draft) { if (grow) await s.run('UPDATE practice_sessions SET seconds = ?, ended_at = ? WHERE id = ?', secs, ended, dup.id); return { id: dup.id, duplicate: true, updated: grow }; }
    const note = str(b.note, 500);
    await s.run('UPDATE practice_sessions SET seconds = MAX(seconds, ?), ended_at = ?, bpm_reached = COALESCE(?, bpm_reached), feeling = COALESCE(?, feeling), note = COALESCE(?, note) WHERE id = ?',
      secs, ended, int(b.bpm_reached, 20, 400), int(b.feeling, 1, 5), note, dup.id);
    if (note && note.trim() && note !== dup.note) await notifySessionNote(s, who, exerciseId, assignmentId, note);
    return { id: dup.id, duplicate: true, updated: true };
  }
  const id = uid();
  await s.batch([
    [`INSERT INTO practice_sessions (id, client_id, student_id, assignment_id, exercise_id, started_at, ended_at, local_date, seconds, bpm_reached, feeling, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, clientId, who.studentId, assignmentId, exerciseId, started, ended, b.local_date, secs, draft ? null : int(b.bpm_reached, 20, 400), draft ? null : int(b.feeling, 1, 5), draft ? null : str(b.note, 500), now()]],
    logRow(who, 'session', 'practice_sessions', id, `${Math.round(secs / 60)} min geübt`),
  ]);
  const note = draft ? null : str(b.note, 500);
  if (note && note.trim()) await notifySessionNote(s, who, exerciseId, assignmentId, note);
  return secs < seconds ? { id, trimmed: seconds - secs } : { id };
}
async function notifySessionNote(s, who, exerciseId, assignmentId, note) {
  const ex = exerciseId ? await s.first('SELECT title FROM exercises WHERE id = ?', exerciseId) : assignmentId ? await s.first('SELECT COALESCE(e.title, a.free_text) AS title FROM assignments a LEFT JOIN exercises e ON e.id = a.exercise_id WHERE a.id = ?', assignmentId) : null;
  await notifyTeacher(s, who.studentId, 'Notiz' + (ex && ex.title ? ' zu ' + ex.title : '') + ': ' + note.trim().slice(0, 140));
}

// Abschlusslieder als Hausaufgabe (ph-v145): Easy bis Level 3, wenn es ein Easy Video gibt, sonst Original
async function levelSongVersion(s, songId, level) {
  if (level > EASY_MAX_LEVEL) return 'Original';
  const e = await s.first("SELECT 1 AS x FROM song_links WHERE song_id = ? AND LOWER(version) = 'easy' LIMIT 1", songId);
  return e ? 'Easy' : 'Original';
}
async function assignLevelSongs(s, who, st, rows) {
  const items = []; for (const r of rows) items.push({ song_id: r.song_id, version: await levelSongVersion(s, r.song_id, r.level) });
  const t = now(), stmts = [];
  const { newIds } = await newAssignmentStatements(s, st, null, items, new Set(), t, stmts, {});
  if (!newIds.length) return [];
  stmts.push(logRow(who, 'create', 'assignments', newIds[0], newIds.length + ' Abschlusslied(er)'));
  await s.batch(stmts);
  const ord = await orderAppend(s, st.id, newIds); if (ord.length) await s.batch(ord);
  return newIds;
}
// Weg weiterschalten: nächste Lektion oder, wenn das Level nur noch Lieder braucht, die Abschlusslieder aufgeben
async function advancePath(s, who, sid, course) {
  const r = await pathAdvance(s, sid, course, now());
  if (!r || typeof r === 'string') return r;
  if (r.songs && r.songs.length) { const st = await s.first('SELECT id, first_name, instrument FROM students WHERE id = ?', sid); if (st) await assignLevelSongs(s, who, st, r.songs); }
  return null;
}

// ---------- Lehrer ----------
async function teacherOverview(s) {
  const students = await s.all(`SELECT id, first_name, birth_year, is_minor, weekday, lesson_time, lesson_minutes, level, instrument, status FROM students WHERE status NOT IN ('archiviert', 'selbst') ORDER BY weekday, lesson_time, first_name`);
  const weekAgo = new Date(Date.now() - 7 * DAY);
  const today12 = Date.parse(berlinNow().date + 'T12:00:00Z'); // Berliner Tag wie local_date der App, sonst fehlt nach Mitternacht der heutige
  const weekAgoDate = new Date(today12 - 7 * DAY).toISOString().slice(0, 10);
  const lastLessons = await s.all('SELECT student_id, MAX(date) AS last FROM lessons GROUP BY student_id');
  const last = Object.fromEntries(lastLessons.map((r) => [r.student_id, r.last]));
  const sessions = await s.all('SELECT student_id, local_date, seconds FROM practice_sessions WHERE started_at > ?', new Date(Date.now() - 45 * DAY).toISOString());
  const consents = await s.all(`SELECT DISTINCT student_id FROM consents WHERE kind = 'app'`);
  const consented = new Set(consents.map((r) => r.student_id));
  const parents = await s.all(`SELECT DISTINCT student_id FROM access WHERE role = 'parent' AND revoked_at IS NULL`);
  const hasParent = new Set(parents.map((r) => r.student_id));
  // Neues Design (22.12.2026): Minuten pro Tag der letzten 7 Tage (letzter Eintrag heute) und die erste offene Aufgabe
  const days7 = [6, 5, 4, 3, 2, 1, 0].map((k) => new Date(today12 - k * DAY).toISOString().slice(0, 10));
  const tasks = await s.all(`SELECT a.student_id, COALESCE(a.free_text, e.title) AS title FROM assignments a LEFT JOIN exercises e ON e.id = a.exercise_id LEFT JOIN assignment_order o ON o.assignment_id = a.id WHERE a.status = 'offen' ORDER BY COALESCE(o.sort, -1), a.created_at DESC`);
  const task = {}; for (const x of tasks) if (x.title && !task[x.student_id]) task[x.student_id] = x.title;
  for (const st of students) {
    const from = last[st.id] || weekAgoDate;
    const mine = sessions.filter((x) => x.student_id === st.id);
    st.last_lesson = last[st.id] || null;
    st.minutes_since = Math.round(mine.filter((x) => x.local_date >= from).reduce((t, x) => t + x.seconds, 0) / 60);
    st.days_7 = new Set(mine.filter((x) => x.local_date > weekAgoDate).map((x) => x.local_date)).size;
    st.week = days7.map((d) => Math.round(mine.filter((x) => x.local_date === d).reduce((t, x) => t + x.seconds, 0) / 60));
    st.task = task[st.id] || null;
    st.consent = consented.has(st.id);
    st.has_parent = hasParent.has(st.id);
  }
  const cancellations = await s.all('SELECT student_id, date, kind FROM cancellations WHERE date >= ?', new Date(Date.now() - 14 * DAY).toISOString().slice(0, 10));
  return { students, cancellations, news: await teacherNews(s) };
}

// Liedpfad Level in Reihenfolge (2a = Beat Builder 4/4, 2b = Beat Builder 6/8, 8 = Rockstar)
const LEVELS = ['1', '2a', '2b', '3', '4', '5', '6', '7', '8'];
async function teacherStudent(s, id, mode) {
  const st = await s.first('SELECT * FROM students WHERE id = ?', id);
  if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
  const [lessons, assignments, sessions, goals, access, consents] = await Promise.all([
    s.all('SELECT * FROM lessons WHERE student_id = ? ORDER BY date DESC', id),
    s.all(`SELECT a.*, CASE WHEN ap.part_id IS NULL AND sb.bpm IS NOT NULL THEN sb.bpm ELSE a.target_bpm END AS eff_target, sb.bpm AS song_bpm, COALESCE(e.title, psg.title || ': ' || sp.title) AS title, e.category, e.source_type, COALESCE(e.url, sp.url) AS url, e.book_ref, COALESCE(spn.notation, e.notation) AS notation, e.archived AS ex_archived, c.student_done_at, (SELECT 1 FROM assignment_review rv WHERE rv.assignment_id = a.id) AS review, x.song_id, x.version AS song_version, ap.part_id, sp.title AS part_title FROM assignments a LEFT JOIN exercises e ON e.id = a.exercise_id
           LEFT JOIN assignment_checks c ON c.assignment_id = a.id LEFT JOIN assignment_songs x ON x.assignment_id = a.id LEFT JOIN assignment_order o ON o.assignment_id = a.id LEFT JOIN assignment_parts ap ON ap.assignment_id = a.id LEFT JOIN song_parts sp ON sp.id = ap.part_id LEFT JOIN songs psg ON psg.id = sp.song_id LEFT JOIN song_part_notation spn ON spn.part_id = ap.part_id LEFT JOIN (SELECT s0.id AS song_id, COALESCE((SELECT bpm FROM song_meta WHERE song_id = s0.id), (SELECT MAX(bpm) FROM song_files WHERE song_id = s0.id)) AS bpm FROM songs s0) sb ON sb.song_id = x.song_id
           WHERE a.student_id = ? ORDER BY (o.sort IS NULL) DESC, o.sort, a.created_at DESC LIMIT 200`, id),
    s.all('SELECT id, assignment_id, exercise_id, started_at, local_date, seconds, bpm_reached, feeling, note FROM practice_sessions WHERE student_id = ? ORDER BY started_at DESC LIMIT 400', id),
    s.all('SELECT * FROM goals WHERE student_id = ? ORDER BY created_at', id),
    s.all(`SELECT a.id, a.role, a.label, a.created_at, a.revoked_at,
             (SELECT MAX(d.last_seen) FROM devices d WHERE d.access_id = a.id) AS last_seen
           FROM access a WHERE a.student_id = ? ORDER BY a.created_at`, id),
    s.all('SELECT id, access_id, kind, version_text, given_at FROM consents WHERE student_id = ? ORDER BY given_at DESC', id),
  ]);
  const worship = !!(await s.first('SELECT 1 AS w FROM worship_students WHERE student_id = ?', id));
  const trial = !!(await s.first('SELECT 1 AS t FROM trial_students WHERE student_id = ?', id));
  const cancellations = await s.all('SELECT id, date, kind, note, created_at FROM cancellations WHERE student_id = ? ORDER BY date DESC', id);
  for (const a of assignments) { a.target_bpm = a.eff_target; delete a.eff_target; }
  const beats = await myBeats(s, st.id);
  const changes = await s.all('SELECT chords, count, created_at FROM chord_changes WHERE student_id = ? ORDER BY created_at DESC LIMIT 60', id);
  const app = await s.first('SELECT app_name, color FROM student_app WHERE student_id = ?', id);
  const games = (await s.all('SELECT game, data, updated_at FROM game_progress WHERE student_id = ?', id)).map((r) => ({ game: r.game, updated_at: r.updated_at, ...JSON.parse(r.data) }));
  const game_time = await s.all('SELECT local_date, game, seconds FROM game_time WHERE student_id = ? AND local_date >= ? ORDER BY local_date DESC', id, new Date(Date.now() - 370 * DAY).toISOString().slice(0, 10));
  const mis = await missions(s, { role: 'teacher' }).forStudent(id);
  const lv = await s.first('SELECT level, set_at FROM student_level WHERE student_id = ?', id);
  const assessed = await s.first('SELECT at FROM student_assessment WHERE student_id = ?', id);
  const known_songs = await s.all('SELECT song_id, version, at FROM student_known_songs WHERE student_id = ?', id);
  await tagAssignments(s, st.id, assignments);
  return applyMode({ open_lessons: await openLessons(s, st.id), level_set: lv || null, assessed: assessed ? assessed.at : null, known_songs, student: st, streak_days: await streakDays(s, st.id), lessons, assignments, sessions, goals, access, consents, trial, worship, cancellations, beats, changes, games, game_time, app: app || null, missions: mis }, mode);
}

async function saveStudent(s, who, b) {
  const first = str(b.first_name, 60);
  if (!first) throw new HttpError(400, 'Vorname fehlt.');
  const birth = int(b.birth_year, 1930, new Date().getFullYear());
  const weekday = int(b.weekday, 1, 7);
  const time = isTime(b.lesson_time) ? b.lesson_time : null;
  const minutes = int(b.lesson_minutes, 15, 180) || 45;
  const status = ['aktiv', 'pausiert', 'archiviert'].includes(b.status) ? b.status : 'aktiv';
  const level = str(b.level, 60);
  const instrument = str(b.instrument, 60) || 'Schlagzeug';
  const profile = str(b.profile_note, 4000);
  if (b.id) {
    const old = await s.first('SELECT id, status, archived_at FROM students WHERE id = ?', b.id);
    if (!old) throw new HttpError(404, 'Schüler nicht gefunden.');
    const archivedAt = status === 'archiviert' ? (old.archived_at || now()) : null;
    await s.batch([
      ['UPDATE students SET first_name=?, birth_year=?, is_minor=?, weekday=?, lesson_time=?, lesson_minutes=?, level=?, instrument=?, profile_note=?, status=?, archived_at=? WHERE id=?',
        [first, birth, isMinor(birth), weekday, time, minutes, level, instrument, profile, status, archivedAt, b.id]],
      logRow(who, 'update', 'students', b.id, first),
    ]);
    return { id: b.id };
  }
  const id = uid();
  await s.batch([
    ['INSERT INTO students (id, first_name, birth_year, is_minor, weekday, lesson_time, lesson_minutes, level, instrument, profile_note, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, first, birth, isMinor(birth), weekday, time, minutes, level, instrument, profile, status, now()]],
    logRow(who, 'create', 'students', id, first),
  ]);
  return { id };
}

async function deleteStudent(s, who, id) {
  const st = await s.first('SELECT id FROM students WHERE id = ?', id);
  if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
  await s.batch(deleteStudentStatements(id).concat([logRow(who, 'delete', 'students', id, 'gelöscht')]));
  return { ok: true };
}
function deleteStudentStatements(id) {
  return [
    // Zuerst das Protokoll: Vornamen stehen auch in Einträgen zu Stunden, Zugängen usw., deren IDs gleich gelöscht werden
    // Einzeln statt per UNION: D1 begrenzt verknüpfte SELECTs stärker als das lokale SQLite
    ...['lessons', 'access', 'assignments', 'goals', 'consents', 'cancellations', 'student_beats', 'student_missions'].map((t) => [`UPDATE log SET summary = NULL WHERE entity_id IN (SELECT id FROM ${t} WHERE student_id = ?)`, [id]]),
    ["UPDATE log SET summary = NULL WHERE entity = 'song_editors' AND instr(summary, (SELECT first_name FROM students WHERE id = ?) || ' darf ') = 1", [id]],
    ...missionDeleteStudentStatements(id),
    ['DELETE FROM news_seen WHERE student_id = ?', [id]],
    ['DELETE FROM song_editors WHERE student_id = ?', [id]],
    ['UPDATE song_part_history SET student_id = NULL WHERE student_id = ?', [id]],
    ['DELETE FROM assignment_songs WHERE assignment_id IN (SELECT id FROM assignments WHERE student_id = ?)', [id]],
    ['DELETE FROM assignment_parts WHERE assignment_id IN (SELECT id FROM assignments WHERE student_id = ?)', [id]],
    ['DELETE FROM assignment_review WHERE assignment_id IN (SELECT id FROM assignments WHERE student_id = ?)', [id]],
    ['DELETE FROM assignment_instr WHERE assignment_id IN (SELECT id FROM assignments WHERE student_id = ?)', [id]],
    ['DELETE FROM assignment_checks WHERE assignment_id IN (SELECT id FROM assignments WHERE student_id = ?)', [id]],
    ['DELETE FROM assignment_order WHERE assignment_id IN (SELECT id FROM assignments WHERE student_id = ?)', [id]],
    ['DELETE FROM student_beat_official WHERE beat_id IN (SELECT id FROM student_beats WHERE student_id = ?)', [id]],
    ['DELETE FROM student_beats WHERE student_id = ?', [id]],
    ['DELETE FROM game_progress WHERE student_id = ?', [id]],
    ['DELETE FROM game_time WHERE student_id = ?', [id]],
    ['DELETE FROM student_app WHERE student_id = ?', [id]],
    ['DELETE FROM chord_changes WHERE student_id = ?', [id]],
    ['DELETE FROM devices WHERE access_id IN (SELECT id FROM access WHERE student_id = ?)', [id]],
    ['DELETE FROM access WHERE student_id = ?', [id]],
    ['DELETE FROM consents WHERE student_id = ?', [id]],
    ['DELETE FROM practice_sessions WHERE student_id = ?', [id]],
    ['DELETE FROM student_streak WHERE student_id = ?', [id]], ['DELETE FROM student_push_subs WHERE student_id = ?', [id]], ['DELETE FROM student_push_prefs WHERE student_id = ?', [id]], ['DELETE FROM student_push_log WHERE student_id = ?', [id]],
    ['DELETE FROM lesson_windows WHERE student_id = ?', [id]],
    ['DELETE FROM assignments WHERE student_id = ?', [id]],
    ['DELETE FROM goals WHERE student_id = ?', [id]],
    ['DELETE FROM lessons WHERE student_id = ?', [id]],
    ['DELETE FROM student_songs WHERE student_id = ?', [id]],
    ['DELETE FROM student_level WHERE student_id = ?', [id]], ['DELETE FROM student_assessment WHERE student_id = ?', [id]], ['DELETE FROM student_known_songs WHERE student_id = ?', [id]],
    ['DELETE FROM student_lessons WHERE student_id = ?', [id]],
    ['DELETE FROM student_course_path WHERE student_id = ?', [id]],
    ['DELETE FROM cancellations WHERE student_id = ?', [id]],
    ['DELETE FROM worship_students WHERE student_id = ?', [id]],
    ['DELETE FROM trial_students WHERE student_id = ?', [id]],
    ['DELETE FROM student_setlist_answer WHERE student_id = ?', [id]],
    ['DELETE FROM students WHERE id = ?', [id]],
    ['UPDATE log SET summary = NULL WHERE entity_id = ?', [id]],
  ];
}

// ---------- Mein Üben (Otis Wunsch 25.11.2026) ----------
// Oti übt selbst: je ein verstecktes Schülerprofil für Gitarre und Schlagzeug (status 'selbst', nicht in Liste, Heute, Neu).
// Kein Code: der Lehrer bekommt direkt eine Schüler Anmeldung für sein Profil. Gitarre startet im Kurs Indie Gitarre.
export const SELF = { guitar: { id: 'self-guitar', instrument: 'Gitarre' }, drums: { id: 'self-drums', instrument: 'Schlagzeug' } };
async function openSelf(s, b) {
  const k = b.instrument === 'guitar' ? 'guitar' : 'drums', me = SELF[k], t = now();
  const fresh = !(await s.first('SELECT id FROM students WHERE id = ?', me.id));
  if (fresh) {
    await s.run(`INSERT INTO students (id, first_name, birth_year, is_minor, instrument, status, created_at) VALUES (?, 'Oti', NULL, 0, ?, 'selbst', ?)`, me.id, me.instrument, t);
    if (k === 'guitar') {
      const first = await s.first(`SELECT id FROM course_lessons WHERE course = 'indie' ORDER BY level, num LIMIT 1`);
      if (first) await s.run('INSERT OR IGNORE INTO student_lessons (student_id, lesson_id, status, assigned_at) VALUES (?, ?, ?, ?)', me.id, first.id, 'offen', t);
    }
  }
  const accId = me.id + '-acc';
  if (!(await s.first('SELECT id FROM access WHERE id = ?', accId))) {
    await s.run('INSERT INTO access (id, student_id, role, label, code_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)', accId, me.id, 'student', 'Mein Üben', await sha256(randomCode(16)), t);
  }
  const token = randomToken();
  await s.run('INSERT INTO devices (id, access_id, token_hash, created_at, last_seen, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    uid(), accId, await sha256(token), t, t, new Date(Date.now() + TOKEN_DAYS * DAY).toISOString());
  return { token, role: 'student', name: 'Oti', instrument: k };
}

async function createAccess(s, who, b) {
  const st = await s.first('SELECT id, first_name FROM students WHERE id = ?', b.student_id);
  if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
  const role = b.role === 'parent' ? 'parent' : 'student';
  const code = randomCode(10);
  const id = uid();
  await s.batch([
    ['INSERT INTO access (id, student_id, role, label, code_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, st.id, role, str(b.label, 40), await sha256(code), now()]],
    logRow(who, 'access', 'access', id, `${role === 'parent' ? 'Elternlink' : 'Schülerlink'} für ${st.first_name}`),
  ]);
  return { id, code };
}

// Link (z. B. YouTube) an eine Hausaufgabe hängen: legt eine eigene Übung dafür an
function sourceFor(url) { return /youtu\.?be/i.test(url) ? 'youtube' : /instagram\.com/i.test(url) ? 'instagram' : /drive\.google\.com/i.test(url) ? 'drive' : /musora\.com|drumeo\.com|guitareo\.com/i.test(url) ? 'musora' : 'link'; }
function cleanUrl(u) {
  let url = str(u, 500);
  if (!url) return null;
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  url = url.replace(/^http:/i, 'https:');
  try { new URL(url); } catch { throw new HttpError(400, 'Das sieht nicht wie ein Link aus.'); }
  return url;
}
async function linkAssignment(s, who, b) {
  const a = await s.first('SELECT a.id, a.free_text, a.exercise_id, e.title FROM assignments a LEFT JOIN exercises e ON e.id = a.exercise_id WHERE a.id = ?', String(b.id || ''));
  if (!a) throw new HttpError(404, 'Hausaufgabe nicht gefunden.');
  const url = cleanUrl(b.url);
  if (!url) throw new HttpError(400, 'Link fehlt.');
  const exId = uid();
  // Noten, Hinweise und Zieltempo der bisherigen Übung mitnehmen, sonst verschwinden sie beim Schüler
  const old = (a.exercise_id && await s.first('SELECT notation, notes, target_bpm FROM exercises WHERE id = ?', a.exercise_id)) || {};
  await s.batch([
    ['INSERT INTO exercises (id, title, category, source_type, url, notation, notes, target_bpm, archived, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)', [exId, str(a.title || a.free_text, 120) || 'Übung', 'Hausaufgaben', sourceFor(url), url, old.notation || null, old.notes || null, old.target_bpm || null, now()]],
    ['UPDATE assignments SET exercise_id = ? WHERE id = ?', [exId, a.id]],
    logRow(who, 'update', 'assignments', a.id, 'Link ergänzt'),
  ]);
  return { ok: true, exercise_id: exId, url };
}

async function revokeAccess(s, who, id) {
  const a = await s.first('SELECT id FROM access WHERE id = ?', id);
  if (!a) throw new HttpError(404, 'Zugang nicht gefunden.');
  await s.batch([
    ['UPDATE access SET revoked_at = ? WHERE id = ?', [now(), id]],
    ['DELETE FROM devices WHERE access_id = ?', [id]],
    logRow(who, 'revoke', 'access', id, 'gesperrt'),
  ]);
  return { ok: true };
}

// Namen in der Bibliothek sind eindeutig (Groß und Kleinschreibung und Leerzeichen egal)
const normTitle = (t) => String(t || '').trim().replace(/\s+/g, ' ').toLowerCase();
async function assertFreeTitle(s, title, exceptId = '') {
  const want = normTitle(title);
  const rows = await s.all('SELECT id, title FROM exercises WHERE archived = 0 AND id != ?', exceptId || '');
  const hit = rows.find((r) => normTitle(r.title) === want);
  if (hit) throw new HttpError(409, `Den Namen „${hit.title}“ gibt es schon in der Bibliothek. Bitte wähle einen anderen.`);
}

async function saveExercise(s, who, b) {
  const title = str(b.title, 120);
  if (!title) throw new HttpError(400, 'Titel fehlt.');
  await assertFreeTitle(s, title, b.id);
  const notation = cleanNotation(b.notation);
  const sourceType = ['youtube', 'instagram', 'drive', 'buch', 'link', 'noten', 'musora'].includes(b.source_type) ? b.source_type : (notation ? 'noten' : b.url ? 'link' : 'buch');
  let url = str(b.url, 500);
  if (url && !/^https:\/\//i.test(url)) throw new HttpError(400, 'Der Link muss mit https:// beginnen.');
  const vals = [title, str(b.category, 40), sourceType, url, str(b.book_ref, 120), int(b.target_bpm, 20, 400), str(b.notes, 1000), notation];
  if (b.id) {
    await s.batch([
      ['UPDATE exercises SET title=?, category=?, source_type=?, url=?, book_ref=?, target_bpm=?, notes=?, notation=? WHERE id=?', [...vals, b.id]],
      logRow(who, 'update', 'exercises', b.id, title),
    ]);
    return { id: b.id };
  }
  const id = uid();
  await s.batch([
    ['INSERT INTO exercises (id, title, category, source_type, url, book_ref, target_bpm, notes, notation, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [id, ...vals, now()]],
    logRow(who, 'create', 'exercises', id, title),
  ]);
  return { id };
}

// Beat aus dem Noten Editor prüfen und normalisieren
export const DRUMS = ['cr', 'rd', 'hh', 'ho', 'sn', 'gh', 'ss', 't1', 'tr', 't2', 'ft', 'bd', 'hf'];
export function cleanNotation(n) {
  if (n == null || n === '') return null;
  let o = n;
  if (typeof n === 'string') { if (n.length > 40000) throw new HttpError(400, 'Noten zu groß.'); try { o = JSON.parse(n); } catch (e) { throw new HttpError(400, 'Noten sind beschädigt.'); } }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new HttpError(400, 'Noten sind beschädigt.');
  if (o.kind === 'guitar') return cleanGuitar(o);
  const sig = ['4/4', '3/4', '6/8', '12/8'].includes(o.sig) ? o.sig : '4/4';
  const bars = int(o.bars, 1, 20) || 1;
  const steps = ({ '3/4': 12, '6/8': 12, '12/8': 24 }[sig] || 16) * bars;
  const tracks = {};
  for (const k of DRUMS) {
    const list = Array.isArray(o.tracks && o.tracks[k]) ? o.tracks[k] : [];
    tracks[k] = [...new Set(list.map((x) => Math.round(Number(x))).filter((x) => Number.isInteger(x) && x >= 0 && x < steps))].sort((a, b) => a - b);
  }
  const marks = {};
  for (const [k, v] of Object.entries(o.marks && typeof o.marks === 'object' ? o.marks : {})) {
    const bar = Number(k); const t = str(v, 30);
    if (Number.isInteger(bar) && bar >= 0 && bar < bars && t) marks[bar] = t;
  }
  const repeat = [...new Set((Array.isArray(o.repeat) ? o.repeat : []).map(Number).filter((x) => Number.isInteger(x) && x > 0 && x < bars))].sort((a, b) => a - b);
  // 8tel Triolen: Schlaggruppen (je 4 Sechzehntel) nur in x/4 Takten; der 4. Platz der Gruppe bleibt leer
  const trip = ['4/4', '3/4'].includes(sig) ? [...new Set((Array.isArray(o.trip) ? o.trip : []).map(Number).filter((g) => Number.isInteger(g) && g >= 0 && g < steps / 4))].sort((a, b) => a - b) : [];
  for (const k of DRUMS) tracks[k] = tracks[k].filter((i) => !(trip.includes(Math.floor(i / 4)) && i % 4 === 3));
  // Viertel Triolen (t 'q', 2 Schläge im selben Takt, 3 Noten) und 16tel Triolen (t '16', 1 Schlag, 6 Noten); Noten als "Gruppe:Platz"
  const G = steps / 4, bpb = G / bars, used = new Set(trip), tup = [];
  if (['4/4', '3/4'].includes(sig)) for (const x of (Array.isArray(o.tup) ? o.tup : []).slice(0, 64)) {
    const g = Number(x && x.g), t = x && x.t === 'q' ? 'q' : x && x.t === '32' ? '32' : '16', span = t === 'q' ? [g, g + 1] : [g];
    if (!Number.isInteger(g) || g < 0 || span[span.length - 1] >= G || Math.floor(span[0] / bpb) !== Math.floor(span[span.length - 1] / bpb) || span.some((y) => used.has(y))) continue;
    span.forEach((y) => used.add(y)); tup.push({ g, t });
  }
  tup.sort((a, b) => a.g - b.g);
  const tupn = {};
  for (const k of DRUMS) {
    const l = (Array.isArray(o.tupn && o.tupn[k]) ? o.tupn[k] : []).map(String).filter((v) => { const [g, sl] = v.split(':').map(Number); const t = tup.find((y) => y.g === g); return t && Number.isInteger(sl) && sl >= 0 && sl < (t.t === '32' ? 8 : t.t === '16' ? 6 : 3); });
    if (l.length) tupn[k] = [...new Set(l)];
    tracks[k] = tracks[k].filter((i) => !tup.some((t) => Math.floor(i / 4) === t.g || (t.t === 'q' && Math.floor(i / 4) === t.g + 1)));
  }
  const stick = {};
  for (const [k, v] of Object.entries(o.stick && typeof o.stick === 'object' ? o.stick : {})) {
    const i = Number(k); if (Number.isInteger(i) && i >= 0 && i < steps && (v === 'R' || v === 'L' || v === 'K')) stick[i] = v;
  }
  const dyn = {};
  for (const [key, v] of Object.entries(o.dyn && typeof o.dyn === 'object' ? o.dyn : {})) {
    const [k, i] = String(key).split(':'); const n = Number(i);
    if ((v === 'a' || v === 's') && tracks[k] && tracks[k].includes(n)) dyn[k + ':' + n] = v;
  }
  const flam = {};
  for (const [key, v] of Object.entries(o.flam && typeof o.flam === 'object' ? o.flam : {})) {
    const [k, i] = String(key).split(':'); const n = Number(i);
    if (v && tracks[k] && tracks[k].includes(n)) flam[k + ':' + n] = 1;
  }
  // Triolen Zusätze (20.11.2026): betont/leise (tdyn), Flam (tflam) je "Instrument:Gruppe:Platz", Sticking (tstick) je "Gruppe:Platz"
  const tdyn = {}, tflam = {}, tstick = {}, tHas = (k, g, sl) => (tupn[k] || []).includes(g + ':' + sl);
  for (const [key, v] of Object.entries(o.tdyn && typeof o.tdyn === 'object' ? o.tdyn : {})) { const [k, g, sl] = String(key).split(':'); if ((v === 'a' || v === 's') && tHas(k, Number(g), Number(sl))) tdyn[k + ':' + Number(g) + ':' + Number(sl)] = v; }
  for (const [key, v] of Object.entries(o.tflam && typeof o.tflam === 'object' ? o.tflam : {})) { const [k, g, sl] = String(key).split(':'); if (v && tHas(k, Number(g), Number(sl))) tflam[k + ':' + Number(g) + ':' + Number(sl)] = 1; }
  for (const [key, v] of Object.entries(o.tstick && typeof o.tstick === 'object' ? o.tstick : {})) { const [g, sl] = String(key).split(':').map(Number), t = tup.find((y) => y.g === g); if (t && Number.isInteger(sl) && sl >= 0 && sl < (t.t === '32' ? 8 : t.t === '16' ? 6 : 3) && (v === 'R' || v === 'L' || v === 'K')) tstick[g + ':' + sl] = v; }
  const tx = { ...(Object.keys(tdyn).length ? { tdyn } : {}), ...(Object.keys(tflam).length ? { tflam } : {}), ...(Object.keys(tstick).length ? { tstick } : {}) };
  return JSON.stringify({ v: 2, sig, bars, bpm: int(o.bpm, 30, 300) || 80, tracks, stick, dyn, ...(Object.keys(flam).length ? { flam } : {}), marks, repeat, ...(trip.length ? { trip } : {}), ...(tup.length ? { tup, tupn, ...tx } : {}) });
}
// Gitarre: Akkorde, Schlagmuster, Tabs, Capo
function cleanGuitar(o) {
  const chords = (Array.isArray(o.chords) ? o.chords : []).slice(0, 16).map((c) => str(c, 24)).filter(Boolean);
  const sub = o.strum && Number(o.strum.sub) === 16 ? 16 : 8;
  const sbars = int(o.strum && o.strum.bars, 1, 4) || 1;
  const cells = Array.from({ length: sub * sbars }, (_, i) => { const v = o.strum && Array.isArray(o.strum.cells) ? o.strum.cells[i] : ''; return ['D', 'U', 'X'].includes(v) ? v : ''; });
  const tbars = int(o.tab && o.tab.bars, 1, 8) || 1;
  const tsub = o.tab && [24, 32, 48].includes(Number(o.tab.sub)) ? Number(o.tab.sub) : 16; // Tab Raster (ph-v148)
  const seen = new Set();
  const notes = (o.tab && Array.isArray(o.tab.notes) ? o.tab.notes : []).slice(0, 2000).map((x) => (Array.isArray(x) ? x.map((y) => Math.round(Number(y))) : []))
    .filter(([st, step, fret]) => st >= 0 && st <= 5 && step >= 0 && step < tbars * tsub && fret >= 0 && fret <= 24 && !seen.has(st + ':' + step) && seen.add(st + ':' + step));
  // Tonleiter: Grundton 0 bis 11 (C bis H), Art aus der festen Liste in guitar.js, Lage 1 bis 12
  const SCALE_TYPES = ['pent_moll', 'pent_dur', 'blues', 'dur', 'moll', 'harm_moll', 'dorisch', 'mixo', 'phryg', 'lyd', 'chrom'];
  const scale = o.scale && SCALE_TYPES.includes(o.scale.type) ? { root: int(o.scale.root, 0, 11) || 0, type: o.scale.type, pos: int(o.scale.pos, 1, 12) || 1, ...(['e', 'a', '3nps'].includes(o.scale.sys) ? { sys: o.scale.sys } : {}) } : null;
  return JSON.stringify({ kind: 'guitar', v: 1, bpm: int(o.bpm, 30, 300) || 80, capo: int(o.capo, 0, 12) || 0, key: str(o.key, 6), chords,
    strum: { sub, bars: sbars, cells }, tab: { bars: tbars, notes, ...(tsub !== 16 ? { sub: tsub } : {}) }, ...(scale ? { scale } : {}) });
}

// Import alter Stunden aus Otis Notizen: viele Stunden auf einmal, ohne Protokollflut
async function importLessons(s, who, b) {
  const st = await s.first('SELECT id, first_name FROM students WHERE id = ?', String(b.student_id || ''));
  if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
  const list = (Array.isArray(b.lessons) ? b.lessons : []).slice(0, 200);
  const t = now();
  const stmts = [];
  for (const l of list) {
    if (!isDate(l.date)) continue;
    stmts.push(['INSERT INTO lessons (id, student_id, date, minutes, notes_teacher, notes_shared, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [uid(), st.id, l.date, int(l.minutes, 5, 240), str(l.notes_teacher, 6000), str(l.notes_shared, 3000), t]]);
  }
  const n = stmts.length;
  for (const a of (Array.isArray(b.assignments) ? b.assignments : []).slice(0, 20)) {
    const free = str(a.free_text, 300);
    if (free) stmts.push(["INSERT INTO assignments (id, student_id, free_text, target_bpm, minutes_per_day, status, created_at) VALUES (?, ?, ?, ?, ?, 'offen', ?)", [uid(), st.id, free, int(a.target_bpm, 20, 400), int(a.minutes_per_day, 1, 240), t]]);
  }
  if (stmts.length) {
    stmts.push(logRow(who, 'import', 'lessons', st.id, `${n} alte Stunden für ${st.first_name} importiert`));
    await s.batch(stmts);
  }
  return { imported: n, assignments: stmts.length ? stmts.length - 1 - n : 0 };
}

// Notizen zusammenführen: neue Zeilen anhängen, doppelte Zeilen weglassen
export function mergeNotes(a, b) {
  if (!a) return b || null; if (!b) return a;
  const have = new Set(a.split('\n').map((x) => x.trim().toLowerCase()).filter(Boolean));
  const add = b.split('\n').filter((x) => x.trim() && !have.has(x.trim().toLowerCase()));
  return add.length ? a + '\n' + add.join('\n') : a; // nicht kürzen: beide Teile sind schon begrenzt, importierte Notizen dürfen länger sein
}

// Neue Hausaufgaben hinten anhängen: aktuelle Anzeige Reihenfolge festschreiben, dann die neuen in ihrer Reihenfolge dahinter
async function orderAppend(s, studentId, newIds) {
  if (!newIds.length) return [];
  const rows = await s.all("SELECT a.id FROM assignments a LEFT JOIN assignment_order o ON o.assignment_id = a.id WHERE a.student_id = ? AND a.status = 'offen' ORDER BY (o.sort IS NULL) DESC, o.sort, a.created_at DESC", studentId);
  return rows.map((x) => x.id).filter((x) => !newIds.includes(x)).concat(newIds)
    .map((x, i) => ['INSERT INTO assignment_order (assignment_id, sort) VALUES (?, ?) ON CONFLICT(assignment_id) DO UPDATE SET sort = excluded.sort', [x, i]]);
}
// Neue Hausaufgaben anlegen (in der Stunde sofort oder beim Beenden). Schreibt in stmts, liefert neue IDs und übersprungene Titel.
// Ganzer Song nur mit Video (Oti 25.11.): Gitarrenschüler brauchen ein Gitarrenvideo, sonst ein Schlagzeug Video; mit Version genau diese Version.
async function songVideoMissing(s, st, songId, version) {
  const stu = await s.first('SELECT instrument FROM students WHERE id = ?', st.id);
  const ins = (stu && stu.instrument) || 'Schlagzeug', guitarOnly = /^Gitarre$/.test(ins), dual = /Schlagzeug/.test(ins) && /Gitarre/.test(ins);
  const links = await s.all('SELECT l.version, COALESCE(i.instrument, \'drums\') AS instr FROM song_links l LEFT JOIN song_link_instr i ON i.link_id = l.id WHERE l.song_id = ?', songId);
  const fit = links.filter((l) => (guitarOnly ? l.instr === 'guitar' : dual ? true : l.instr !== 'guitar'));
  if (!fit.length) return true;
  const v = String(version || '').trim().toLowerCase();
  return !!v && !guitarOnly && !fit.some((l) => String(l.version || '').trim().toLowerCase() === v);
}
async function newAssignmentStatements(s, st, lessonId, items, closing, t, stmts, opts = {}) {
  const skipped = [];
  // Kleinschreibung in JS, weil SQLite LOWER keine Umlaute kennt
  const openRows = (await s.all("SELECT a.id, a.exercise_id, a.free_text, x.song_id, x.version, ap.part_id FROM assignments a LEFT JOIN assignment_songs x ON x.assignment_id = a.id LEFT JOIN assignment_parts ap ON ap.assignment_id = a.id WHERE a.student_id = ? AND a.status = 'offen'", st.id)).map((r) => ({ ...r, ft: (r.free_text || '').trim().toLowerCase() }));
  // Song Hausaufgaben: gleicher Song in einer anderen Version (Original, Reel, …) ist erlaubt. Bausteine zählen nicht als Song.
  const songKey = (id, v) => id + '|' + String(v || '').trim().toLowerCase();
  const openSongs = new Set(openRows.filter((r) => !closing.has(r.id) && r.song_id && !r.part_id).map((r) => songKey(r.song_id, r.version)));
  const openEx = new Set(openRows.filter((r) => !closing.has(r.id) && r.exercise_id).map((r) => r.exercise_id));
  const openFt = new Set(openRows.filter((r) => !closing.has(r.id) && r.ft).map((r) => r.ft));
  const openParts = new Set(openRows.filter((r) => !closing.has(r.id) && r.part_id).map((r) => r.part_id));
  const newIds = [];
  // Instrument der neuen Hausaufgabe (Schüler mit Schlagzeug und Gitarre): Angabe am Eintrag, sonst Modus der Stunde
  const tagNew = (aid, a) => { const m = normMode(a && a.instrument) || normMode(opts.instrument); if (m) stmts.push(['INSERT INTO assignment_instr (assignment_id, instrument) VALUES (?, ?) ON CONFLICT(assignment_id) DO UPDATE SET instrument = excluded.instrument', [aid, m]]); };
  for (const a of (Array.isArray(items) ? items : []).slice(0, 20)) {
    // Song Baustein: verlinkt (Noten bleiben im Song), Tempo 45 bis Original Tempo
    if (a.part_id) {
      const part = await s.first('SELECT p.id, p.song_id, p.title, sg.title AS song_title, COALESCE((SELECT bpm FROM song_meta WHERE song_id = sg.id), (SELECT MAX(bpm) FROM song_files WHERE song_id = sg.id)) AS song_bpm FROM song_parts p JOIN songs sg ON sg.id = p.song_id WHERE p.id = ?', str(a.part_id, 64));
      if (!part) continue;
      const title = part.song_title + ': ' + part.title;
      if (openParts.has(part.id)) { skipped.push(title); continue; }
      openParts.add(part.id);
      const aid = uid(); newIds.push(aid); tagNew(aid, a);
      stmts.push(['INSERT INTO assignment_songs (assignment_id, song_id, version) VALUES (?, ?, ?)', [aid, part.song_id, str(a.version, 40)]], ['INSERT INTO assignment_parts (assignment_id, part_id) VALUES (?, ?)', [aid, part.id]],
        ['INSERT INTO assignments (id, student_id, lesson_id, exercise_id, free_text, target_bpm, start_bpm, minutes_per_day, due_date, status, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)',
          [aid, st.id, lessonId, title, int(a.target_bpm, 20, 400) || part.song_bpm || null, int(a.start_bpm, 20, 400) || 45, int(a.minutes_per_day, 1, 240) || 10, isDate(a.due_date) ? a.due_date : null, 'offen', t]]);
      continue;
    }
    let exId = str(a.exercise_id, 64);
    if (exId && !(await s.first('SELECT id FROM exercises WHERE id = ?', exId))) exId = null;
    const songId = str(a.song_id, 200);
    const song = songId ? await s.first('SELECT id, title FROM songs WHERE id = ?', songId) : null;
    const free = song ? str((song.title + (a.version ? ' (' + a.version + ')' : '')), 300) : str(a.free_text, 300);
    if (!exId && !free) continue;
    if (song && openSongs.has(songKey(song.id, a.version))) { skipped.push(free); continue; }
    if (song && opts.video && await songVideoMissing(s, st, song.id, a.version)) {
      const msg = free + ': kein Video' + (a.version ? ' in der Version ' + a.version : '') + ', erst im Song ein Video anhängen';
      if (opts.video === 'throw') throw new HttpError(400, msg);
      skipped.push(msg); continue;
    }
    if (song) { openSongs.add(songKey(song.id, a.version)); exId = null; }
    // Keine doppelte Hausaufgabe: gleiche Übung oder gleicher Text ist schon offen
    const ft = (free || '').trim().toLowerCase();
    if (!a.notation && !song && ((exId && openEx.has(exId)) || (!exId && ft && openFt.has(ft)))) { skipped.push(free || exId); continue; }
    if (exId) openEx.add(exId); if (ft) openFt.add(ft);
    // Beat direkt in der Stunde geschrieben: eigene Übung mit Noten anlegen (Bibliothek nur auf Wunsch)
    const beat = !exId && a.notation ? cleanNotation(a.notation) : null;
    if (beat) {
      if (a.save_library) await assertFreeTitle(s, (free || 'Beat').slice(0, 120));
      exId = uid();
      stmts.push(['INSERT INTO exercises (id, title, category, source_type, target_bpm, notation, archived, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [exId, (free || 'Beat').slice(0, 120), a.save_library ? (JSON.parse(beat).kind === 'guitar' ? 'Gitarre' : 'Eigene Beats') : 'Hausaufgaben', 'noten', int(a.target_bpm, 20, 400), beat, a.save_library ? 0 : 1, t]]);
    }
    const link = cleanUrl(a.url);
    if (!exId && link) {
      exId = uid();
      stmts.push(['INSERT INTO exercises (id, title, category, source_type, url, archived, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)', [exId, free.slice(0, 120), 'Hausaufgaben', sourceFor(link), link, t]]);
    }
    const aid = uid(); newIds.push(aid); tagNew(aid, a);
    if (song) stmts.push(['INSERT INTO assignment_songs (assignment_id, song_id, version) VALUES (?, ?, ?)', [aid, song.id, str(a.version, 40)]]);
    stmts.push(['INSERT INTO assignments (id, student_id, lesson_id, exercise_id, free_text, target_bpm, start_bpm, minutes_per_day, due_date, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [aid, st.id, lessonId, exId, free, int(a.target_bpm, 20, 400), song ? null : int(a.start_bpm, 20, 400), int(a.minutes_per_day, 1, 240), isDate(a.due_date) ? a.due_date : null, 'offen', t]]);
  }
  return { newIds, skipped };
}
async function finishLesson(s, who, b) {
  const st = await s.first('SELECT id, first_name FROM students WHERE id = ?', b.student_id);
  if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
  const date = isDate(b.date) ? b.date : berlinNow().date;
  const t = now();
  // Gibt es am selben Tag schon eine Stunde, wird sie ergänzt statt doppelt angelegt
  const same = await s.first('SELECT id, minutes, notes_teacher, notes_shared FROM lessons WHERE student_id = ? AND date = ? ORDER BY created_at DESC LIMIT 1', st.id, date);
  const lessonId = same ? same.id : uid();
  const stmts = [same
    ? ['UPDATE lessons SET minutes = ?, notes_teacher = ?, notes_shared = ? WHERE id = ?', [Math.max(same.minutes || 0, int(b.minutes, 5, 240) || 0) || null, mergeNotes(same.notes_teacher, str(b.notes_teacher, 3000)), mergeNotes(same.notes_shared, str(b.notes_shared, 3000)), same.id]]
    : ['INSERT INTO lessons (id, student_id, date, minutes, notes_teacher, notes_shared, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [lessonId, st.id, date, int(b.minutes, 5, 240), str(b.notes_teacher, 3000), str(b.notes_shared, 3000), t]]];
  const closing = new Set((Array.isArray(b.close_assignments) ? b.close_assignments : []).map(String));
  const { newIds, skipped } = await newAssignmentStatements(s, st, lessonId, b.new_assignments, closing, t, stmts, { video: 'skip', instrument: b.mode });
  // In der Stunde sofort gespeicherte Hausaufgaben dieser Stunde zuordnen
  for (const id of (Array.isArray(b.attach_assignments) ? b.attach_assignments : []).slice(0, 50)) stmts.push(['UPDATE assignments SET lesson_id = ? WHERE id = ? AND student_id = ? AND lesson_id IS NULL', [lessonId, String(id), st.id]]);
  for (const id of (Array.isArray(b.close_assignments) ? b.close_assignments : []).slice(0, 50)) {
    stmts.push(["UPDATE assignments SET status = 'erledigt', done_at = COALESCE(done_at, ?) WHERE id = ? AND student_id = ?", [t, String(id), st.id]]);
  }
  for (const id of (Array.isArray(b.goals_reached) ? b.goals_reached : []).slice(0, 50)) {
    stmts.push(["UPDATE goals SET status = 'erreicht', reached_at = ? WHERE id = ? AND student_id = ?", [t, String(id), st.id]]);
  }
  for (const g of (Array.isArray(b.new_goals) ? b.new_goals : []).slice(0, 10)) {
    const title = str(g.title || g, 160);
    if (title) stmts.push(['INSERT INTO goals (id, student_id, title, status, created_at) VALUES (?, ?, ?, ?, ?)', [uid(), st.id, title, 'offen', t]]);
  }
  stmts.push(['UPDATE lesson_windows SET until = ? WHERE student_id = ? AND until > ?', [t, st.id, t]]);
  stmts.push(logRow(who, 'lesson', 'lessons', lessonId, `Stunde mit ${st.first_name}${same ? ' (ergänzt)' : ''}`));
  await s.batch(stmts);
  const ord = await orderAppend(s, st.id, newIds); if (ord.length) await s.batch(ord);
  // Abschlusslied in der Stunde abgehakt: im Weg geht es weiter (ph-v145)
  if ((b.close_assignments || []).length) { const p = await s.first('SELECT course FROM student_course_path WHERE student_id = ?', st.id); if (p) await advancePath(s, who, st.id, p.course); }
  return { id: lessonId, merged: !!same, skipped };
}

// ---------- Aufräumen (täglich) ----------
// Wiederholungshausaufgaben (ph-v141, Otis Wunsch): ein abgeschlossener Song kommt 6 Wochen nach dem Abschluss als Wiederholung,
// danach alle 3 Monate nach der letzten Wiederholung. Höchstens eine offene Wiederholung pro Schüler, die am längsten fällige zuerst.
// Nicht, wenn der Song schon offen ist. Läuft täglich im Cron und ist im Test direkt aufrufbar.
export const REVIEW_FIRST_DAYS = 42, REVIEW_NEXT_DAYS = 91;
export async function scheduleReviews(env, nowMs = Date.now()) {
  const s = store(env), t = new Date(nowMs).toISOString(); let created = 0;
  const studs = await s.all("SELECT id FROM students WHERE status = 'aktiv'");
  for (const st of studs) {
    if ((await s.first("SELECT COUNT(*) AS n FROM assignments a JOIN assignment_review r ON r.assignment_id = a.id WHERE a.student_id = ? AND a.status = 'offen'", st.id)).n) continue;
    const rows = await s.all(`SELECT x.song_id, x.version, a.target_bpm, a.minutes_per_day, a.done_at, a.status, (r.assignment_id IS NOT NULL) AS is_review
      FROM assignments a JOIN assignment_songs x ON x.assignment_id = a.id LEFT JOIN assignment_parts ap ON ap.assignment_id = a.id LEFT JOIN assignment_review r ON r.assignment_id = a.id
      WHERE a.student_id = ? AND ap.part_id IS NULL`, st.id);
    const by = new Map();
    for (const r of rows) {
      const e = by.get(r.song_id) || { song_id: r.song_id, open: false, done: null, review: null, src: null };
      if (r.status === 'offen') e.open = true;
      if (r.status === 'erledigt' && r.done_at) {
        if (r.is_review) { if (!e.review || r.done_at > e.review) e.review = r.done_at; }
        else if (!e.done || r.done_at > e.done) { e.done = r.done_at; e.src = r; }
      }
      by.set(r.song_id, e);
    }
    let best = null;
    for (const e of by.values()) {
      if (e.open || !e.done) continue;
      const due = e.review && e.review > e.done ? Date.parse(e.review) + REVIEW_NEXT_DAYS * DAY : Date.parse(e.done) + REVIEW_FIRST_DAYS * DAY;
      if (due <= nowMs && (!best || due < best.due)) best = { ...e, due };
    }
    if (!best) continue;
    const song = await s.first('SELECT id, title FROM songs WHERE id = ?', best.song_id);
    if (!song) continue;
    const aid = uid(), v = best.src.version;
    await s.batch([
      ['INSERT INTO assignments (id, student_id, lesson_id, exercise_id, free_text, target_bpm, start_bpm, minutes_per_day, due_date, status, created_at) VALUES (?, ?, NULL, NULL, ?, ?, NULL, ?, NULL, ?, ?)',
        [aid, st.id, str(song.title + (v ? ' (' + v + ')' : ''), 300), best.src.target_bpm, best.src.minutes_per_day, 'offen', t]],
      ['INSERT INTO assignment_songs (assignment_id, song_id, version) VALUES (?, ?, ?)', [aid, song.id, v]],
      ['INSERT INTO assignment_review (assignment_id, song_id, created_at) VALUES (?, ?, ?)', [aid, song.id, t]],
    ]);
    created++;
  }
  return created;
}

export async function cleanup(env) {
  const s = store(env);
  const yearAgo = new Date(Date.now() - 365 * DAY).toISOString();
  const old = await s.all("SELECT id FROM students WHERE status = 'archiviert' AND archived_at < ?", yearAgo);
  for (const r of old) await s.batch(deleteStudentStatements(r.id));
  await s.run('DELETE FROM devices WHERE expires_at < ?', now());
  await s.run('DELETE FROM lesson_windows WHERE until < ?', new Date(Date.now() - 30 * DAY).toISOString());
  await s.run('DELETE FROM attempts WHERE at < ?', new Date(Date.now() - DAY).toISOString());
  await s.run('DELETE FROM log WHERE at < ?', new Date(Date.now() - 2 * 365 * DAY).toISOString());
  return { deletedStudents: old.length };
}

// ---------- Router ----------
async function route(env, req, path, body) {
  const s = store(env);
  const ip = req.headers.get('CF-Connecting-IP') || 'local';
  if (path === '/api/ping') return { ok: true, version: 1 };
  if (path === '/api/login') return login(env, s, body, ip);

  const who = await authenticate(env, s, req);
  const own = who.role === 'student' || who.role === 'parent';

  if (path === '/api/logout') { await s.run('DELETE FROM devices WHERE id = ?', who.deviceId); return { ok: true }; }

  if (path === '/api/home') {
    if (own) return studentView(s, who.studentId, who.role, body.mode);
    return { role: 'teacher', ...(await teacherOverview(s)) };
  }
  if (path === '/api/songs') return songsHome(s, who);
  if (path === '/api/course') {
    // Sechs Kurse: Schlagzeug (drums), Gitarre (guitar), Indie Gitarre (indie, seit 25.11.2026), Funk Gitarre (funk, seit 26.11.2026), Brewster, Worship E Gitarre (worship, seit 07.12.2026). Ohne Angabe nach Instrument des Schülers.
    const sid = who.role === 'teacher' ? (str(body.student_id, 64) || null) : who.studentId;
    let course = COURSES.includes(body.course) ? body.course : null;
    const path = sid ? await s.first('SELECT course FROM student_course_path WHERE student_id = ?', sid) : null;
    // Schlagzeug und Gitarre (07.12.2026): der gewählte Modus entscheidet die Kursfamilie
    const stI = sid ? await s.first('SELECT instrument FROM students WHERE id = ?', sid) : null;
    const dm = stI && isDualInstr(stI.instrument) ? normMode(body.mode) : null;
    if (!course && path && COURSES.includes(path.course) && (!dm || courseInstr(path.course) === dm)) course = path.course;
    if (!course && sid) {
      course = stI && (/^Gitarre$/.test(stI.instrument || '') || dm === 'guitar') ? 'guitar' : 'drums';
      // Gitarrenschüler ohne Lektionen im Gitarren Kurs starten im Zusatzkurs mit den meisten Lektionen (Indie oder Funk, z. B. Otis eigenes Profil)
      if (course === 'guitar') {
        const r = await s.first(`SELECT SUM(cl.course = 'indie') AS i, SUM(cl.course = 'funk') AS f, SUM(cl.course = 'brewster') AS b, SUM(cl.course = 'worship') AS w, SUM(cl.course = 'guitar') AS g FROM student_lessons sl JOIN course_lessons cl ON cl.id = sl.lesson_id WHERE sl.student_id = ?`, sid);
        if (r && !r.g && (r.i || r.f || r.b || r.w)) course = [['indie', r.i || 0], ['funk', r.f || 0], ['brewster', r.b || 0], ['worship', r.w || 0]].sort((x, y) => y[1] - x[1])[0][0];
      }
    }
    return { ...(await courseData(s, course || 'drums', sid, who.role === 'teacher')), path: path ? path.course : null };
  }
  // Songform Spiel (23.11.2026): alle Song Bausteine mit Noten auf einmal, nur lesen, für jede angemeldete Rolle (wie /api/song)
  if (path === '/api/game/parts') {
    const rows = await s.all(`SELECT sg.title AS song, COALESCE(m.bpm, (SELECT MAX(bpm) FROM song_files WHERE song_id = sg.id)) AS bpm, p.title, n.notation
      FROM song_parts p JOIN song_part_notation n ON n.part_id = p.id JOIN songs sg ON sg.id = p.song_id LEFT JOIN song_meta m ON m.song_id = sg.id
      WHERE n.notation IS NOT NULL ORDER BY sg.title, p.sort, p.created_at LIMIT 400`);
    return { parts: rows };
  }
  if (path === '/api/song') {
    if (own) { const ok = await trialSongs(s, who.studentId); if (ok && !ok.has(String(body.id || ''))) throw new HttpError(404, 'Song nicht gefunden.'); }
    const d = await songDetail(s, body.id, who.role === 'teacher'); if (!d) throw new HttpError(404, 'Song nicht gefunden.');
    if (who.role === 'teacher') {
      d.editors = await s.all('SELECT st.id, st.first_name FROM song_editors e JOIN students st ON st.id = e.student_id WHERE e.song_id = ? ORDER BY st.first_name', d.song.id);
      d.part_changes = await s.all(`SELECT h.part_id, COUNT(*) AS n, MAX(h.at) AS at FROM song_part_history h WHERE h.song_id = ? AND h.action = 'update' GROUP BY h.part_id`, d.song.id);
    } else d.can_edit = who.role === 'student' && await canEditSong(s, who.studentId, d.song.id);
    return d;
  }
  if (path === '/api/my/song') {
    if (who.role !== 'student') throw new HttpError(403, 'Nur Schüler haben eine eigene Setlist.');
    const sid = String(body.song_id || '');
    if (!(await s.first('SELECT id FROM songs WHERE id = ?', sid))) throw new HttpError(404, 'Song nicht gefunden.');
    if (body.on) await s.run('INSERT OR IGNORE INTO student_songs (student_id, song_id, added_at) VALUES (?, ?, ?)', who.studentId, sid, now());
    else await s.run('DELETE FROM student_songs WHERE student_id = ? AND song_id = ?', who.studentId, sid);
    return { ok: true };
  }
  if (path === '/api/my/setlist') {
    if (who.role !== 'student') throw new HttpError(403, 'Nur Schüler beantworten die Setlist Frage.');
    if (!(await s.first('SELECT 1 AS w FROM worship_students WHERE student_id = ?', who.studentId))) throw new HttpError(403, 'Nur für Lobpreis Schüler.');
    const wk = String(body.weekend || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(wk)) throw new HttpError(400, 'Wochenende fehlt.');
    if (!(await setlistAnswer(s, who.studentId, wk, String(body.answer || '')))) throw new HttpError(400, 'Antwort ungültig.');
    return { ok: true };
  }
  if (path.startsWith('/api/my/push/')) {
    // Übe Erinnerungen (23.11.2026): nur der Schüler selbst, unter 16 nur mit Einwilligung der Eltern
    if (who.role !== 'student') throw new HttpError(403, 'Nur Schüler schalten Erinnerungen ein.');
    if (path === '/api/my/push/key') return { publicKey: (await vapidKeys(s)).publicKey };
    if (path === '/api/my/push/unsubscribe') { await s.run('DELETE FROM student_push_subs WHERE endpoint = ? AND student_id = ?', String(body.endpoint || ''), who.studentId); return { ok: true }; }
    if (path === '/api/my/push/prefs') {
      const p = cleanPrefs(body); if (!p.days.length) throw new HttpError(400, 'Wähle mindestens einen Tag.');
      await s.run('INSERT INTO student_push_prefs (student_id, days, hour) VALUES (?, ?, ?) ON CONFLICT(student_id) DO UPDATE SET days = excluded.days, hour = excluded.hour', who.studentId, JSON.stringify(p.days), p.hour);
      return { ok: true, prefs: p };
    }
    if (path === '/api/my/push/subscribe') {
      const st = await s.first('SELECT is_minor FROM students WHERE id = ?', who.studentId);
      if (st && st.is_minor && !(await s.first("SELECT 1 AS x FROM consents WHERE student_id = ? AND kind = 'app'", who.studentId))) throw new HttpError(403, 'Deine Eltern müssen zuerst über ihren Link zustimmen.');
      const ep = typeof body.endpoint === 'string' && body.endpoint.length <= 1000 ? body.endpoint : '', k = body.keys || {};
      if (!ep || !/^https:\/\//.test(ep) || typeof k.p256dh !== 'string' || typeof k.auth !== 'string' || k.p256dh.length > 200 || k.auth.length > 100) throw new HttpError(400, 'Ungültiges Abo.');
      await s.batch([['INSERT INTO student_push_subs (id, student_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET student_id = excluded.student_id, p256dh = excluded.p256dh, auth = excluded.auth, fails = 0', [uid(), who.studentId, ep, k.p256dh, k.auth, now()]],
        ['INSERT OR IGNORE INTO student_push_prefs (student_id, days, hour) VALUES (?, ?, ?)', [who.studentId, JSON.stringify(DEFAULT_PREFS.days), DEFAULT_PREFS.hour]]]);
      return { ok: true };
    }
    throw new HttpError(404, 'Unbekannt.');
  }
  if (path === '/api/my/changes') {
    // Akkordwechsel Trainer: Ergebnis einer Minute speichern
    if (who.role !== 'student') throw new HttpError(403, 'Nur Schüler tragen Akkordwechsel ein.');
    const chords = str(body.chords, 40), count = int(body.count, 0, 300);
    if (!chords || count == null) throw new HttpError(400, 'Akkorde und Anzahl fehlen.');
    await s.batch([['INSERT INTO chord_changes (id, student_id, chords, count, created_at) VALUES (?, ?, ?, ?, ?)', [uid(), who.studentId, chords, count, now()]]]);
    return { ok: true };
  }
  if (path === '/api/my/game') {
    // Lernspiele melden den Fortschritt, damit Oti ihn in der Schülerakte sieht
    if (who.role !== 'student') return { ok: false };
    const game = ['noten', 'werte', 'hoeren', 'takt', 'form'].includes(body.game) ? body.game : null; if (!game) throw new HttpError(400, 'Unbekanntes Spiel.');
    // Spielzeit dazuzählen (höchstens 10 Minuten pro Meldung, 4 Stunden pro Tag und Spiel)
    if (body.add_seconds != null) {
      const add = int(body.add_seconds, 1, 600), day = isDate(body.local_date) ? body.local_date : null;
      if (!add || !day) throw new HttpError(400, 'Ungültige Spielzeit.');
      await s.run('INSERT INTO game_time (student_id, local_date, game, seconds) VALUES (?, ?, ?, ?) ON CONFLICT(student_id, local_date, game) DO UPDATE SET seconds = MIN(game_time.seconds + excluded.seconds, 14400)', who.studentId, day, game, add);
      return { ok: true };
    }
    const total = int(body.total, 1, 20) || 7;
    const done = [...new Set((Array.isArray(body.done) ? body.done : []).map(Number).filter((x) => Number.isInteger(x) && x >= 1 && x <= total))].sort((a, b) => a - b);
    const cert = isDate(body.cert) ? body.cert : null;
    await s.run('INSERT INTO game_progress (student_id, game, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(student_id, game) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at', who.studentId, game, JSON.stringify({ done, total, cert }), now());
    return { ok: true };
  }
  if (path === '/api/my/beat/save' || path === '/api/my/beat/delete') {
    // Schüler schreiben eigene Beats oder Bausteine (optional zu einem Song). Nur der Schüler selbst und Oti sehen sie.
    if (who.role !== 'student') throw new HttpError(403, 'Nur Schüler schreiben eigene Beats.');
    if (path === '/api/my/beat/delete') { await s.batch([['DELETE FROM student_beat_official WHERE beat_id IN (SELECT id FROM student_beats WHERE id = ? AND student_id = ?)', [String(body.id || ''), who.studentId]], ['DELETE FROM student_beats WHERE id = ? AND student_id = ?', [String(body.id || ''), who.studentId]]]); return { ok: true }; }
    const title = str(body.title, 80); if (!title) throw new HttpError(400, 'Gib deinem Beat einen Namen.');
    const nt = cleanNotation(body.notation); const no = nt && JSON.parse(nt); if (!no || no.kind || !Object.values(no.tracks).some((t) => t.length)) throw new HttpError(400, 'Schreib zuerst ein paar Noten.');
    const songId = body.song_id ? String(body.song_id) : null;
    if (songId && !(await s.first('SELECT id FROM songs WHERE id = ?', songId))) throw new HttpError(404, 'Song nicht gefunden.');
    const t = now();
    if (body.id) {
      const b = await s.first('SELECT id FROM student_beats WHERE id = ? AND student_id = ?', String(body.id), who.studentId);
      if (!b) throw new HttpError(404, 'Beat nicht gefunden.');
      await s.run('UPDATE student_beats SET title = ?, song_id = ?, notation = ?, updated_at = ? WHERE id = ?', title, songId, nt, t, b.id);
      return { id: b.id };
    }
    const n = (await s.first('SELECT COUNT(*) AS n FROM student_beats WHERE student_id = ?', who.studentId)).n;
    if (n >= 100) throw new HttpError(400, 'Du hast schon 100 Beats. Lösch erst einen alten.');
    const id = uid(); await s.run('INSERT INTO student_beats (id, student_id, song_id, title, notation, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, who.studentId, songId, title, nt, t, t);
    // Nur neue Vorschläge melden, Bearbeitungen nicht (die stehen in "Neu seit deinem letzten Besuch").
    const sg = songId ? await s.first('SELECT title FROM songs WHERE id = ?', songId) : null;
    await notifyTeacher(s, who.studentId, 'Neuer Beat Vorschlag: ' + title + (sg ? ' (Baustein zu ' + sg.title + ')' : ''));
    return { id };
  }
  if (path === '/api/my/song/part/save' || path === '/api/my/song/part/update') {
    // Freigabe (Oti 02.12.2026): Schüler mit Freigabe bearbeiten Bausteine des Songs und fügen neue hinzu. Löschen, Reihenfolge, Videos und Versionen bleiben bei Oti.
    if (who.role !== 'student') throw new HttpError(403, 'Nur Schüler mit Freigabe.');
    const title = str(body.title, 120); if (!title) throw new HttpError(400, 'Titel fehlt.');
    const nt = cleanNotation(body.notation), t = now();
    if (path === '/api/my/song/part/save') {
      const song = await s.first('SELECT id, title FROM songs WHERE id = ?', String(body.song_id || ''));
      if (!song) throw new HttpError(404, 'Song nicht gefunden.');
      if (!(await canEditSong(s, who.studentId, song.id))) throw new HttpError(403, 'Für diesen Song hast du keine Freigabe.');
      if (!nt) throw new HttpError(400, 'Schreib zuerst ein paar Noten.');
      const n = (await s.first('SELECT COUNT(*) AS n, COALESCE(MAX(sort) + 1, 0) AS next FROM song_parts WHERE song_id = ?', song.id));
      if (n.n >= 60) throw new HttpError(400, 'Dieser Song hat schon 60 Bausteine.');
      const ver = str(body.version, 40), vers = ver ? await songVersionList(s, song.id) : [];
      const id = uid();
      const ops = [['INSERT INTO song_parts (id, song_id, title, url, notes, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, song.id, title, null, str(body.notes, 500), n.next, t]],
        ['INSERT INTO song_part_notation (part_id, notation) VALUES (?, ?)', [id, nt]],
        ['INSERT INTO song_part_history (id, part_id, song_id, action, student_id, at) VALUES (?, ?, ?, ?, ?, ?)', [uid(), id, song.id, 'create', who.studentId, t]],
        logRow(who, 'create', 'song_parts', id, 'Schüler Baustein: ' + title)];
      if (ver && vers.includes(ver)) ops.push(['INSERT INTO song_part_version (part_id, version) VALUES (?, ?)', [id, ver]]);
      await s.batch(ops);
      await notifyTeacher(s, who.studentId, 'Neuer Baustein in ' + song.title + ': ' + title);
      return { id };
    }
    const p = await s.first('SELECT p.id, p.song_id, p.title, p.url, p.notes, n.notation, v.version, sg.title AS song FROM song_parts p JOIN songs sg ON sg.id = p.song_id LEFT JOIN song_part_notation n ON n.part_id = p.id LEFT JOIN song_part_version v ON v.part_id = p.id WHERE p.id = ?', String(body.id || ''));
    if (!p) throw new HttpError(404, 'Baustein nicht gefunden.');
    if (!(await canEditSong(s, who.studentId, p.song_id))) throw new HttpError(403, 'Für diesen Song hast du keine Freigabe.');
    // Alter Stand zuerst in den Verlauf, damit Oti mit einem Klick zurück kann. Noten leeren zählt als Löschen und ist nicht erlaubt.
    const ops = [['INSERT INTO song_part_history (id, part_id, song_id, action, student_id, title, url, notes, notation, version, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [uid(), p.id, p.song_id, 'update', who.studentId, p.title, p.url, p.notes, p.notation, p.version, t]],
      ['UPDATE song_parts SET title = ?, notes = ? WHERE id = ?', [title, str(body.notes, 500), p.id]]];
    if (nt) ops.push(['INSERT INTO song_part_notation (part_id, notation) VALUES (?, ?) ON CONFLICT(part_id) DO UPDATE SET notation = excluded.notation', [p.id, nt]]);
    ops.push(...pruneHistory(p.id), logRow(who, 'update', 'song_parts', p.id, 'Schüler Änderung: ' + title));
    await s.batch(ops);
    await notifyTeacher(s, who.studentId, 'Baustein geändert in ' + p.song + ': ' + title);
    return { ok: true };
  }
  if (path === '/api/goal/add' || path === '/api/goal/toggle') {
    if (who.role !== 'student') throw new HttpError(403, 'Nur Schüler tragen eigene Ziele ein.');
    const st = await s.first('SELECT birth_year FROM students WHERE id = ?', who.studentId);
    if (!st || !canSetGoals(st)) throw new HttpError(403, 'Kein Zugriff.');
    if (path === '/api/goal/add') {
      const title = str(body.title, 160); if (!title) throw new HttpError(400, 'Ziel fehlt.');
      const n = (await s.first("SELECT COUNT(*) AS n FROM goals WHERE student_id = ? AND status = 'offen'", who.studentId)).n;
      if (n >= 20) throw new HttpError(400, 'Höchstens 20 offene Ziele.');
      const id = uid();
      await s.batch([['INSERT INTO goals (id, student_id, title, status, created_at) VALUES (?, ?, ?, ?, ?)', [id, who.studentId, title, 'offen', now()]], logRow(who, 'create', 'goals', id, 'Eigenes Ziel: ' + title)]);
      await notifyTeacher(s, who.studentId, 'Neues Ziel: ' + title);
      return { id };
    }
    const g = await s.first('SELECT id, status FROM goals WHERE id = ? AND student_id = ?', String(body.id || ''), who.studentId);
    if (!g) throw new HttpError(404, 'Ziel nicht gefunden.');
    const done = g.status !== 'erreicht';
    await s.run('UPDATE goals SET status = ?, reached_at = ? WHERE id = ?', done ? 'erreicht' : 'offen', done ? now() : null, g.id);
    return { ok: true, status: done ? 'erreicht' : 'offen' };
  }
  if (path === '/api/lesson/live') {
    if (!own) throw new HttpError(403, 'Kein Zugriff.');
    return { until: await lessonLive(s, who.studentId) };
  }
  if (path === '/api/session/add') {
    if (who.role !== 'student') throw new HttpError(403, 'Nur Schüler können Übezeit eintragen.');
    return addSession(s, who, body);
  }
  if (path === '/api/assignment/toggle') {
    if (who.role !== 'student') throw new HttpError(403, 'Nur Schüler können Hausaufgaben abhaken.');
    const a = await s.first('SELECT id, status FROM assignments WHERE id = ? AND student_id = ?', String(body.id || ''), who.studentId);
    if (!a) throw new HttpError(403, 'Diese Hausaufgabe gehört nicht zu dir.');
    // Der Schüler hakt nur für sich ab; schließen kann die Hausaufgabe nur der Lehrer
    const done = !!body.done;
    await s.batch([
      done ? ['INSERT OR REPLACE INTO assignment_checks (assignment_id, student_done_at) VALUES (?, ?)', [a.id, now()]] : ['DELETE FROM assignment_checks WHERE assignment_id = ?', [a.id]],
      logRow(who, done ? 'done' : 'undone', 'assignments', a.id, done ? 'Schüler hat abgehakt' : 'Schüler Haken entfernt'),
    ]);
    return { ok: true, student_done: done };
  }
  if (path === '/api/consent') {
    let viaTrial = false;
    if (who.role !== 'parent') {
      const st = await s.first('SELECT is_minor FROM students WHERE id = ?', who.studentId || '');
      // Testzugang (Otis Wunsch 22.12.2026): ein Elternteil stimmt direkt im Schülerlink zu, ohne eigenen Elternlink
      viaTrial = who.role === 'student' && !!st && !!st.is_minor && body.parent === true && !!(await s.first('SELECT 1 AS t FROM trial_students WHERE student_id = ?', who.studentId));
      if (who.role !== 'student' || !st || (st.is_minor && !viaTrial)) throw new HttpError(403, 'Bei Schülern unter 16 stimmen die Eltern zu.');
    }
    if (body.version !== CONSENT_VERSION) throw new HttpError(400, 'Bitte die Seite neu laden, der Text hat sich geändert.');
    const id = uid();
    await s.batch([
      ["INSERT INTO consents (id, student_id, access_id, kind, version_text, given_at) VALUES (?, ?, ?, 'app', ?, ?)", [id, who.studentId, who.accessId, CONSENT_VERSION + (viaTrial ? ' · als Elternteil im Testzugang bestätigt' : ''), now()]],
      logRow(who, 'consent', 'consents', id, 'Einwilligung gegeben'),
    ]);
    return { ok: true };
  }

  // ab hier nur Lehrer
  if (who.role !== 'teacher') throw new HttpError(403, 'Kein Zugriff.');
  switch (path) {
    case '/api/t/student': return teacherStudent(s, String(body.id || ''), body.mode);
    case '/api/t/songs/sync': return syncSongs(env);
    case '/api/t/cancel': {
      const st = await s.first('SELECT id, first_name FROM students WHERE id = ?', String(body.student_id || ''));
      if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
      const date = isDate(body.date) ? body.date : new Date().toISOString().slice(0, 10);
      if (body.undo) { await s.run('DELETE FROM cancellations WHERE student_id = ? AND date = ?', st.id, date); return { ok: true }; }
      const kind = ['schueler', 'kurzfristig', 'lehrer'].includes(body.kind) ? body.kind : 'schueler';
      const id = uid();
      await s.batch([
        ['INSERT INTO cancellations (id, student_id, date, kind, note, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(student_id, date) DO UPDATE SET kind = excluded.kind, note = excluded.note', [id, st.id, date, kind, str(body.note, 300), now()]],
        logRow(who, 'cancel', 'cancellations', id, `${st.first_name}: abgesagt (${kind})`),
      ]);
      return { ok: true };
    }
    case '/api/t/song/create': {
      // Song aus dem Unterricht, der nicht im Lobpreis Ordner liegt
      const title = str(body.title, 160); if (!title) throw new HttpError(400, 'Titel fehlt.');
      const id = 'unterricht:' + slug(title);
      await s.batch([["INSERT INTO songs (id, title, lang, updated_at) VALUES (?, ?, 'unterricht', ?) ON CONFLICT(id) DO NOTHING", [id, title, now()]], ['DELETE FROM song_hidden WHERE song_id = ?', [id]]]);
      return { id };
    }
    case '/api/t/song/rename': {
      const sg = await s.first('SELECT id FROM songs WHERE id = ?', String(body.id || ''));
      if (!sg) throw new HttpError(404, 'Song nicht gefunden.');
      const title = str(body.title, 160); if (!title) throw new HttpError(400, 'Titel fehlt.');
      const clash = (await s.all('SELECT id, title FROM songs WHERE id != ? AND id NOT IN (SELECT song_id FROM song_hidden)', sg.id)).find((x) => slug(x.title) === slug(title));
      if (clash) throw new HttpError(409, `Es gibt schon einen Song "${clash.title}".`);
      await s.run('UPDATE songs SET title = ? WHERE id = ?', title, sg.id);
      return { ok: true };
    }
    case '/api/t/song/level': {
      // Songlevel setzen oder entfernen (level leer). Bulk: items [{song_id, level}]
      const items = Array.isArray(body.items) ? body.items.slice(0, 600) : [{ song_id: body.song_id, level: body.level }];
      const ops = [];
      for (const it of items) {
        const id = String((it && it.song_id) || ''), lv = String((it && it.level) || '').trim().toLowerCase();
        if (!id) continue;
        if (!lv) { ops.push(['DELETE FROM song_level WHERE song_id = ?', [id]]); continue; }
        if (!LEVELS.includes(lv)) throw new HttpError(400, 'Level unbekannt: ' + lv);
        ops.push(['INSERT INTO song_level (song_id, level, updated_at) VALUES (?, ?, ?) ON CONFLICT(song_id) DO UPDATE SET level = excluded.level, updated_at = excluded.updated_at', [id, lv, now()]]);
      }
      if (ops.length) await s.batch(ops);
      return { ok: true, n: ops.length };
    }
    case '/api/t/student/assess': {
      // Einstufung speichern: Level (von Oti), Songs die er kann, Lektionen fertig (kann er) und offen (Lücken)
      const st = await s.first('SELECT id, first_name FROM students WHERE id = ?', String(body.student_id || ''));
      if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
      const lv = String(body.level || '').trim().toLowerCase();
      if (!LEVELS.includes(lv)) throw new HttpError(400, 'Level fehlt.');
      const t = now(), ops = [
        ['INSERT INTO student_level (student_id, level, set_at) VALUES (?, ?, ?) ON CONFLICT(student_id) DO UPDATE SET level = excluded.level, set_at = excluded.set_at', [st.id, lv, t]],
        ['INSERT INTO student_assessment (student_id, at) VALUES (?, ?) ON CONFLICT(student_id) DO UPDATE SET at = excluded.at', [st.id, t]],
        ['DELETE FROM student_known_songs WHERE student_id = ?', [st.id]],
      ];
      for (const k of (Array.isArray(body.songs) ? body.songs : []).slice(0, 300)) {
        const sid = String((k && k.song_id) || ''), v = k && k.version === 'Easy' ? 'Easy' : 'Original';
        if (sid) ops.push(['INSERT OR REPLACE INTO student_known_songs (student_id, song_id, version, at) VALUES (?, ?, ?, ?)', [st.id, sid, v, t]]);
      }
      const ids = new Set((await s.all('SELECT id FROM course_lessons')).map((r) => r.id));
      for (const [status, list] of [['fertig', body.lessons_done], ['offen', body.lessons_gap]]) for (const lid of (Array.isArray(list) ? list : []).slice(0, 300).map(String)) {
        if (!ids.has(lid)) continue;
        ops.push([`INSERT INTO student_lessons (student_id, lesson_id, status, assigned_at, done_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(student_id, lesson_id) DO UPDATE SET status = excluded.status, done_at = excluded.done_at`, [st.id, lid, status, t, status === 'fertig' ? t : null]]);
      }
      ops.push(logRow(who, 'update', 'students', st.id, `${st.first_name}: Einstufung Level ${lv}`));
      await s.batch(ops);
      return { ok: true, level: lv };
    }
    case '/api/t/student/level': {
      // Schülerlevel von Oti setzen (überschreibt das automatische) oder zurück auf automatisch (level leer)
      const st = await s.first('SELECT id, first_name FROM students WHERE id = ?', String(body.student_id || ''));
      if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
      const lv = String(body.level || '').trim().toLowerCase();
      if (!lv) { await s.run('DELETE FROM student_level WHERE student_id = ?', st.id); return { ok: true, level: null }; }
      if (!LEVELS.includes(lv)) throw new HttpError(400, 'Level unbekannt.');
      await s.batch([['INSERT INTO student_level (student_id, level, set_at) VALUES (?, ?, ?) ON CONFLICT(student_id) DO UPDATE SET level = excluded.level, set_at = excluded.set_at', [st.id, lv, now()]], logRow(who, 'update', 'students', st.id, `${st.first_name}: Level ${lv}`)]);
      return { ok: true, level: lv };
    }
    case '/api/t/song/merge': {
      // Übersetzung zusammenführen (Oti 25.11.): alles vom Song "from" an "into" hängen, "from" ausblenden, "into" optional umbenennen.
      // Drive Dateien (song_files) bleiben beim alten Song, der Abgleich ordnet sie nach Dateinamen zu.
      const from = await s.first('SELECT id, title FROM songs WHERE id = ?', String(body.from_id || ''));
      const into = await s.first('SELECT id, title FROM songs WHERE id = ?', String(body.into_id || ''));
      if (!from || !into) throw new HttpError(404, 'Song nicht gefunden.');
      if (from.id === into.id) throw new HttpError(400, 'Gleicher Song.');
      const title = str(body.title, 160), f = from.id, i = into.id;
      const ops = [
        ['UPDATE assignment_songs SET song_id = ? WHERE song_id = ?', [i, f]],
        ['UPDATE song_links SET song_id = ? WHERE song_id = ?', [i, f]],
        ['UPDATE song_parts SET song_id = ? WHERE song_id = ?', [i, f]],
        ['UPDATE song_part_history SET song_id = ? WHERE song_id = ?', [i, f]],
        ['UPDATE OR IGNORE song_editors SET song_id = ? WHERE song_id = ?', [i, f]], ['DELETE FROM song_editors WHERE song_id = ?', [f]],
        ['UPDATE OR IGNORE course_level_songs SET song_id = ? WHERE song_id = ?', [i, f]], ['DELETE FROM course_level_songs WHERE song_id = ?', [f]],
        ['UPDATE student_beats SET song_id = ? WHERE song_id = ?', [i, f]],
        ['INSERT OR IGNORE INTO student_songs (student_id, song_id, added_at) SELECT student_id, ?, added_at FROM student_songs WHERE song_id = ?', [i, f]],
        ['DELETE FROM student_songs WHERE song_id = ?', [f]],
        ['INSERT OR IGNORE INTO student_known_songs (student_id, song_id, version, at) SELECT student_id, ?, version, at FROM student_known_songs WHERE song_id = ?', [i, f]],
        ['DELETE FROM student_known_songs WHERE song_id = ?', [f]],
        ['INSERT OR IGNORE INTO song_level (song_id, level, updated_at) SELECT ?, level, updated_at FROM song_level WHERE song_id = ?', [i, f]],
        ['INSERT OR IGNORE INTO song_teaching (song_id, state, kind, updated_at) SELECT ?, state, kind, updated_at FROM song_teaching WHERE song_id = ?', [i, f]],
        ['INSERT OR IGNORE INTO song_meta (song_id, bpm, bpm_source) SELECT ?, bpm, bpm_source FROM song_meta WHERE song_id = ?', [i, f]],
        ['INSERT OR IGNORE INTO song_guitar (song_id, notation, sheet, key_sig, updated_at) SELECT ?, notation, sheet, key_sig, updated_at FROM song_guitar WHERE song_id = ?', [i, f]],
        ['UPDATE song_roadmap SET song_id = ? WHERE song_id = ? AND NOT EXISTS (SELECT 1 FROM song_roadmap WHERE song_id = ?)', [i, f, i]],
        ['UPDATE mission_steps SET item = REPLACE(item, ?, ?) WHERE item LIKE ?', [JSON.stringify(f), JSON.stringify(i), '%' + f + '%']],
        ['INSERT INTO song_hidden (song_id, hidden_at) VALUES (?, ?) ON CONFLICT(song_id) DO NOTHING', [f, now()]],
      ];
      if (title) ops.push(['UPDATE songs SET title = ? WHERE id = ?', [title, i]]);
      ops.push(logRow(who, 'update', 'songs', i, `${from.title} zusammengeführt in ${title || into.title}`));
      await s.batch(ops);
      return { ok: true, title: title || into.title };
    }
    case '/api/t/song/delete': {
      // Ausblenden statt löschen: Drive Songs kämen beim Abgleich zurück. Offene Hausaufgaben blockieren.
      const sg = await s.first('SELECT id, title FROM songs WHERE id = ?', String(body.id || ''));
      if (!sg) throw new HttpError(404, 'Song nicht gefunden.');
      const open = await s.all("SELECT DISTINCT st.first_name FROM assignment_songs x JOIN assignments a ON a.id = x.assignment_id JOIN students st ON st.id = a.student_id WHERE x.song_id = ? AND a.status = 'offen'", sg.id);
      if (open.length) throw new HttpError(409, `${sg.title} ist noch offene Hausaufgabe bei ${open.map((r) => r.first_name).join(', ')}.`);
      await s.batch([['INSERT INTO song_hidden (song_id, hidden_at) VALUES (?, ?) ON CONFLICT(song_id) DO NOTHING', [sg.id, now()]], ['DELETE FROM student_songs WHERE song_id = ?', [sg.id]]]);
      return { ok: true };
    }
    case '/api/t/song/teaching': {
      // Song in den Reiter Unterricht aufnehmen, entfernen, als Vorschlag ausblenden oder Kategorie setzen
      const song = await s.first('SELECT id FROM songs WHERE id = ?', String(body.song_id || ''));
      if (!song) throw new HttpError(404, 'Song nicht gefunden.');
      const cur = await s.first('SELECT state, kind FROM song_teaching WHERE song_id = ?', song.id) || {};
      const state = body.state === undefined ? cur.state || null : ({ on: 'on', hidden: 'hidden', off: null })[body.state];
      if (body.state !== undefined && state === undefined) throw new HttpError(400, 'Unbekannter Status.');
      const kind = body.kind === undefined ? cur.kind || null : (['worship', 'andere', 'jazz'].includes(body.kind) ? body.kind : null);
      await s.run('INSERT INTO song_teaching (song_id, state, kind, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(song_id) DO UPDATE SET state = excluded.state, kind = excluded.kind, updated_at = excluded.updated_at', song.id, state, kind, now());
      return { ok: true, state, kind };
    }
    case '/api/t/songs/suggest': return { suggestions: await songSuggestions(s) };
    case '/api/t/song/links/add': {
      const song = await s.first('SELECT id FROM songs WHERE id = ?', String(body.song_id || ''));
      if (!song) throw new HttpError(404, 'Song nicht gefunden.');
      const items = parseLinkLines(body.lines, str(body.version, 40) || 'Original');
      if (!items.length) throw new HttpError(400, 'Kein Link gefunden. Eine Zeile pro Link, z. B. "Easy | https://youtu.be/…".');
      const n = (await s.first('SELECT COUNT(*) AS n FROM song_links WHERE song_id = ?', song.id)).n;
      const instr = body.instrument === 'guitar' ? 'guitar' : 'drums';
      await s.batch(items.flatMap((it, i) => { const id = uid(); return [['INSERT INTO song_links (id, song_id, version, title, url, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, song.id, it.version, null, cleanUrl(it.url), n + i, now()]], ['INSERT INTO song_link_instr (link_id, instrument) VALUES (?, ?)', [id, instr]]]; }).concat([logRow(who, 'create', 'song_links', song.id, items.length + ' Links')]));
      return { added: items.length };
    }
    case '/api/t/song/link/update': {
      const l = await s.first('SELECT id FROM song_links WHERE id = ?', String(body.id || ''));
      if (!l) throw new HttpError(404, 'Video nicht gefunden.');
      const version = str(body.version, 40); if (!version) throw new HttpError(400, 'Version fehlt.');
      const upd = [['UPDATE song_links SET version = ?, title = ? WHERE id = ?', [version, str(body.title, 120), l.id]], logRow(who, 'update', 'song_links', l.id, version)];
      if (['drums', 'guitar'].includes(body.instrument)) upd.push(['INSERT INTO song_link_instr (link_id, instrument) VALUES (?, ?) ON CONFLICT(link_id) DO UPDATE SET instrument = excluded.instrument', [l.id, body.instrument]]);
      await s.batch(upd);
      return { ok: true };
    }
    case '/api/t/song/link/delete': await s.batch([['DELETE FROM song_links WHERE id = ?', [String(body.id || '')]], ['DELETE FROM song_link_instr WHERE link_id = ?', [String(body.id || '')]]]); return { ok: true };
    case '/api/t/song/candidates': {
      // Mögliche Songs aus freien Hausaufgaben Texten; Oti entscheidet selbst, was ein Song ist
      const rows = await s.all("SELECT TRIM(free_text) AS t, COUNT(*) AS n FROM assignments WHERE free_text IS NOT NULL AND TRIM(free_text) != '' GROUP BY LOWER(TRIM(free_text)) ORDER BY n DESC LIMIT 400");
      const known = new Set((await s.all('SELECT title FROM songs')).map((r) => slug(r.title)));
      return { candidates: rows.filter((r) => r.t.length <= 80 && !known.has(slug(r.t))) };
    }
    case '/api/t/consent': {
      // Einwilligung der Eltern, die Oti außerhalb der App bekommen hat (schriftlich oder per Nachricht)
      const st = await s.first('SELECT id, first_name FROM students WHERE id = ?', String(body.student_id || ''));
      if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
      const how = str(body.how, 120) || 'den Eltern eingeholt';
      const id = uid();
      await s.batch([
        ["INSERT INTO consents (id, student_id, access_id, kind, version_text, given_at) VALUES (?, ?, 'lehrer', 'app', ?, ?)", [id, st.id, CONSENT_VERSION + ' · von Oti bestätigt: ' + how, now()]],
        logRow(who, 'consent', 'consents', id, 'Einwilligung von Oti eingetragen für ' + st.first_name),
      ]);
      return { ok: true };
    }
    case '/api/t/course/import':
      try { return await courseImport(s, body, now, uid); } catch (e) { if (e.status) throw new HttpError(e.status, e.message); throw e; }
    case '/api/t/course/lesson/save': {
      const l = await s.first('SELECT id FROM course_lessons WHERE id = ?', String(body.id || ''));
      if (!l) throw new HttpError(404, 'Lektion nicht gefunden.');
      const title = str(body.title, 120); if (!title) throw new HttpError(400, 'Titel fehlt.');
      await s.run('UPDATE course_lessons SET title = ?, body = ?, level = COALESCE(?, level), num = COALESCE(?, num) WHERE id = ?', title, str(body.body, 2000), int(body.level, 1, 20), int(body.num, 1, 500), l.id);
      return { ok: true };
    }
    case '/api/t/course/lesson/add': {
      // Neue Lektion ans Ende eines Levels, spätere Lektionen rücken eine Nummer weiter
      const course = COURSES.includes(body.course) ? body.course : 'drums', level = int(body.level, 1, 20), title = str(body.title, 120);
      if (!level || !title) throw new HttpError(400, 'Level und Titel fehlen.');
      if (!(await s.first('SELECT level FROM course_levels WHERE course = ? AND level = ?', course, level))) throw new HttpError(404, 'Level nicht gefunden.');
      const last = await s.first('SELECT MAX(num) AS n FROM course_lessons WHERE course = ? AND level <= ?', course, level);
      const num = ((last && last.n) || 0) + 1, id = uid();
      await s.batch([['UPDATE course_lessons SET num = num + 1 WHERE course = ? AND num >= ?', [course, num]],
        ['INSERT INTO course_lessons (id, course, level, num, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, course, level, num, title, str(body.body, 2000), now()]]]);
      return { id, num };
    }
    case '/api/t/course/level/add': {
      const course = COURSES.includes(body.course) ? body.course : 'drums', name = str(body.name, 80);
      if (!name) throw new HttpError(400, 'Name fehlt.');
      const m = await s.first('SELECT MAX(level) AS n FROM course_levels WHERE course = ?', course), level = ((m && m.n) || 0) + 1;
      if (level > 20) throw new HttpError(400, 'Höchstens 20 Level.');
      await s.batch([['INSERT INTO course_levels (course, level, name) VALUES (?, ?, ?)', [course, level, name]]]);
      return { level };
    }
    case '/api/t/course/item/save': {
      const l = await s.first('SELECT id FROM course_lessons WHERE id = ?', String(body.lesson_id || ''));
      if (!l) throw new HttpError(404, 'Lektion nicht gefunden.');
      const kind = ['video', 'song', 'text', 'material', 'exercise'].includes(body.kind) ? body.kind : 'video';
      const title = str(body.title, 160) || str(body.song_title, 160); if (!title) throw new HttpError(400, 'Titel fehlt.');
      let url = kind === 'video' ? cleanUrl(body.url) : null;
      if (kind === 'exercise') {
        const ex = await s.first('SELECT id FROM exercises WHERE id = ?', String(body.exercise_id || ''));
        if (!ex) throw new HttpError(404, 'Übung nicht gefunden.');
        url = ex.id;
      }
      if (kind === 'video' && !url) throw new HttpError(400, 'Link fehlt.');
      const n = (await s.first('SELECT COUNT(*) AS n FROM lesson_items WHERE lesson_id = ?', l.id)).n;
      const id = uid();
      await s.run('INSERT INTO lesson_items (id, lesson_id, kind, title, url, song_title, notes, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, l.id, kind, title, url, kind === 'song' ? (str(body.song_title, 160) || title) : null, str(body.notes, 500), n);
      return { id };
    }
    case '/api/t/course/level/remove': {
      // Leeres Level entfernen, die Level darüber rücken eins nach unten
      const course = COURSES.includes(body.course) ? body.course : 'drums', level = int(body.level, 1, 20);
      if (!level) throw new HttpError(400, 'Level fehlt.');
      if ((await s.first('SELECT COUNT(*) AS n FROM course_lessons WHERE course = ? AND level = ?', course, level)).n) throw new HttpError(409, 'In diesem Level sind noch Lektionen.');
      await s.batch([
        ['DELETE FROM course_levels WHERE course = ? AND level = ?', [course, level]],
        ['UPDATE course_levels SET level = level - 1 WHERE course = ? AND level > ?', [course, level]],
        ['UPDATE course_lessons SET level = level - 1 WHERE course = ? AND level > ?', [course, level]],
        // Abschlusslieder rücken mit. Über negative Werte, sonst kollidiert der Schlüssel (Kurs, Level, Song), wenn ein Song in zwei Leveln steht
        ['DELETE FROM course_level_songs WHERE course = ? AND level = ?', [course, level]],
        ['UPDATE course_level_songs SET level = 1 - level WHERE course = ? AND level > ?', [course, level]],
        ['UPDATE course_level_songs SET level = -level WHERE course = ? AND level < 0', [course]],
        logRow(who, 'update', 'course_levels', String(level), 'Level entfernt'),
      ]);
      return { ok: true };
    }
    case '/api/t/course/item/delete': await s.run('DELETE FROM lesson_items WHERE id = ?', String(body.id || '')); return { ok: true };
    case '/api/t/course/items/reorder': {
      // Elemente einer Lektion frei sortieren (Pfad), nur IDs dieser Lektion
      const lid = String(body.lesson_id || ''), ids = Array.isArray(body.ids) ? body.ids.map(String).slice(0, 200) : [];
      const have = new Set((await s.all('SELECT id FROM lesson_items WHERE lesson_id = ?', lid)).map((x) => x.id));
      if (!have.size) throw new HttpError(404, 'Lektion nicht gefunden.');
      const list = ids.filter((x) => have.has(x)); for (const x of have) if (!list.includes(x)) list.push(x);
      await s.batch(list.map((x, i) => ['UPDATE lesson_items SET sort = ? WHERE id = ?', [i, x]]));
      return { ok: true };
    }
    case '/api/t/course/assign': {
      const sid = String(body.student_id || ''), lid = String(body.lesson_id || '');
      if (!(await s.first('SELECT id FROM students WHERE id = ?', sid)) || !(await s.first('SELECT id FROM course_lessons WHERE id = ?', lid))) throw new HttpError(404, 'Schüler oder Lektion nicht gefunden.');
      if (body.status === 'offen' || body.status === 'fertig') {
        await s.run(`INSERT INTO student_lessons (student_id, lesson_id, status, assigned_at, done_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(student_id, lesson_id) DO UPDATE SET status = excluded.status, done_at = excluded.done_at`, sid, lid, body.status, now(), body.status === 'fertig' ? now() : null);
      } else await s.run('DELETE FROM student_lessons WHERE student_id = ? AND lesson_id = ?', sid, lid);
      let next = null;
      if (body.status === 'fertig') {
        const p = await s.first('SELECT p.course FROM student_course_path p JOIN course_lessons cl ON cl.course = p.course WHERE p.student_id = ? AND cl.id = ?', sid, lid);
        if (p) next = await advancePath(s, who, sid, p.course);
      }
      return { ok: true, next };
    }
    case '/api/t/course/path': { // Kurs als Weg setzen (course) oder beenden (course leer)
      const sid = String(body.student_id || '');
      if (!(await s.first('SELECT id FROM students WHERE id = ?', sid))) throw new HttpError(404, 'Schüler nicht gefunden.');
      if (!body.course) { await s.run('DELETE FROM student_course_path WHERE student_id = ?', sid); return { ok: true, path: null }; }
      if (!COURSES.includes(body.course)) throw new HttpError(400, 'Unbekannter Kurs.');
      await s.run(`INSERT INTO student_course_path (student_id, course, set_at) VALUES (?, ?, ?) ON CONFLICT(student_id) DO UPDATE SET course = excluded.course, set_at = excluded.set_at`, sid, body.course, now());
      const next = await advancePath(s, who, sid, body.course);
      return { ok: true, path: body.course, next };
    }
    case '/api/t/student/streak': {
      // Zieltage pro Woche für die Serie (1 bis 7)
      const st = await s.first('SELECT id FROM students WHERE id = ?', String(body.id || ''));
      if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
      const days = Math.round(Number(body.days)); if (!(days >= 1 && days <= 7)) throw new HttpError(400, 'Zieltage 1 bis 7.');
      await s.batch([['INSERT INTO student_streak (student_id, days) VALUES (?, ?) ON CONFLICT(student_id) DO UPDATE SET days = excluded.days', [st.id, days]]]);
      return { ok: true, days };
    }
    case '/api/t/student/worship': {
      const id = String(body.id || '');
      if (body.on) await s.run('INSERT OR IGNORE INTO worship_students (student_id) VALUES (?)', id); else await s.run('DELETE FROM worship_students WHERE student_id = ?', id);
      return { ok: true };
    }
    case '/api/t/student/trial': {
      const st = await s.first('SELECT id FROM students WHERE id = ?', String(body.id || '')); if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
      if (body.on) await s.run('INSERT OR IGNORE INTO trial_students (student_id) VALUES (?)', st.id); else await s.run('DELETE FROM trial_students WHERE student_id = ?', st.id);
      return { ok: true };
    }
    case '/api/t/song/part/save': {
      const song = await s.first('SELECT id FROM songs WHERE id = ?', String(body.song_id || ''));
      if (!song) throw new HttpError(404, 'Song nicht gefunden.');
      const title = str(body.title, 120); if (!title) throw new HttpError(400, 'Titel fehlt.');
      const url = cleanUrl(body.url);
      const n = (await s.first('SELECT COALESCE(MAX(sort) + 1, 0) AS n FROM song_parts WHERE song_id = ?', song.id)).n;
      const id = uid();
      const nt = cleanNotation(body.notation);
      const ops = [['INSERT INTO song_parts (id, song_id, title, url, notes, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, song.id, title, url, str(body.notes, 500), n, now()]], logRow(who, 'create', 'song_parts', id, title)];
      if (nt) ops.push(['INSERT INTO song_part_notation (part_id, notation) VALUES (?, ?)', [id, nt]]);
      const ver = str(body.version, 40); if (ver) ops.push(['INSERT INTO song_part_version (part_id, version) VALUES (?, ?)', [id, ver]]);
      await s.batch(ops);
      return { id };
    }
    case '/api/t/song/guitar': {
      // Gitarre zum Song: Akkorde, Capo, Schlagmuster, Tonart, Akkordblatt
      const sg = await s.first('SELECT id FROM songs WHERE id = ?', String(body.song_id || ''));
      if (!sg) throw new HttpError(404, 'Song nicht gefunden.');
      const g = body.notation && body.notation.kind === 'guitar' ? cleanNotation(body.notation) : null;
      const sheet = str(body.sheet, 4000), key = str(body.key_sig, 6);
      if (!g && !sheet && !key) await s.batch([['DELETE FROM song_guitar WHERE song_id = ?', [sg.id]]]);
      else await s.batch([['INSERT INTO song_guitar (song_id, notation, sheet, key_sig, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(song_id) DO UPDATE SET notation = excluded.notation, sheet = excluded.sheet, key_sig = excluded.key_sig, updated_at = excluded.updated_at', [sg.id, g, sheet, key, now()]]]);
      return { ok: true };
    }
    case '/api/t/song/roadmap': {
      // Roadmap zum Song speichern (leer = löschen); Gitarre und Schlagzeug lesen dasselbe Chart
      const sg = await s.first('SELECT id FROM songs WHERE id = ?', String(body.song_id || ''));
      if (!sg) throw new HttpError(404, 'Song nicht gefunden.');
      if (body.roadmap == null || body.roadmap === '') { await s.batch([['DELETE FROM song_roadmap WHERE song_id = ?', [sg.id]], logRow(who, 'delete', 'songs', sg.id, 'Roadmap')]); return { ok: true }; }
      let rm; try { rm = cleanRoadmap(body.roadmap); } catch (e) { throw new HttpError(400, e.message); }
      await s.batch([['INSERT INTO song_roadmap (song_id, roadmap, updated_at) VALUES (?, ?, ?) ON CONFLICT(song_id) DO UPDATE SET roadmap = excluded.roadmap, updated_at = excluded.updated_at', [sg.id, rm, now()]],
        logRow(who, 'update', 'songs', sg.id, 'Roadmap')]);
      return { ok: true, roadmap: JSON.parse(rm) };
    }
    case '/api/t/song/bpm': {
      const sg = await s.first('SELECT id, title FROM songs WHERE id = ?', String(body.song_id || ''));
      if (!sg) throw new HttpError(404, 'Song nicht gefunden.');
      const bpm = int(body.bpm, 30, 300);
      await s.batch([bpm ? ['INSERT INTO song_meta (song_id, bpm, bpm_source) VALUES (?, ?, ?) ON CONFLICT(song_id) DO UPDATE SET bpm = excluded.bpm, bpm_source = excluded.bpm_source', [sg.id, bpm, str(body.source, 200) || 'Oti']] : ['DELETE FROM song_meta WHERE song_id = ?', [sg.id]],
        logRow(who, 'update', 'songs', sg.id, 'BPM ' + (bpm || 'gelöscht'))]);
      return { ok: true };
    }
    case '/api/t/student/app': {
      // Name und Farbe der Home Bildschirm App dieses Schülers
      const st = await s.first('SELECT id FROM students WHERE id = ?', String(body.id || ''));
      if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
      const name = String(body.app_name || '').replace(/[^\p{L}\p{N} .'&+]/gu, '').trim().slice(0, 30) || null;
      const color = APP_COLORS[body.color] ? String(body.color) : null;
      if (!name && !color) await s.batch([['DELETE FROM student_app WHERE student_id = ?', [st.id]]]);
      else await s.batch([['INSERT INTO student_app (student_id, app_name, color) VALUES (?, ?, ?) ON CONFLICT(student_id) DO UPDATE SET app_name = excluded.app_name, color = excluded.color', [st.id, name, color]]]);
      return { ok: true, app: name || color ? { app_name: name, color } : null };
    }
    case '/api/t/news': return { news: await teacherNews(s) };
    case '/api/t/news/seen': {
      // Ohne student_id: alles gesehen. Mit student_id: nur dieser Schüler.
      const t = now(), id = str(body.student_id, 64);
      const ids = id ? [id] : (await s.all("SELECT id FROM students WHERE status != 'archiviert'")).map((r) => r.id);
      if (ids.length) await s.batch(ids.map((x) => ['INSERT INTO news_seen (student_id, seen_at) VALUES (?, ?) ON CONFLICT(student_id) DO UPDATE SET seen_at = excluded.seen_at', [x, t]]));
      return { ok: true };
    }
    case '/api/t/push/key': return { publicKey: (await vapidKeys(s)).publicKey };
    case '/api/t/push/subscribe': {
      const ep = typeof body.endpoint === 'string' && body.endpoint.length <= 1000 ? body.endpoint : '', k = body.keys || {};
      if (!ep || !/^https:\/\//.test(ep) || typeof k.p256dh !== 'string' || typeof k.auth !== 'string' || k.p256dh.length > 200 || k.auth.length > 100) throw new HttpError(400, 'Ungültiges Abo.');
      await s.run('INSERT INTO push_subs (id, device_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, device_id = excluded.device_id, fails = 0', uid(), who.deviceId, ep, k.p256dh, k.auth, now());
      return { ok: true };
    }
    case '/api/t/push/unsubscribe': await s.run('DELETE FROM push_subs WHERE endpoint = ?', String(body.endpoint || '')); return { ok: true };
    case '/api/t/push/test': return await pushTeacher(s, { title: 'Practice Hub', body: 'Benachrichtigungen sind an.', tag: 'test', url: './', ts: Date.now() });
    case '/api/t/student/beat/update': {
      // Oti bearbeitet einen Schüler Beat vor der Übernahme (Otis Wunsch 18.11.2026)
      const b = await s.first('SELECT b.id, o.beat_id AS done FROM student_beats b LEFT JOIN student_beat_official o ON o.beat_id = b.id WHERE b.id = ?', String(body.id || ''));
      if (!b) throw new HttpError(404, 'Beat nicht gefunden.');
      if (b.done) throw new HttpError(409, 'Schon übernommen. Bearbeite ihn jetzt unter Songs oder in der Bibliothek.');
      const title = str(body.title, 80); if (!title) throw new HttpError(400, 'Name fehlt.');
      const nt = cleanNotation(body.notation); const no = nt && JSON.parse(nt); if (!no || no.kind || !Object.values(no.tracks).some((t) => t.length)) throw new HttpError(400, 'Der Beat ist leer.');
      const songId = body.song_id ? String(body.song_id) : null;
      if (songId && !(await s.first('SELECT id FROM songs WHERE id = ?', songId))) throw new HttpError(404, 'Song nicht gefunden.');
      // updated_at bleibt: "Neu" meldet daran Änderungen des Schülers
      await s.batch([['UPDATE student_beats SET title = ?, song_id = ?, notation = ? WHERE id = ?', [title, songId, nt, b.id]], logRow(who, 'update', 'student_beats', b.id, 'Schüler Beat bearbeitet: ' + title)]);
      return { ok: true };
    }
    case '/api/t/student/beat/approve': {
      // Oti bestätigt einen Schüler Beat: mit Song wird er offizieller Song Baustein, ohne Song eine Bibliotheksübung
      const b = await s.first('SELECT b.*, st.first_name, o.beat_id AS done FROM student_beats b JOIN students st ON st.id = b.student_id LEFT JOIN student_beat_official o ON o.beat_id = b.id WHERE b.id = ?', String(body.id || ''));
      if (!b) throw new HttpError(404, 'Beat nicht gefunden.');
      if (b.done) throw new HttpError(409, 'Schon übernommen.');
      const title = str(body.title, 120) || b.title; const t = now(); const ops = []; let partId = null, exId = null;
      if (b.song_id) {
        partId = uid(); const n = (await s.first('SELECT COALESCE(MAX(sort) + 1, 0) AS n FROM song_parts WHERE song_id = ?', b.song_id)).n;
        ops.push(['INSERT INTO song_parts (id, song_id, title, url, notes, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [partId, b.song_id, title, null, 'Geschrieben von ' + b.first_name, n, t]],
          ['INSERT INTO song_part_notation (part_id, notation) VALUES (?, ?)', [partId, b.notation]]);
        const ver = str(body.version, 40); if (ver) ops.push(['INSERT INTO song_part_version (part_id, version) VALUES (?, ?)', [partId, ver]]);
      } else {
        await assertFreeTitle(s, title); exId = uid();
        ops.push(['INSERT INTO exercises (id, title, category, source_type, notes, notation, archived, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)', [exId, title, 'Schüler Beats', 'noten', 'Geschrieben von ' + b.first_name, b.notation, t]]);
      }
      ops.push(['INSERT INTO student_beat_official (beat_id, part_id, exercise_id, approved_at) VALUES (?, ?, ?, ?)', [b.id, partId, exId, t]], logRow(who, 'create', partId ? 'song_parts' : 'exercises', partId || exId, 'Schüler Beat übernommen: ' + title));
      await s.batch(ops); return { part_id: partId, exercise_id: exId };
    }
    case '/api/t/song/editor': {
      // Freigabe pro Song und Schüler an oder aus (02.12.2026)
      const sg = await s.first('SELECT id, title FROM songs WHERE id = ?', String(body.song_id || ''));
      const st = await s.first('SELECT id, first_name FROM students WHERE id = ?', String(body.student_id || ''));
      if (!sg || !st) throw new HttpError(404, 'Song oder Schüler nicht gefunden.');
      await s.batch([body.on ? ['INSERT OR IGNORE INTO song_editors (student_id, song_id, granted_at) VALUES (?, ?, ?)', [st.id, sg.id, now()]] : ['DELETE FROM song_editors WHERE student_id = ? AND song_id = ?', [st.id, sg.id]],
        logRow(who, body.on ? 'grant' : 'revoke', 'song_editors', sg.id, st.first_name + (body.on ? ' darf ' : ' darf nicht mehr ') + sg.title + ' bearbeiten')]);
      return { ok: true };
    }
    case '/api/t/song/part/history': {
      const rows = await s.all(`SELECT h.id, h.action, h.at, h.title, h.notes, h.notation, h.version, st.first_name FROM song_part_history h LEFT JOIN students st ON st.id = h.student_id WHERE h.part_id = ? ORDER BY h.at DESC LIMIT 20`, String(body.id || ''));
      return { history: rows };
    }
    case '/api/t/song/part/restore': {
      // Stand aus dem Verlauf zurückholen. Der Stand davor wandert selbst in den Verlauf, also ist auch das umkehrbar.
      const h = await s.first("SELECT * FROM song_part_history WHERE id = ? AND action IN ('update', 'restore')", String(body.id || ''));
      if (!h) throw new HttpError(404, 'Stand nicht gefunden.');
      const p = await s.first('SELECT p.id, p.song_id, p.title, p.url, p.notes, n.notation, v.version FROM song_parts p LEFT JOIN song_part_notation n ON n.part_id = p.id LEFT JOIN song_part_version v ON v.part_id = p.id WHERE p.id = ?', h.part_id);
      if (!p) throw new HttpError(404, 'Baustein gibt es nicht mehr.');
      const t = now();
      const ops = [['INSERT INTO song_part_history (id, part_id, song_id, action, student_id, title, url, notes, notation, version, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [uid(), p.id, p.song_id, 'restore', null, p.title, p.url, p.notes, p.notation, p.version, t]],
        ['UPDATE song_parts SET title = ?, url = ?, notes = ? WHERE id = ?', [h.title || p.title, h.url, h.notes, p.id]],
        h.notation ? ['INSERT INTO song_part_notation (part_id, notation) VALUES (?, ?) ON CONFLICT(part_id) DO UPDATE SET notation = excluded.notation', [p.id, h.notation]] : ['DELETE FROM song_part_notation WHERE part_id = ?', [p.id]],
        h.version ? ['INSERT INTO song_part_version (part_id, version) VALUES (?, ?) ON CONFLICT(part_id) DO UPDATE SET version = excluded.version', [p.id, h.version]] : ['DELETE FROM song_part_version WHERE part_id = ?', [p.id]],
        ...pruneHistory(p.id), logRow(who, 'update', 'song_parts', p.id, 'Zurückgesetzt auf Stand ' + h.at)];
      await s.batch(ops); return { ok: true };
    }
    case '/api/t/song/part/update': {
      const p = await s.first('SELECT id FROM song_parts WHERE id = ?', String(body.id || ''));
      if (!p) throw new HttpError(404, 'Baustein nicht gefunden.');
      const title = str(body.title, 120); if (!title) throw new HttpError(400, 'Titel fehlt.');
      const nt = cleanNotation(body.notation);
      const ops = [['UPDATE song_parts SET title = ?, url = ?, notes = ? WHERE id = ?', [title, cleanUrl(body.url), str(body.notes, 500), p.id]]];
      ops.push(nt ? ['INSERT INTO song_part_notation (part_id, notation) VALUES (?, ?) ON CONFLICT(part_id) DO UPDATE SET notation = excluded.notation', [p.id, nt]] : ['DELETE FROM song_part_notation WHERE part_id = ?', [p.id]]);
      if (body.version !== undefined) { const ver = str(body.version, 40); ops.push(ver ? ['INSERT INTO song_part_version (part_id, version) VALUES (?, ?) ON CONFLICT(part_id) DO UPDATE SET version = excluded.version', [p.id, ver]] : ['DELETE FROM song_part_version WHERE part_id = ?', [p.id]]); }
      ops.push(logRow(who, 'update', 'song_parts', p.id, title)); await s.batch(ops); return { ok: true };
    }
    case '/api/t/song/part/sync': {
      // Baustein auf Wunsch in eine andere Version übernehmen: gleichnamigen Baustein dort überschreiben, sonst neu anlegen
      const p = await s.first('SELECT p.id, p.song_id, p.title, p.url, p.notes, n.notation, v.version FROM song_parts p LEFT JOIN song_part_notation n ON n.part_id = p.id LEFT JOIN song_part_version v ON v.part_id = p.id WHERE p.id = ?', String(body.id || ''));
      if (!p) throw new HttpError(404, 'Baustein nicht gefunden.');
      const ver = str(body.version, 40); if (!ver || ver === p.version) throw new HttpError(400, 'Andere Version wählen.');
      const base = (t) => String(t || '').replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
      const title = p.version && p.title.endsWith('(' + p.version + ')') ? p.title.slice(0, -(p.version.length + 2)).trim() + ' (' + ver + ')' : p.title;
      const twin = (await s.all('SELECT p.id, p.title FROM song_parts p JOIN song_part_version v ON v.part_id = p.id WHERE p.song_id = ? AND v.version = ?', p.song_id, ver)).find((x) => base(x.title) === base(p.title));
      const ops = []; let tid;
      if (twin) { tid = twin.id; ops.push(['UPDATE song_parts SET url = ?, notes = ? WHERE id = ?', [p.url, p.notes, tid]]); }
      else {
        tid = uid(); const n = (await s.first('SELECT COALESCE(MAX(sort) + 1, 0) AS n FROM song_parts WHERE song_id = ?', p.song_id)).n;
        ops.push(['INSERT INTO song_parts (id, song_id, title, url, notes, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [tid, p.song_id, title, p.url, p.notes, n, now()]], ['INSERT INTO song_part_version (part_id, version) VALUES (?, ?)', [tid, ver]]);
      }
      ops.push(p.notation ? ['INSERT INTO song_part_notation (part_id, notation) VALUES (?, ?) ON CONFLICT(part_id) DO UPDATE SET notation = excluded.notation', [tid, p.notation]] : ['DELETE FROM song_part_notation WHERE part_id = ?', [tid]]);
      ops.push(logRow(who, 'update', 'song_parts', tid, 'Übernommen nach ' + ver)); await s.batch(ops);
      return { id: tid, created: !twin };
    }
    case '/api/t/session/seconds': {
      // Übezeit einer Sitzung von Hand korrigieren (Otis Wunsch 30.11.2026, Fall Yannick)
      const x = await s.first('SELECT id, seconds FROM practice_sessions WHERE id = ?', String(body.id || ''));
      if (!x) throw new HttpError(404, 'Sitzung nicht gefunden.');
      const sec = int(body.seconds, 1, 6 * 3600); if (!sec) throw new HttpError(400, 'Sekunden fehlen.');
      await s.batch([['UPDATE practice_sessions SET seconds = ? WHERE id = ?', [sec, x.id]], logRow(who, 'update', 'practice_sessions', x.id, Math.round(x.seconds / 60) + ' min auf ' + Math.round(sec / 60) + ' min')]);
      return { ok: true };
    }
    case '/api/t/session/delete': {
      // Einzelne Übungssitzung löschen, z. B. vergessene Stoppuhr (Otis Wunsch 18.11.2026)
      const x = await s.first('SELECT id, student_id, local_date, seconds FROM practice_sessions WHERE id = ?', String(body.id || ''));
      if (!x) throw new HttpError(404, 'Sitzung nicht gefunden.');
      await s.batch([['DELETE FROM practice_sessions WHERE id = ?', [x.id]], logRow(who, 'delete', 'practice_sessions', x.id, x.local_date + ', ' + Math.round(x.seconds / 60) + ' min')]);
      return { ok: true };
    }
    case '/api/t/song/parts/reorder': {
      // Reihenfolge der Bausteine eines Songs festlegen (Otis Wunsch 18.11.2026). ids: alle Bausteine des Songs in neuer Reihenfolge
      const ids = (Array.isArray(body.ids) ? body.ids : []).slice(0, 200).map(String);
      const own = new Set((await s.all('SELECT id FROM song_parts WHERE song_id = ?', String(body.song_id || ''))).map((x) => x.id));
      if (!ids.length || ids.some((x) => !own.has(x)) || new Set(ids).size !== ids.length) throw new HttpError(400, 'Bausteine passen nicht zum Song.');
      const rest = [...own].filter((x) => !ids.includes(x)); // nicht mitgeschickte bleiben hinten
      await s.batch(ids.concat(rest).map((x, i) => ['UPDATE song_parts SET sort = ? WHERE id = ?', [i, x]]));
      return { ok: true };
    }
    case '/api/t/song/part/delete': await s.batch([['DELETE FROM song_part_history WHERE part_id = ?', [String(body.id || '')]], ['DELETE FROM song_parts WHERE id = ?', [String(body.id || '')]], ['DELETE FROM song_part_notation WHERE part_id = ?', [String(body.id || '')]], ['DELETE FROM song_part_version WHERE part_id = ?', [String(body.id || '')]]]); return { ok: true };
    case '/api/t/transcribe': return transcribeImage(env, body, cleanNotation, HttpError);
    case '/api/t/preview': return studentView(s, String(body.id || ''), 'student', body.mode);
    case '/api/t/assignment/link': return linkAssignment(s, who, body);
    case '/api/t/student/save': return saveStudent(s, who, body);
    case '/api/t/student/delete': return deleteStudent(s, who, String(body.id || ''));
    case '/api/t/access/create': return createAccess(s, who, body);
    case '/api/t/self/open': return openSelf(s, body);
    case '/api/t/access/revoke': return revokeAccess(s, who, String(body.id || ''));
    case '/api/t/exercises': return { exercises: await s.all('SELECT * FROM exercises WHERE archived = 0 ORDER BY category, title') };
    case '/api/t/exercise/save': return saveExercise(s, who, body);
    case '/api/t/exercise/archive':
      await s.batch([['UPDATE exercises SET archived = 1 WHERE id = ?', [String(body.id || '')]], logRow(who, 'archive', 'exercises', String(body.id || ''), 'archiviert')]);
      return { ok: true };
    case '/api/t/lesson/finish': { const r = await finishLesson(s, who, body); await missions(s, who).sync(body.student_id); return r; }
    case '/api/t/assignments/new': {
      // Hausaufgabe in der Stunde sofort speichern, damit Oti sie gleich sortieren kann und der Schüler sie sieht
      const st = await s.first('SELECT id, first_name FROM students WHERE id = ?', String(body.student_id || ''));
      if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
      const t = now(), stmts = [];
      const { newIds, skipped } = await newAssignmentStatements(s, st, null, body.items, new Set(), t, stmts, { video: 'throw', instrument: body.mode });
      if (!newIds.length) return { ids: [], skipped };
      stmts.push(logRow(who, 'create', 'assignments', newIds[0], newIds.length + ' Hausaufgabe(n) in der Stunde'));
      await s.batch(stmts);
      const ord = await orderAppend(s, st.id, newIds); if (ord.length) await s.batch(ord);
      return { ids: newIds, skipped };
    }
    case '/api/t/lesson/live': {
      // Stunde läuft: Schüler App im Unterrichtsmodus. Endet mit "Stunde beenden" oder spätestens nach Stundenlänge plus 15 Minuten.
      const st = await s.first('SELECT id, lesson_minutes FROM students WHERE id = ?', String(body.student_id || ''));
      if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
      const t = now(), cur = await s.first('SELECT id FROM lesson_windows WHERE student_id = ? AND started_at <= ? AND until > ? ORDER BY until DESC LIMIT 1', st.id, t, t);
      if (!body.on) { if (cur) await s.run('UPDATE lesson_windows SET until = ? WHERE id = ?', t, cur.id); return { until: null }; }
      const until = new Date(Date.now() + ((st.lesson_minutes || 45) + 15) * 60000).toISOString();
      if (cur) await s.run('UPDATE lesson_windows SET until = MAX(until, ?) WHERE id = ?', until, cur.id);
      else await s.run('INSERT INTO lesson_windows (id, student_id, started_at, until) VALUES (?, ?, ?, ?)', uid(), st.id, t, until);
      return { until };
    }
    case '/api/t/lessons/merge': {
      // Mehrere Stunden eines Schülers am selben Tag zu einer zusammenführen (Notizen, Hausaufgaben, Minuten)
      const keep = await s.first('SELECT * FROM lessons WHERE id = ?', String(body.keep_id || ''));
      if (!keep) throw new HttpError(404, 'Stunde nicht gefunden.');
      const others = await s.all('SELECT * FROM lessons WHERE student_id = ? AND date = ? AND id != ? ORDER BY created_at', keep.student_id, keep.date, keep.id);
      let nt = keep.notes_teacher, ns = keep.notes_shared, mn = keep.minutes;
      for (const o of others) { nt = mergeNotes(nt, o.notes_teacher); ns = mergeNotes(ns, o.notes_shared); mn = Math.max(mn || 0, o.minutes || 0) || null; }
      const ops = [['UPDATE lessons SET notes_teacher = ?, notes_shared = ?, minutes = ? WHERE id = ?', [nt, ns, mn, keep.id]]];
      for (const o of others) { ops.push(['UPDATE assignments SET lesson_id = ? WHERE lesson_id = ?', [keep.id, o.id]]); ops.push(['DELETE FROM lessons WHERE id = ?', [o.id]]); }
      ops.push(logRow(who, 'update', 'lessons', keep.id, `${others.length} Stunden zusammengeführt`));
      await s.batch(ops);
      return { merged: others.length, notes_teacher: nt };
    }
    case '/api/t/import/lessons': return importLessons(s, who, body);
    case '/api/t/assignment/status': {
      const status = body.status === 'erledigt' ? 'erledigt' : 'offen';
      await s.run('UPDATE assignments SET status = ?, done_at = ? WHERE id = ?', status, status === 'erledigt' ? now() : null, String(body.id || ''));
      const owner = await s.first('SELECT student_id FROM assignments WHERE id = ?', String(body.id || ''));
      if (owner) await missions(s, who).sync(owner.student_id);
      // Abschlusslied geschafft: im Weg geht es mit dem nächsten Level weiter (ph-v145)
      let next = null;
      if (owner && status === 'erledigt') {
        const p = await s.first(`SELECT p.course FROM student_course_path p JOIN assignment_songs x ON x.assignment_id = ? JOIN course_level_songs c ON c.course = p.course AND c.song_id = x.song_id WHERE p.student_id = ? LIMIT 1`, String(body.id || ''), owner.student_id);
        if (p) next = await advancePath(s, who, owner.student_id, p.course);
      }
      return { ok: true, next };
    }
    case '/api/t/course/levelsongs': {
      // Abschlusslieder eines Levels festlegen (Reihenfolge = Liste)
      const course = COURSES.includes(body.course) ? body.course : null, level = int(body.level, 1, 50);
      if (!course || !level) throw new HttpError(400, 'Kurs oder Level fehlt.');
      const ids = [...new Set((Array.isArray(body.song_ids) ? body.song_ids : []).map((x) => String(x)).filter(Boolean))].slice(0, 10);
      for (const id of ids) if (!(await s.first('SELECT id FROM songs WHERE id = ?', id))) throw new HttpError(404, 'Song nicht gefunden: ' + id);
      await s.batch([['DELETE FROM course_level_songs WHERE course = ? AND level = ?', [course, level]], ...ids.map((id, i) => ['INSERT INTO course_level_songs (course, level, song_id, sort) VALUES (?, ?, ?, ?)', [course, level, id, i]])]);
      return { ok: true, song_ids: ids };
    }
    case '/api/t/course/levelsong/assign': {
      // Abschlusslied als Hausaufgabe aufgeben, Version nach Level (Easy bis Level 3, falls es ein Easy Video gibt)
      const st = await s.first('SELECT id, first_name, instrument FROM students WHERE id = ?', String(body.student_id || ''));
      const row = await s.first('SELECT level, song_id FROM course_level_songs WHERE course = ? AND song_id = ? AND level = ?', String(body.course || ''), String(body.song_id || ''), int(body.level, 1, 50) || 0);
      if (!st || !row) throw new HttpError(404, 'Schüler oder Abschlusslied nicht gefunden.');
      const ids = await assignLevelSongs(s, who, st, [row]);
      return { ids };
    }
    case '/api/t/assignment/add': {
      // Hausaufgabe ohne Stunde aufgeben, z. B. einen Song Baustein mit Noten
      const st = await s.first('SELECT id FROM students WHERE id = ?', String(body.student_id || ''));
      if (!st) throw new HttpError(404, 'Schüler nicht gefunden.');
      const part = body.part_id ? await s.first('SELECT p.id, p.song_id, p.title, p.notes, sg.title AS song_title, n.notation, COALESCE((SELECT bpm FROM song_meta WHERE song_id = sg.id), (SELECT MAX(bpm) FROM song_files WHERE song_id = sg.id)) AS song_bpm FROM song_parts p JOIN songs sg ON sg.id = p.song_id LEFT JOIN song_part_notation n ON n.part_id = p.id WHERE p.id = ?', String(body.part_id)) : null;
      // Bausteine: Standard Tempobereich 45 bis Original Tempo des Songs
      if (part && body.start_bpm == null && body.target_bpm == null) { body.start_bpm = 45; body.target_bpm = part.song_bpm || null; }
      if (body.part_id && !part) throw new HttpError(404, 'Baustein nicht gefunden.');
      const title = str(body.free_text, 300) || (part ? part.song_title + ': ' + part.title : null);
      if (!title) throw new HttpError(400, 'Aufgabe fehlt.');
      const nt = body.notation ? cleanNotation(body.notation) : null; // Baustein Noten werden verlinkt, nicht kopiert
      const open = await s.all("SELECT free_text FROM assignments WHERE student_id = ? AND status = 'offen'", st.id);
      // Vergleich in JS: LOWER() in SQLite kennt keine Umlaute
      if (open.some((r) => String(r.free_text || '').trim().toLowerCase() === title.trim().toLowerCase())) throw new HttpError(409, 'Du hast die Hausaufgabe schon aufgegeben.');
      const t = now(), aid = uid(); const ops = []; let exId = null;
      if (nt) { exId = uid(); ops.push(['INSERT INTO exercises (id, title, category, source_type, notes, target_bpm, notation, archived, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)', [exId, title.slice(0, 120), 'Hausaufgaben', 'noten', part ? part.notes : null, int(body.target_bpm, 20, 400), nt, t]]); }
      if (part) ops.push(['INSERT INTO assignment_songs (assignment_id, song_id, version) VALUES (?, ?, ?)', [aid, part.song_id, str(body.version, 40)]], ['INSERT INTO assignment_parts (assignment_id, part_id) VALUES (?, ?)', [aid, part.id]]);
      ops.push(['INSERT INTO assignments (id, student_id, lesson_id, exercise_id, free_text, target_bpm, start_bpm, minutes_per_day, due_date, status, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)',
        [aid, st.id, exId, title, int(body.target_bpm, 20, 400), int(body.start_bpm, 20, 400), int(body.minutes_per_day, 1, 240) || 10, isDate(body.due_date) ? body.due_date : null, 'offen', t]]);
      if (normMode(body.mode)) ops.push(['INSERT INTO assignment_instr (assignment_id, instrument) VALUES (?, ?)', [aid, normMode(body.mode)]]);
      ops.push(logRow(who, 'create', 'assignments', aid, title)); await s.batch(ops);
      const ord = await orderAppend(s, st.id, [aid]); if (ord.length) await s.batch(ord); return { id: aid };
    }
    case '/api/t/assignments/reorder': {
      // Reihenfolge der offenen Hausaufgaben eines Schülers festlegen
      const ids = (Array.isArray(body.ids) ? body.ids : []).slice(0, 100).map(String);
      const own = new Set((await s.all('SELECT id FROM assignments WHERE student_id = ?', String(body.student_id || ''))).map((x) => x.id));
      if (!ids.length || ids.some((x) => !own.has(x))) throw new HttpError(400, 'Hausaufgaben passen nicht zum Schüler.');
      await s.batch(ids.map((x, i) => ['INSERT INTO assignment_order (assignment_id, sort) VALUES (?, ?) ON CONFLICT(assignment_id) DO UPDATE SET sort = excluded.sort', [x, i]]));
      return { ok: true };
    }
    case '/api/t/assignment/update': {
      // Hausaufgabe bearbeiten: Text, Tempo, Minuten; Noten nur bei eigener Hausaufgaben Übung (nicht Bibliothek)
      // Änderungen gehen an die Quelle: Song Baustein oder Übung. So sind sie überall gleich (alle Schüler, Bibliothek, Kurs, Song).
      const a = await s.first('SELECT a.id, a.exercise_id, e.archived, ap.part_id FROM assignments a LEFT JOIN exercises e ON e.id = a.exercise_id LEFT JOIN assignment_parts ap ON ap.assignment_id = a.id WHERE a.id = ?', String(body.id || ''));
      if (!a) throw new HttpError(404, 'Hausaufgabe nicht gefunden.');
      const ops = [['UPDATE assignments SET free_text = COALESCE(?, free_text), start_bpm = ?, target_bpm = ?, minutes_per_day = ? WHERE id = ?',
        [str(body.free_text, 300), int(body.start_bpm, 20, 400), int(body.target_bpm, 20, 400), int(body.minutes_per_day, 1, 240), a.id]]];
      const nt = body.notation ? cleanNotation(body.notation) : null, title = str(body.title, 120);
      if (a.part_id) {
        if (nt) ops.push(['INSERT INTO song_part_notation (part_id, notation) VALUES (?, ?) ON CONFLICT(part_id) DO UPDATE SET notation = excluded.notation', [a.part_id, nt]]);
        if (title) ops.push(['UPDATE song_parts SET title = ? WHERE id = ?', [title, a.part_id]]);
      } else if (a.exercise_id) {
        if (title && !a.archived) await assertFreeTitle(s, title, a.exercise_id);
        if (nt) ops.push(['UPDATE exercises SET notation = ? WHERE id = ?', [nt, a.exercise_id]]);
        const t2 = title || (a.archived ? str(body.free_text, 120) : null);
        if (t2) ops.push(['UPDATE exercises SET title = ? WHERE id = ?', [t2, a.exercise_id]]);
      }
      ops.push(logRow(who, 'update', 'assignments', a.id, 'Hausaufgabe bearbeitet'));
      await s.batch(ops);
      return { ok: true };
    }
    case '/api/t/assignment/instr': {
      // Hausaufgabe einem Instrument zuordnen (Schüler mit Schlagzeug und Gitarre)
      const m = normMode(body.instrument); if (!m) throw new HttpError(400, 'Instrument fehlt.');
      const a = await s.first('SELECT id FROM assignments WHERE id = ?', String(body.id || ''));
      if (!a) throw new HttpError(404, 'Hausaufgabe nicht gefunden.');
      await s.batch([['INSERT INTO assignment_instr (assignment_id, instrument) VALUES (?, ?) ON CONFLICT(assignment_id) DO UPDATE SET instrument = excluded.instrument', [a.id, m]], logRow(who, 'update', 'assignments', a.id, 'Instrument: ' + (m === 'guitar' ? 'Gitarre' : 'Schlagzeug'))]);
      return { ok: true };
    }
    case '/api/t/assignment/delete': {
      const a = await s.first('SELECT id, student_id, free_text FROM assignments WHERE id = ?', String(body.id || ''));
      if (!a) throw new HttpError(404, 'Hausaufgabe nicht gefunden.');
      await s.batch([
        ['DELETE FROM assignment_checks WHERE assignment_id = ?', [a.id]],
        ['DELETE FROM assignment_order WHERE assignment_id = ?', [a.id]],
        ['DELETE FROM assignment_songs WHERE assignment_id = ?', [a.id]],
        ['DELETE FROM assignment_parts WHERE assignment_id = ?', [a.id]],
        ['DELETE FROM assignment_review WHERE assignment_id = ?', [a.id]],
        ['DELETE FROM assignment_instr WHERE assignment_id = ?', [a.id]],
        ['DELETE FROM assignments WHERE id = ?', [a.id]],
        logRow(who, 'delete', 'assignments', a.id, 'Hausaufgabe entfernt' + (a.free_text ? ': ' + a.free_text.slice(0, 60) : '')),
      ]);
      await missions(s, who).sync(a.student_id);
      return { ok: true };
    }
    case '/api/t/missions': return missions(s, who).templates();
    case '/api/t/mission/save': return missions(s, who).save(body);
    case '/api/t/mission/archive': return missions(s, who).archive(body);
    case '/api/t/mission/step/add': return missions(s, who).stepAdd(body);
    case '/api/t/mission/step/delete': return missions(s, who).stepDelete(body);
    case '/api/t/mission/steps/reorder': return missions(s, who).stepsReorder(body);
    case '/api/t/mission/assign': return missions(s, who).assign(body);
    case '/api/t/mission/cancel': return missions(s, who).cancel(body);
    case '/api/t/leftovers': return countLeftovers(s); // nur lesen
    case '/api/t/leftovers/clean': {
      const found = await countLeftovers(s);
      if (body.confirm !== true || body.total !== found.total) throw new HttpError(409, 'Nicht bestätigt oder die Zahl hat sich geändert. Bitte neu zählen.');
      if (!found.total) return { removed: 0, left: found };
      return { removed: found.total, left: await cleanLeftovers(s, logRow(who, 'delete', 'leftovers', null, 'Reste gelöschter Schüler entfernt: ' + found.total)) };
    }
    case '/api/t/feed': return { feed: await s.all('SELECT at, by_role, action, entity, summary FROM log ORDER BY at DESC LIMIT 60') };
  }
  throw new HttpError(404, 'Unbekannte Aktion.');
}

// Schema einmal pro Instanz anlegen (CREATE ... IF NOT EXISTS)
const schemaReady = new WeakMap();
export function ensureSchema(env) {
  let p = schemaReady.get(env.DB);
  if (!p) {
    const stmts = (SCHEMA + SONG_SCHEMA + COURSE_SCHEMA + MISSION_SCHEMA + ROADMAP_SCHEMA + PROGRESS_SCHEMA + PUSH_SCHEMA + INSTR_SCHEMA).replace(/--[^\n]*/g, '').split(';').map((x) => x.trim()).filter(Boolean);
    p = env.DB.batch(stmts.map((q) => env.DB.prepare(q))).catch((e) => { schemaReady.delete(env.DB); throw e; });
    schemaReady.set(env.DB, p);
  }
  return p;
}

// Farben der Home Bildschirm App, Icons liegen in public/ (icon-<farbe>-180.png usw.)
export const APP_COLORS = { pink: 1, blau: 1 };
// Symbol nach Instrument: nur wer genau "Gitarre" hat, bekommt die Gitarre, alle anderen das Schlagzeug
export const APP_INSTR = { drums: 1, guitar: 1 };
export const instrIcon = (instrument) => (/^Gitarre$/.test(String(instrument || '').trim()) ? 'guitar' : 'drums');
export function manifestFor(c, name, color, instr) {
  const code = /^[A-Za-z0-9-]{8,64}$/.test(String(c || '')) ? String(c) : null;
  const nm = String(name || '').replace(/[^\p{L}\p{N} .'&+]/gu, '').trim().slice(0, 30) || 'Practice Hub';
  const sfx = (APP_INSTR[instr] ? '-' + instr : '') + (APP_COLORS[color] ? '-' + color : '');
  const m = { name: nm, short_name: nm, lang: 'de', start_url: code ? '/#c=' + code : '/', scope: '/', display: 'standalone', background_color: '#ece6de', theme_color: '#ece6de',
    icons: [{ src: `/icon${sfx}-180.png`, sizes: '180x180', type: 'image/png' }, { src: `/icon${sfx}-512.png`, sizes: '512x512', type: 'image/png' }, { src: `/icon${sfx}.svg`, sizes: 'any', type: 'image/svg+xml' }] };
  return new Response(JSON.stringify(m), { headers: { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
}

export default {
  async fetch(req, env) {
    const url0 = new URL(req.url);
    // Alles außer /api liefert die App aus (Cloudflare Assets)
    if (!url0.pathname.startsWith('/api/') && env.ASSETS) return env.ASSETS.fetch(req);
    // Manifest mit persönlichem Start Link: die Home Bildschirm App am iPhone hat einen eigenen Speicher und braucht den Code beim ersten Start
    if (url0.pathname === '/api/manifest') return manifestFor(url0.searchParams.get('c'), url0.searchParams.get('n'), url0.searchParams.get('i'), url0.searchParams.get('k'));
    await ensureSchema(env);
    const cors = corsHeaders(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    try {
      let body = {};
      if (req.method === 'POST') {
        const text = await req.text();
        if (text.length > (url.pathname === '/api/t/transcribe' ? 3000000 : 100000)) throw new HttpError(413, 'Anfrage zu groß.');
        body = text ? JSON.parse(text) : {};
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Ungültige Anfrage.');
      }
      return json(await route(env, req, url.pathname, body), 200, cors);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : (e instanceof SyntaxError ? 400 : 500);
      if (status === 500) console.error(e);
      return json({ error: status === 500 ? 'Serverfehler. Bitte später nochmal.' + (url.pathname === '/api/t/transcribe' ? ' (' + String(e && e.message || e).slice(0, 200) + ')' : '') : e.message }, status, cors);
    }
  },
  async scheduled(event, env, ctx) {
    // Stündlich: Übe Erinnerungen an Schüler. Täglich 03:17 UTC: Aufräumen, Wiederholungshausaufgaben, Song Abgleich.
    if (event && event.cron === '7 * * * *') { ctx.waitUntil(ensureSchema(env).then(() => sendStudentReminders(env)).catch((e) => console.log('Erinnerungen:', e.message))); return; }
    ctx.waitUntil(ensureSchema(env).then(() => cleanup(env)).then(() => scheduleReviews(env).catch((e) => console.log('Wiederholungen:', e.message))).then(() => syncSongs(env).catch((e) => console.log('Song Abgleich:', e.message))));
  },
};
