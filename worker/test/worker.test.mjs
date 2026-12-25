import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import worker, { cleanup, isMinor, manifestFor, instrIcon, sendStudentReminders } from '../src/index.js';
import { makeD1 } from './d1-shim.mjs';

const ORIGIN = 'https://otierdei.github.io';

function setup() {
  const env = { DB: makeD1(), TEACHER_CODE: 'LEHRER2345XY', ALLOWED_ORIGINS: ORIGIN };
  const call = async (path, body, token, ip = '1.1.1.1', origin = ORIGIN) => {
    const headers = { 'Content-Type': 'application/json', Origin: origin, 'CF-Connecting-IP': ip };
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await worker.fetch(new Request('https://w.test' + path, { method: 'POST', headers, body: JSON.stringify(body || {}) }), env);
    return { status: res.status, data: await res.json(), headers: res.headers };
  };
  return { env, call };
}

async function world() {
  const w = setup();
  const t = (await w.call('/api/login', { code: 'lehrer2345xy' })).data.token;
  const a = (await w.call('/api/t/student/save', { first_name: 'Anna', birth_year: 2013, weekday: 3, lesson_time: '16:00' }, t)).data.id;
  const b = (await w.call('/api/t/student/save', { first_name: 'Ben', birth_year: 1990, weekday: 4, lesson_time: '17:00' }, t)).data.id;
  const codeA = (await w.call('/api/t/access/create', { student_id: a, role: 'student' }, t)).data.code;
  const codeAP = (await w.call('/api/t/access/create', { student_id: a, role: 'parent', label: 'Mama' }, t)).data.code;
  const codeB = (await w.call('/api/t/access/create', { student_id: b, role: 'student' }, t)).data.code;
  const ta = (await w.call('/api/login', { code: codeA })).data.token;
  const tap = (await w.call('/api/login', { code: codeAP })).data.token;
  const tb = (await w.call('/api/login', { code: codeB })).data.token;
  const ex = (await w.call('/api/t/exercise/save', { title: 'Paradiddle Groove', category: 'Grooves', source_type: 'youtube', url: 'https://www.youtube.com/watch?v=abc', target_bpm: 96 }, t)).data.id;
  await w.call('/api/t/lesson/finish', { student_id: a, date: '2026-11-04', minutes: 45, notes_teacher: 'privat: müde', notes_shared: 'Hi Hat locker', new_assignments: [{ exercise_id: ex, target_bpm: 96, start_bpm: 80 }], new_goals: [{ title: 'Groove auf 96' }] }, t);
  await w.call('/api/t/lesson/finish', { student_id: b, date: '2026-11-05', notes_teacher: 'B privat', notes_shared: 'B geteilt', new_assignments: [{ free_text: 'Seite 12' }] }, t);
  return { ...w, t, a, b, codeA, ta, tap, tb, ex };
}

test('Ping und CORS nur für erlaubte Herkunft', async () => {
  const { call } = setup();
  const ok = await call('/api/ping', {}, null);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  const bad = await call('/api/ping', {}, null, '1.1.1.1', 'https://boese.example');
  assert.equal(bad.headers.get('Access-Control-Allow-Origin'), null);
});

test('isMinor: vorsichtig bei Grenzjahrgängen', () => {
  assert.equal(isMinor(2010, 2026), 1);
  assert.equal(isMinor(2009, 2026), 0);
  assert.equal(isMinor(null, 2026), 1);
});

test('Lehrer Login, falscher Code abgelehnt, Sperre nach 10 Fehlversuchen', async () => {
  const { call } = setup();
  assert.equal((await call('/api/login', { code: 'LEHRER2345XY' })).data.role, 'teacher');
  assert.equal((await call('/api/login', { code: 'FALSCH23456' })).status, 401);
  for (let i = 0; i < 10; i++) await call('/api/login', { code: 'FALSCH2345' + i }, null, '9.9.9.9');
  const locked = await call('/api/login', { code: 'LEHRER2345XY' }, null, '9.9.9.9');
  assert.equal(locked.status, 429);
});

test('Ohne Token kein Zugriff', async () => {
  const { call } = setup();
  assert.equal((await call('/api/home', {})).status, 401);
  assert.equal((await call('/api/home', {}, 'erfunden')).status, 401);
});

test('Schüler sieht nur eigene Daten und keine Lehrernotizen', async () => {
  const w = await world();
  const home = (await w.call('/api/home', {}, w.ta)).data;
  assert.equal(home.role, 'student');
  assert.equal(home.student.first_name, 'Anna');
  assert.equal(home.assignments.length, 1);
  assert.equal(home.lessons[0].notes_shared, 'Hi Hat locker');
  assert.equal(JSON.stringify(home).includes('privat'), false);
  assert.equal(JSON.stringify(home).includes('Ben'), false);
  assert.equal(JSON.stringify(home).includes('B geteilt'), false);
});

test('Schüler kann keine Lehrer Aktionen ausführen', async () => {
  const w = await world();
  for (const p of ['/api/t/student', '/api/t/student/save', '/api/t/access/create', '/api/t/feed', '/api/t/exercises', '/api/t/lesson/finish', '/api/t/student/delete']) {
    assert.equal((await w.call(p, { id: w.b, student_id: w.b, first_name: 'X' }, w.ta)).status, 403, p);
    assert.equal((await w.call(p, { id: w.b, student_id: w.b, first_name: 'X' }, w.tap)).status, 403, p);
  }
});

test('Übungssitzung: nur eigene Hausaufgabe, doppelte client_id zählt einmal', async () => {
  const w = await world();
  const ha = (await w.call('/api/home', {}, w.ta)).data.assignments[0];
  const hb = (await w.call('/api/home', {}, w.tb)).data.assignments[0];
  // Datum relativ zu heute (feste Daten fielen aus dem Fenster von minutes_since, rot seit Dezember 2026)
  const day = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const s = { client_id: 'c1', assignment_id: ha.id, started_at: day + 'T15:00:00Z', ended_at: day + 'T15:12:00Z', local_date: day, seconds: 720, bpm_reached: 84, feeling: 4 };
  assert.equal((await w.call('/api/session/add', s, w.ta)).status, 200);
  assert.equal((await w.call('/api/session/add', s, w.ta)).data.duplicate, true);
  assert.equal((await w.call('/api/session/add', { ...s, client_id: 'c2', assignment_id: hb.id }, w.ta)).status, 403);
  assert.equal((await w.call('/api/session/add', { ...s, client_id: 'c3' }, w.tap)).status, 403, 'Eltern dürfen nicht schreiben');
  assert.equal((await w.call('/api/session/add', s, w.tb)).status, 403, 'fremde Hausaufgabe');
  assert.equal((await w.call('/api/session/add', { ...s, assignment_id: hb.id }, w.tb)).status, 409, 'fremde client_id');
  const home = (await w.call('/api/home', {}, w.ta)).data;
  assert.equal(home.sessions.length, 1);
  assert.equal(home.sessions[0].exercise_id, w.ex);
  const ov = (await w.call('/api/home', {}, w.t)).data.students.find((x) => x.id === w.a);
  assert.equal(ov.minutes_since, 12);
});

test('Zwischenstand: gleiche client_id wächst, Speichern ergänzt Gefühl, Lehrer korrigiert Sekunden', async () => {
  const w = await world();
  const ha = (await w.call('/api/home', {}, w.ta)).data.assignments[0];
  const s = { client_id: 'd1', assignment_id: ha.id, started_at: '2026-11-05T15:00:00Z', ended_at: '2026-11-05T15:01:00Z', local_date: '2026-11-05', seconds: 60, draft: true, feeling: 5, note: 'nicht übernehmen' };
  assert.equal((await w.call('/api/session/add', s, w.ta)).status, 200);
  let x = (await w.call('/api/home', {}, w.ta)).data.sessions[0];
  assert.equal(x.seconds, 60); assert.equal(x.feeling, null, 'Zwischenstand ohne Gefühl'); assert.equal(x.note, null);
  await w.call('/api/session/add', { ...s, seconds: 240, ended_at: '2026-11-05T15:04:00Z' }, w.ta);
  await w.call('/api/session/add', { ...s, seconds: 120 }, w.ta);
  x = (await w.call('/api/home', {}, w.ta)).data.sessions;
  assert.equal(x.length, 1, 'eine Sitzung'); assert.equal(x[0].seconds, 240, 'Sekunden wachsen nur');
  await w.call('/api/session/add', { ...s, draft: false, seconds: 300, feeling: 4, bpm_reached: 90, note: 'lief gut' }, w.ta);
  x = (await w.call('/api/home', {}, w.ta)).data.sessions[0];
  assert.equal(x.seconds, 300); assert.equal(x.feeling, 4); assert.equal(x.bpm_reached, 90); assert.equal(x.note, 'lief gut');
  assert.equal((await w.call('/api/t/session/seconds', { id: x.id, seconds: 330 }, w.ta)).status, 403, 'nur Lehrer');
  assert.equal((await w.call('/api/t/session/seconds', { id: x.id, seconds: 330 }, w.t)).status, 200);
  assert.equal((await w.call('/api/home', {}, w.ta)).data.sessions[0].seconds, 330);
});

test('Hausaufgabe abhaken nur eigene', async () => {
  const w = await world();
  const ha = (await w.call('/api/home', {}, w.ta)).data.assignments[0];
  assert.equal((await w.call('/api/assignment/toggle', { id: ha.id, done: true }, w.tb)).status, 403);
  assert.equal((await w.call('/api/assignment/toggle', { id: ha.id, done: true }, w.ta)).status, 200);
  const after = (await w.call('/api/home', {}, w.ta)).data.assignments[0];
  assert.equal(after.status, 'offen', 'Schüler Haken schließt die Aufgabe nicht');
  assert.ok(after.student_done_at, 'Schüler Haken ist gespeichert');
  const t = (await w.call('/api/t/student', { id: w.a }, w.t)).data.assignments.find((x) => x.id === ha.id);
  assert.ok(t.student_done_at, 'Lehrer sieht den Schüler Haken');
  await w.call('/api/assignment/toggle', { id: ha.id, done: false }, w.ta);
  assert.equal((await w.call('/api/home', {}, w.ta)).data.assignments[0].student_done_at, null);
});

test('Eltern sehen Kind lesend und geben Einwilligung; minderjähriger Schüler nicht', async () => {
  const w = await world();
  const home = (await w.call('/api/home', {}, w.tap)).data;
  assert.equal(home.role, 'parent');
  assert.equal(home.consent, null);
  assert.equal((await w.call('/api/consent', { version: home.consentVersion }, w.ta)).status, 403);
  assert.equal((await w.call('/api/consent', { version: 'alt' }, w.tap)).status, 400);
  assert.equal((await w.call('/api/consent', { version: home.consentVersion }, w.tap)).status, 200);
  assert.ok((await w.call('/api/home', {}, w.tap)).data.consent);
  const adult = (await w.call('/api/home', {}, w.tb)).data;
  assert.equal((await w.call('/api/consent', { version: adult.consentVersion }, w.tb)).status, 200, 'Erwachsener willigt selbst ein');
});

test('Link sperren meldet Geräte ab', async () => {
  const w = await world();
  const acc = (await w.call('/api/t/student', { id: w.a }, w.t)).data.access.find((x) => x.role === 'student');
  await w.call('/api/t/access/revoke', { id: acc.id }, w.t);
  assert.equal((await w.call('/api/home', {}, w.ta)).status, 401);
  assert.equal((await w.call('/api/login', { code: w.codeA })).status, 401);
});

test('Archivierter Schüler kann sich nicht anmelden; Aufräumen löscht nach 12 Monaten', async () => {
  const w = await world();
  await w.call('/api/t/student/save', { id: w.a, first_name: 'Anna', birth_year: 2013, status: 'archiviert' }, w.t);
  assert.equal((await w.call('/api/home', {}, w.ta)).status, 401);
  w.env.DB.raw.prepare('UPDATE students SET archived_at = ? WHERE id = ?').run('2025-01-01T00:00:00Z', w.a);
  const r = await cleanup(w.env);
  assert.equal(r.deletedStudents, 1);
  for (const tbl of ['students', 'access', 'lessons', 'assignments', 'goals', 'practice_sessions']) {
    const n = w.env.DB.raw.prepare(`SELECT COUNT(*) AS n FROM ${tbl} WHERE ${tbl === 'students' ? 'id' : 'student_id'} = ?`).get(w.a).n;
    assert.equal(n, 0, tbl);
  }
  assert.equal((await w.call('/api/t/student', { id: w.b }, w.t)).status, 200, 'Ben bleibt');
});

test('Lehrer Akte enthält private Notiz, Stunde beenden schließt Aufgaben und Ziele', async () => {
  const w = await world();
  const file = (await w.call('/api/t/student', { id: w.a }, w.t)).data;
  assert.equal(file.lessons[0].notes_teacher, 'privat: müde');
  const goal = file.goals[0];
  const asg = file.assignments[0];
  await w.call('/api/t/lesson/finish', { student_id: w.a, close_assignments: [asg.id], goals_reached: [goal.id], new_assignments: [{ free_text: 'Fill Seite 23' }] }, w.t);
  const f2 = (await w.call('/api/t/student', { id: w.a }, w.t)).data;
  assert.equal(f2.lessons.length, 2);
  assert.equal(f2.goals[0].status, 'erreicht');
  assert.equal(f2.assignments.find((x) => x.id === asg.id).status, 'erledigt');
  assert.equal(f2.assignments.filter((x) => x.status === 'offen').length, 1);
});

test('Übung nur mit https Link', async () => {
  const w = await world();
  assert.equal((await w.call('/api/t/exercise/save', { title: 'X', url: 'javascript:alert(1)' }, w.t)).status, 400);
  assert.equal((await w.call('/api/t/exercise/save', { title: 'Buch', book_ref: 'Stick Control S. 5' }, w.t)).status, 200);
});

test('Kaputtes JSON gibt 400, unbekannte Aktion 404', async () => {
  const { env } = setup();
  const res = await worker.fetch(new Request('https://w.test/api/login', { method: 'POST', body: '{kaputt' }), env);
  assert.equal(res.status, 400);
  const w = await world();
  assert.equal((await w.call('/api/t/gibtsnicht', {}, w.t)).status, 404);
});

test('Steckbrief nur für Lehrer, Instrument für Schüler sichtbar', async () => {
  const w = await world();
  await w.call('/api/t/student/save', { id: w.a, first_name: 'Anna', birth_year: 2013, instrument: 'Gitarre', profile_note: 'GEHEIMER STECKBRIEF' }, w.t);
  const home = (await w.call('/api/home', {}, w.ta)).data;
  assert.equal(home.student.instrument, 'Gitarre');
  assert.equal(JSON.stringify(home).includes('GEHEIMER'), false);
  assert.equal(JSON.stringify((await w.call('/api/home', {}, w.tap)).data).includes('GEHEIMER'), false);
  assert.equal((await w.call('/api/t/student', { id: w.a }, w.t)).data.student.profile_note, 'GEHEIMER STECKBRIEF');
});

test('Beat wird geprüft und kommt beim Schüler an', async () => {
  const w = await world();
  assert.equal((await w.call('/api/t/exercise/save', { title: 'Kaputt', notation: '{nein' }, w.t)).status, 400);
  const ex = (await w.call('/api/t/exercise/save', { title: 'Rock Beat', notation: { sig: '4/4', bars: 1, bpm: 90, tracks: { hh: [0, 2, 4, 6, 8, 10, 12, 14, 99, -1], sn: [4, 12], bd: [0, 8, 8], xx: [1] } } }, w.t)).data.id;
  const list = (await w.call('/api/t/exercises', {}, w.t)).data.exercises;
  const e = list.find((x) => x.id === ex);
  assert.equal(e.source_type, 'noten');
  const n = JSON.parse(e.notation);
  assert.deepEqual(n.tracks.hh, [0, 2, 4, 6, 8, 10, 12, 14]);
  assert.deepEqual(n.tracks.bd, [0, 8]);
  assert.equal(n.tracks.xx, undefined);
  await w.call('/api/t/lesson/finish', { student_id: w.a, new_assignments: [{ exercise_id: ex }] }, w.t);
  const home = (await w.call('/api/home', {}, w.ta)).data;
  assert.ok(home.assignments.some((a) => a.notation && JSON.parse(a.notation).bpm === 90));
});

test('Import alter Stunden: nur Lehrer, privat, ohne Protokollflut', async () => {
  const w = await world();
  const lessons = [{ date: '2023-02-02', notes_teacher: 'Sticks halten' }, { date: 'kaputt', notes_teacher: 'x' }, { date: '2023-02-09', notes_teacher: 'Metronom' }];
  assert.equal((await w.call('/api/t/import/lessons', { student_id: w.a, lessons }, w.ta)).status, 403);
  assert.equal((await w.call('/api/t/import/lessons', { student_id: w.a, lessons }, w.t)).data.imported, 2);
  const home = (await w.call('/api/home', {}, w.ta)).data;
  assert.equal(JSON.stringify(home).includes('Sticks halten'), false);
  const feed = (await w.call('/api/t/feed', {}, w.t)).data.feed.filter((f) => f.action === 'import');
  assert.equal(feed.length, 1);
});

test('Song Chart: 16 Takte, Teile, Wiederholungen; Gitarre wird geprüft', async () => {
  const w = await world();
  const id = (await w.call('/api/t/exercise/save', { title: 'Song', notation: { sig: '4/4', bars: 16, tracks: { bd: [0, 255, 256] }, marks: { 0: 'Intro', 4: 'Refrain', 20: 'zu weit' }, repeat: [0, 1, 2, 99] } }, w.t)).data.id;
  const e = (await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === id);
  const n = JSON.parse(e.notation);
  assert.equal(n.bars, 16); assert.deepEqual(n.tracks.bd, [0, 255]); assert.deepEqual(n.marks, { 0: 'Intro', 4: 'Refrain' }); assert.deepEqual(n.repeat, [1, 2]);
  const g = (await w.call('/api/t/exercise/save', { title: 'Gitarre', notation: { kind: 'guitar', capo: 2, chords: ['G', 'D', 'Em', 'C'], strum: { sub: 8, bars: 1, cells: ['D', '', 'D', 'U', 'Z', 'U', 'D', 'U'] }, tab: { bars: 1, notes: [[0, 0, 3], [0, 0, 5], [7, 1, 1], [5, 2, 30]] } } }, w.t)).data.id;
  const ge = JSON.parse((await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === g).notation);
  assert.equal(ge.kind, 'guitar'); assert.equal(ge.capo, 2); assert.deepEqual(ge.strum.cells, ['D', '', 'D', 'U', '', 'U', 'D', 'U']); assert.deepEqual(ge.tab.notes, [[0, 0, 3]]);
  assert.equal((await w.call('/api/t/exercise/save', { title: 'M', source_type: 'musora', url: 'https://app.musora.com/playlists/1' }, w.t)).status, 200);
});

// ---------- Songs aus Drive ----------
import { parseSongName, LIEDER_ROOT } from '../src/songs.js';
const entry = (id, name, folder) => `<div class="flip-entry" id="entry-${id}"><a href="https://drive.google.com/${folder ? 'drive/folders/' + id : 'file/d/' + id + '/view'}"><div class="flip-entry-title">${name}</div></a></div>`;
const DRIVE = {
  [LIEDER_ROOT]: entry('de', 'Deutsch', 1) + entry('en', 'English', 1) + entry('sets', 'Lieder sets', 1) + entry('x', 'Vorlage.docx'),
  de: entry('f1', 'Der Sieg gehört dir allein - A - 81.pdf') + entry('f2', 'Der Sieg gehört dir allein - G.pdf') + entry('f3', 'Gott der Wunder - E.pdf') + entry('sub', 'Weihnachten', 1),
  en: entry('f4', 'All Day-B 122.pdf') + entry('f5', 'Alive - C.pdf'),
  sets: entry('s1', 'Sonntag, 08.11.2099', 1) + entry('s0', 'Samstag, 07.11.2099', 1) + entry('s2', 'Sonntag, 15.11.2099', 1),
  s0: entry('q1', '1. Alive - C.pdf'),
  s2: entry('q2', '1. All Day-B 122.pdf'),
  s1: entry('p1', '2. Gott der Wunder - E.pdf') + entry('p2', '1. Der Sieg gehört dir allein - A - 81.pdf') + entry('p3', '5. Tempel-A.pdf'),
};
function stubDrive() {
  const orig = globalThis.fetch;
  globalThis.fetch = async (u) => { const id = new URL(u).searchParams.get('id'); return new Response(DRIVE[id] || '', { status: DRIVE[id] ? 200 : 404 }); };
  return () => { globalThis.fetch = orig; };
}

test('Songnamen werden zerlegt', () => {
  assert.deepEqual(parseSongName('1. Der Sieg gehört dir allein - A - 81.pdf'), { title: 'Der Sieg gehört dir allein', key: 'A', bpm: 81, kind: 'pdf' });
  assert.deepEqual(parseSongName('All Day-B 122.pdf'), { title: 'All Day', key: 'B', bpm: 122, kind: 'pdf' });
  assert.equal(parseSongName('5. Schaffe Raum-A.pdf').title, 'Schaffe Raum');
});

test('Abgleich, Bibliothek, Sonntag nur für Lobpreis, Meine Setlist, Bausteine', async () => {
  const w = await world(); const restore = stubDrive();
  try {
    const r = await w.call('/api/t/songs/sync', {}, w.t);
    assert.equal(r.status, 200); assert.equal(r.data.files, 5); assert.equal(r.data.sundays, 3);
    let home = (await w.call('/api/songs', {}, w.ta)).data;
    assert.equal(home.songs.length, 4, 'zwei Tonarten = ein Song');
    assert.equal(home.weekend, null, 'Anna spielt nicht im Lobpreis');
    assert.deepEqual(home.songs.find((x) => x.title === 'Der Sieg gehört dir allein').keys.sort(), ['A', 'G']);
    await w.call('/api/t/student/worship', { id: w.a, on: true }, w.t);
    home = (await w.call('/api/songs', {}, w.ta)).data;
    assert.equal(home.weekend.key, '2099-11-08');
    assert.equal(home.weekend.sat.date, '2099-11-07', 'Samstag ist eine eigene Setlist');
    assert.deepEqual(home.weekend.sat.items.map((i) => i.title), ['Alive']);
    assert.equal(home.weekend.sun.date, '2099-11-08');
    assert.deepEqual(home.weekend.sun.items.map((i) => i.title), ['Der Sieg gehört dir allein', 'Gott der Wunder', 'Tempel']);
    assert.ok(home.weekend.sun.items[0].song_id, 'Sonntagssong ist mit der Bibliothek verknüpft');
    assert.equal(home.weekend.answer, null, 'Anna muss erst antworten');
    assert.equal((await w.call('/api/songs', {}, w.tb)).data.weekend, null, 'Ben sieht keine Setlist');
    // Frage: spielst du am Samstag, Sonntag oder nicht (Otis Wunsch 30.11.2026)
    assert.equal((await w.call('/api/my/setlist', { weekend: '2099-11-08', answer: 'sat' }, w.tb)).status, 403, 'Ben ist nicht im Lobpreis');
    assert.equal((await w.call('/api/my/setlist', { weekend: '2099-11-08', answer: 'vielleicht' }, w.ta)).status, 400);
    assert.equal((await w.call('/api/my/setlist', { weekend: '2099-11-08', answer: 'no' }, w.ta)).status, 200);
    assert.equal((await w.call('/api/songs', {}, w.ta)).data.weekend.answer, 'no');
    await w.call('/api/my/setlist', { weekend: '2099-11-08', answer: 'sun' }, w.ta);
    assert.equal((await w.call('/api/songs', {}, w.ta)).data.weekend.answer, 'sun', 'Antwort lässt sich ändern');
    assert.equal((await w.call('/api/songs', {}, w.t)).data.weekend.sat.items.length, 1, 'Lehrer sieht beide Setlists');
    const sid = home.songs[0].id;
    assert.equal((await w.call('/api/my/song', { song_id: sid, on: true }, w.ta)).status, 200);
    assert.deepEqual((await w.call('/api/songs', {}, w.ta)).data.mine, [sid]);
    assert.deepEqual((await w.call('/api/songs', {}, w.tb)).data.mine, [], 'Setlist ist pro Schüler');
    assert.equal((await w.call('/api/my/song', { song_id: sid, on: true }, w.tap)).status, 403, 'Eltern bauen keine Setlist');
    assert.equal((await w.call('/api/t/song/part/save', { song_id: sid, title: 'Groove Vers', url: 'youtu.be/abcdefghijk' }, w.ta)).status, 403);
    await w.call('/api/t/song/part/save', { song_id: sid, title: 'Groove Vers', url: 'youtu.be/abcdefghijk' }, w.t);
    const det = (await w.call('/api/song', { id: sid }, w.ta)).data;
    assert.equal(det.parts[0].title, 'Groove Vers'); assert.equal(det.parts[0].url, 'https://youtu.be/abcdefghijk');
    assert.ok(det.files.length >= 1);
    assert.equal((await w.call('/api/t/student', { id: w.a }, w.t)).data.worship, true);
  } finally { restore(); }
});
test('Songnamen mit Bindestrichen statt Leerzeichen', () => {
  assert.deepEqual(parseSongName('Du-allein-rettest-mich-E.pdf'), { title: 'Du allein rettest mich', key: 'E', bpm: null, kind: 'pdf' });
  assert.equal(parseSongName('o-praise-the-name-anastasis-C-2.pdf').title, 'O praise the name anastasis');
  assert.equal(parseSongName('After Your Heart-chords-G-2.pdf').title, 'After Your Heart');
});
test('Eigene Ziele für alle Schüler, nur eigene änderbar', async () => {
  const w = await world();
  assert.equal((await w.call('/api/home', {}, w.ta)).data.canGoal, true);
  assert.equal((await w.call('/api/goal/add', { title: 'Mein Ziel' }, w.ta)).status, 200, 'auch mit 13');
  const r = await w.call('/api/goal/add', { title: 'Paradiddle auf 100' }, w.tb);
  assert.equal((await w.call('/api/goal/toggle', { id: r.data.id }, w.tb)).data.status, 'erreicht');
  assert.equal((await w.call('/api/goal/toggle', { id: r.data.id }, w.ta)).status, 404, 'fremdes Ziel nicht änderbar');
  assert.equal((await w.call('/api/goal/add', { title: 'x' }, w.tap)).status, 403, 'Eltern nicht');
  const g = (await w.call('/api/t/student', { id: w.b }, w.t)).data.goals;
  assert.ok(g.some((x) => x.title === 'Paradiddle auf 100' && x.status === 'erreicht'), 'Lehrer sieht das Ziel');
});

test('Kurs: Import, Lektion zuweisen und abhaken, Level, Rechte', async () => {
  const w = await world();
  const seed = { course: 'drums', levels: [{ level: 1, name: 'Starter' }, { level: 2, name: 'Beat Builder' }],
    lessons: [{ num: 1, level: 1, title: 'Namen des Drumsets', items: [{ kind: 'text', title: 'Bassdrum, Snare, Hi Hat' }] },
      { num: 2, level: 1, title: 'Beat 1', items: [{ kind: 'video', title: 'Beat 1 erklärt', url: 'https://youtu.be/abcdefghijk' }] },
      { num: 3, level: 2, title: 'Fill 1', items: [{ kind: 'song', title: 'Yellow', song_title: 'Yellow' }] }] };
  assert.equal((await w.call('/api/t/course/import', seed, w.ta)).status, 403, 'Schüler darf nicht importieren');
  assert.equal((await w.call('/api/t/course/import', seed, w.t)).data.lessons, 3);
  assert.equal((await w.call('/api/t/course/import', seed, w.t)).status, 409, 'kein doppelter Import');
  let c = (await w.call('/api/course', {}, w.ta)).data;
  assert.equal(c.lessons.length, 3); assert.equal(c.level.level, 1); assert.equal(c.level.done, 0);
  const [l1, l2, l3] = c.lessons;
  assert.equal((await w.call('/api/t/course/assign', { student_id: w.a, lesson_id: l1.id, status: 'offen' }, w.ta)).status, 403);
  await w.call('/api/t/course/assign', { student_id: w.a, lesson_id: l1.id, status: 'fertig' }, w.t);
  await w.call('/api/t/course/assign', { student_id: w.a, lesson_id: l2.id, status: 'fertig' }, w.t);
  await w.call('/api/t/course/assign', { student_id: w.a, lesson_id: l3.id, status: 'offen' }, w.t);
  c = (await w.call('/api/course', {}, w.ta)).data;
  assert.equal(c.level.level, 2, 'Level 1 komplett, jetzt Level 2'); assert.equal(c.progress[l3.id].status, 'offen');
  assert.deepEqual((await w.call('/api/course', {}, w.tb)).data.progress, {}, 'Fortschritt ist pro Schüler');
  assert.equal((await w.call('/api/course', { student_id: w.a }, w.t)).data.level.level, 2, 'Lehrer sieht Annas Level');
  const it = await w.call('/api/t/course/item/save', { lesson_id: l3.id, kind: 'video', title: 'Fill 1 langsam', url: 'youtu.be/abcdefghijk' }, w.t);
  assert.equal(it.status, 200);
  assert.equal((await w.call('/api/course', {}, w.ta)).data.lessons[2].items.length, 2);
  await w.call('/api/t/course/assign', { student_id: w.a, lesson_id: l3.id, status: null }, w.t);
  assert.equal((await w.call('/api/course', {}, w.ta)).data.progress[l3.id], undefined);
});

test('App: keine doppelten Funktionsnamen in index.html', async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8');
  const names = [...html.matchAll(/^(?:async )?function ([A-Za-z0-9_]+)/gm)].map((m) => m[1]);
  const dup = names.filter((n, i) => names.indexOf(n) !== i);
  assert.deepEqual(dup, [], 'doppelt: ' + dup.join(', '));
});
test('Lehrer trägt Einwilligung der Eltern ein', async () => {
  const w = await world();
  assert.equal((await w.call('/api/t/consent', { student_id: w.a }, w.ta)).status, 403);
  assert.equal((await w.call('/api/t/consent', { student_id: w.a, how: 'schriftlich' }, w.t)).status, 200);
  assert.ok((await w.call('/api/home', {}, w.ta)).data.consent, 'Anna gilt als eingewilligt');
  const c = (await w.call('/api/t/student', { id: w.a }, w.t)).data.consents[0];
  assert.equal(c.access_id, 'lehrer'); assert.match(c.version_text, /von Oti bestätigt: schriftlich/);
});
test('Kurs: eigene Unterlagen sieht nur der Lehrer', async () => {
  const w = await world();
  await w.call('/api/t/course/import', { course: 'drums', levels: [{ level: 1, name: 'Starter' }], lessons: [{ num: 1, level: 1, title: 'Beat 1', items: [{ kind: 'material', title: 'Rock Beats 1-5.pdf', notes: 'Ordner Drum RAUM' }, { kind: 'text', title: 'Hi Hat Achtel' }] }] }, w.t);
  assert.equal((await w.call('/api/course', {}, w.t)).data.lessons[0].items.length, 2);
  const st = (await w.call('/api/course', {}, w.ta)).data.lessons[0].items;
  assert.deepEqual(st.map((i) => i.kind), ['text'], 'Schüler sieht keine Unterlagen');
  assert.equal((await w.call('/api/course', {}, w.tap)).data.lessons[0].items.length, 1, 'Eltern auch nicht');
});
test('Kurs: Übung mit Noten (3/4, Handsatz) in einer Lektion', async () => {
  const w = await world();
  const ex = (await w.call('/api/t/exercise/save', { title: 'Walzer Beat', category: 'Kurs L16', notation: { v: 2, sig: '3/4', bars: 1, bpm: 90, tracks: { hh: [0, 2, 4, 6, 8, 10], sn: [4, 8], bd: [0, 12, 99] }, stick: { 0: 'R', 2: 'L', 4: 'K', 5: 'X' } } }, w.t)).data.id;
  await w.call('/api/t/course/import', { course: 'drums', levels: [{ level: 1, name: 'Starter' }], lessons: [{ num: 1, level: 1, title: '3/4', items: [] }] }, w.t);
  const l = (await w.call('/api/course', {}, w.t)).data.lessons[0];
  assert.equal((await w.call('/api/t/course/item/save', { lesson_id: l.id, kind: 'exercise', title: 'x', exercise_id: 'gibtsnicht' }, w.t)).status, 404);
  assert.equal((await w.call('/api/t/course/item/save', { lesson_id: l.id, kind: 'exercise', title: 'Walzer Beat', exercise_id: ex }, w.t)).status, 200);
  const it = (await w.call('/api/course', {}, w.ta)).data.lessons[0].items[0];
  const n = JSON.parse(it.exercise.notation);
  assert.equal(n.sig, '3/4'); assert.deepEqual(n.tracks.bd, [0], 'Schritte außerhalb von 12 fliegen raus');
  assert.deepEqual(n.stick, { 0: 'R', 2: 'L', 4: 'K' }, 'nur R, L und K');
});

test('Stunde: eine pro Tag, keine doppelte Hausaufgabe, Zusammenführen', async () => {
  const w = await world();
  const r1 = await w.call('/api/t/lesson/finish', { student_id: w.b, date: '2026-10-01', minutes: 40, notes_teacher: 'Flam Übung\nRL KK', new_assignments: [{ free_text: 'RL KK Übung' }] }, w.t);
  const r2 = await w.call('/api/t/lesson/finish', { student_id: w.b, date: '2026-10-01', minutes: 40, notes_teacher: 'flam übung\nAllelujah weiter', new_assignments: [{ free_text: 'rl kk übung ' }, { free_text: 'Allelujah' }] }, w.t);
  assert.equal(r2.data.id, r1.data.id, 'gleicher Tag = gleiche Stunde'); assert.equal(r2.data.merged, true);
  assert.deepEqual(r2.data.skipped, ['rl kk übung'], 'doppelte Hausaufgabe übersprungen');
  const f = (await w.call('/api/t/student', { id: w.b }, w.t)).data;
  const day = f.lessons.filter((l) => l.date === '2026-10-01');
  assert.equal(day.length, 1); assert.equal(day[0].notes_teacher, 'Flam Übung\nRL KK\nAllelujah weiter');
  assert.equal(f.assignments.filter((a) => /kk/i.test(a.free_text || '')).length, 1);
  // Altbestand: zwei Stunden am selben Tag direkt in der Datenbank, dann zusammenführen
  w.env.DB.raw.exec("INSERT INTO lessons (id, student_id, date, minutes, notes_teacher, created_at) VALUES ('x1', '" + w.b + "', '2026-11-04', 40, 'A', '2026-11-04T10:00:00Z'), ('x2', '" + w.b + "', '2026-11-04', 40, 'B', '2026-11-04T10:05:00Z')");
  assert.equal((await w.call('/api/t/lessons/merge', { keep_id: 'x2' }, w.ta)).status, 403);
  const m = await w.call('/api/t/lessons/merge', { keep_id: 'x2' }, w.t);
  assert.equal(m.data.merged, 1); assert.equal(m.data.notes_teacher, 'B\nA');
});

test('Beat direkt in der Stunde: Übung mit Noten, Tempo von bis, Bibliothek nur auf Wunsch', async () => {
  const w = await world();
  const beat = { v: 2, sig: '4/4', bars: 1, bpm: 50, tracks: { hh: [0, 2, 4, 6, 8, 10, 12, 14], sn: [4, 12], bd: [0, 8] } };
  await w.call('/api/t/lesson/finish', { student_id: w.b, date: '2026-10-02', new_assignments: [{ free_text: 'Groove A', notation: beat, start_bpm: 50, target_bpm: 70 }, { free_text: 'Groove B', notation: beat, save_library: true }] }, w.t);
  const a = (await w.call('/api/home', {}, w.tb)).data.assignments;
  const ga = a.find((x) => x.free_text === 'Groove A');
  assert.ok(ga.notation, 'Schüler sieht Noten'); assert.equal(ga.start_bpm, 50); assert.equal(ga.target_bpm, 70);
  const lib = (await w.call('/api/t/exercises', {}, w.t)).data.exercises.map((e) => e.title);
  assert.ok(lib.includes('Groove B') && !lib.includes('Groove A'), 'nur B in der Bibliothek');
});

test('Songs: Unterricht Song, Links mit Versionen, Song als Hausaufgabe, gespielt von', async () => {
  const w = await world();
  const sid = (await w.call('/api/t/song/create', { title: 'Yellow' }, w.t)).data.id;
  assert.equal((await w.call('/api/t/song/create', { title: 'Yellow' }, w.ta)).status, 403);
  const add = await w.call('/api/t/song/links/add', { song_id: sid, lines: 'Easy | https://youtu.be/aaaaaaaaaaa\nOriginal: youtu.be/bbbbbbbbbbb\nhttps://youtu.be/ccccccccccc\nkein link' }, w.t);
  assert.equal(add.data.added, 3);
  const r = await w.call('/api/t/lesson/finish', { student_id: w.a, date: '2026-10-03', new_assignments: [{ song_id: sid, version: 'Easy' }, { song_id: sid, version: 'Easy' }] }, w.t);
  assert.deepEqual(r.data.skipped, ['Yellow (Easy)'], 'gleiche Version nur einmal offen');
  const a = (await w.call('/api/home', {}, w.ta)).data.assignments.find((x) => x.song_id === sid);
  assert.equal(a.song_version, 'Easy'); assert.equal(a.free_text, 'Yellow (Easy)');
  const d = (await w.call('/api/song', { id: sid }, w.ta)).data;
  assert.deepEqual(d.links.map((l) => l.version), ['Easy', 'Original', 'Original']);
  assert.deepEqual(d.playedBy, [], 'Schüler sieht nicht, wer den Song spielt');
  assert.deepEqual((await w.call('/api/song', { id: sid }, w.t)).data.playedBy, ['Anna']);
  assert.ok((await w.call('/api/songs', {}, w.ta)).data.songs.some((x) => x.id === sid && x.lang === 'unterricht'));
  assert.ok((await w.call('/api/t/song/candidates', {}, w.t)).status === 200);
});

test('Absagen: drei Arten, eine pro Tag, rückgängig, nur Lehrer', async () => {
  const w = await world();
  assert.equal((await w.call('/api/t/cancel', { student_id: w.a, date: '2026-11-06', kind: 'schueler' }, w.ta)).status, 403);
  await w.call('/api/t/cancel', { student_id: w.a, date: '2026-11-06', kind: 'schueler' }, w.t);
  await w.call('/api/t/cancel', { student_id: w.a, date: '2026-11-06', kind: 'kurzfristig' }, w.t);
  let c = (await w.call('/api/t/student', { id: w.a }, w.t)).data.cancellations;
  assert.equal(c.length, 1); assert.equal(c[0].kind, 'kurzfristig');
  await w.call('/api/t/cancel', { student_id: w.a, date: '2026-11-06', undo: true }, w.t);
  assert.equal((await w.call('/api/t/student', { id: w.a }, w.t)).data.cancellations.length, 0);
  assert.ok(Array.isArray((await w.call('/api/home', {}, w.t)).data.cancellations));
});

test('Kurs: leeres Level entfernen, Level rücken nach', async () => {
  const w = await world();
  await w.call('/api/t/course/import', { course: 'drums', levels: [{ level: 1, name: 'A' }, { level: 2, name: 'B' }, { level: 3, name: 'C' }], lessons: [{ num: 1, level: 1, title: 'x', items: [] }, { num: 2, level: 3, title: 'y', items: [] }] }, w.t);
  assert.equal((await w.call('/api/t/course/level/remove', { level: 1 }, w.t)).status, 409);
  assert.equal((await w.call('/api/t/course/level/remove', { level: 2 }, w.t)).status, 200);
  const c = (await w.call('/api/course', {}, w.ta)).data;
  assert.deepEqual(c.levels.map((l) => l.level + l.name), ['1A', '2C']);
  assert.equal(c.lessons.find((l) => l.title === 'y').level, 2);
});

test('Hausaufgabe bearbeiten: Tempo, Text, Noten nur bei eigener Übung', async () => {
  const w = await world();
  const beat = { v: 2, sig: '4/4', bars: 1, bpm: 60, tracks: { sn: [0] } };
  await w.call('/api/t/lesson/finish', { student_id: w.b, date: '2026-10-04', new_assignments: [{ free_text: 'Beat X', notation: beat, start_bpm: 60, target_bpm: 80 }] }, w.t);
  let a = (await w.call('/api/t/student', { id: w.b }, w.t)).data.assignments.find((x) => x.free_text === 'Beat X');
  assert.equal((await w.call('/api/t/assignment/update', { id: a.id, start_bpm: 70 }, w.tb)).status, 403);
  await w.call('/api/t/assignment/update', { id: a.id, free_text: 'Beat Y', start_bpm: 70, target_bpm: 100, minutes_per_day: 15, notation: { ...beat, tracks: { sn: [0, 8] } } }, w.t);
  a = (await w.call('/api/home', {}, w.tb)).data.assignments.find((x) => x.id === a.id);
  assert.equal(a.free_text, 'Beat Y'); assert.equal(a.start_bpm, 70); assert.equal(a.target_bpm, 100); assert.equal(a.minutes_per_day, 15);
  assert.deepEqual(JSON.parse(a.notation).tracks.sn, [0, 8]);
});

test('Bibliothek: kein Name doppelt, auch beim Beat aus der Stunde', async () => {
  const w = await world();
  const id = (await w.call('/api/t/exercise/save', { title: 'Beat 1', category: 'Grooves' }, w.t)).data.id;
  let r = await w.call('/api/t/exercise/save', { title: '  beat   1 ', category: 'Fills' }, w.t);
  assert.equal(r.status, 409); assert.match(r.data.error, /Beat 1/);
  assert.equal((await w.call('/api/t/exercise/save', { id, title: 'Beat 1', category: 'Grooves', target_bpm: 90 }, w.t)).status, 200);
  const beat = { v: 2, sig: '4/4', bars: 1, bpm: 60, tracks: { sn: [0] } };
  r = await w.call('/api/t/lesson/finish', { student_id: w.b, date: '2026-10-05', new_assignments: [{ free_text: 'Beat 1', notation: beat, save_library: true }] }, w.t);
  assert.equal(r.status, 409);
  assert.equal((await w.call('/api/t/lesson/finish', { student_id: w.b, date: '2026-10-05', new_assignments: [{ free_text: 'Beat 1', notation: beat }] }, w.t)).status, 200);
  await w.call('/api/t/exercise/archive', { id }, w.t);
  assert.equal((await w.call('/api/t/exercise/save', { title: 'Beat 1' }, w.t)).status, 200);
});

test('Notenbild transkribieren: ohne Schlüssel 503, mit Schlüssel Beats, Baustein speichert Noten', async () => {
  const w = await world();
  const img = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal((await w.call('/api/t/transcribe', { image: img }, w.t)).status, 503);
  w.env.ANTHROPIC_API_KEY = 'test';
  assert.equal((await w.call('/api/t/transcribe', { image: img }, w.ta)).status, 403);
  assert.equal((await w.call('/api/t/transcribe', { image: 'nein' }, w.t)).status, 400);
  const orig = globalThis.fetch; let sent;
  globalThis.fetch = async (u, o) => { sent = { u, body: JSON.parse(o.body), key: o.headers['x-api-key'] }; return new Response(JSON.stringify({ content: [{ type: 'text', text: 'Hier:\n{"beats":[{"title":"1)","sig":"4/4","bars":1,"tracks":{"hh":[0,2,4,6,8,10,12,14],"sn":[4,12],"bd":[0,8,99]}},{"sig":"4/4","bars":1,"tracks":{"bd":[0,10]}}],"hinweis":""}' }] }), { status: 200 }); };
  try {
    const r = (await w.call('/api/t/transcribe', { image: img }, w.t)).data;
    assert.equal(sent.u, 'https://api.anthropic.com/v1/messages'); assert.equal(sent.key, 'test');
    assert.equal(sent.body.messages[0].content[0].source.media_type, 'image/png');
    assert.equal(r.beats.length, 2); assert.deepEqual(r.beats[0].notation.tracks.bd, [0, 8]); assert.equal(r.beats[1].title, 'Beispiel 2');
    globalThis.fetch = async () => new Response('{}', { status: 401 });
    assert.equal((await w.call('/api/t/transcribe', { image: img }, w.t)).status, 502);
  } finally { globalThis.fetch = orig; }
  delete w.env.ANTHROPIC_API_KEY; let asked = 0;
  w.env.AI = { run: async (model, input) => { asked++; if (asked === 1) throw new Error('5016: Prior to using this model, you must submit the prompt agree'); if (input.prompt === 'agree') return {}; assert.ok(Array.isArray(input.image) && input.image.length > 0); return { response: '{"beats":[{"sig":"4/4","bars":1,"tracks":{"sn":[4,12]}}]}' }; } };
  assert.equal((await w.call('/api/t/transcribe', { image: img }, w.t)).status, 503, 'ohne Schlüssel kein automatisches Gratis Modell');
  const cf = (await w.call('/api/t/transcribe', { image: img, model: '@cf/meta/llama-3.2-11b-vision-instruct' }, w.t)).data;
  assert.equal(cf.engine, 'cloudflare'); assert.deepEqual(cf.beats[0].notation.tracks.sn, [4, 12]); assert.equal(asked, 3, 'Lizenz einmal bestätigt, dann erneut gefragt');
  const sid = (await w.call('/api/t/song/create', { title: 'Am Kreuz' }, w.t)).data.id;
  const pid = (await w.call('/api/t/song/part/save', { song_id: sid, title: 'Groove Vers', notation: { sig: '4/4', bars: 1, tracks: { bd: [0, 8] } } }, w.t)).data.id;
  const det = (await w.call('/api/song', { id: sid }, w.ta)).data;
  assert.deepEqual(JSON.parse(det.parts.find((p) => p.id === pid).notation).tracks.bd, [0, 8]);
  await w.call('/api/t/song/part/delete', { id: pid }, w.t);
  assert.equal((await w.call('/api/song', { id: sid }, w.ta)).data.parts.length, 0);
});

test('Hausaufgabe ohne Stunde: Song Baustein mit Noten und Tempo', async () => {
  const w = await world();
  const before = (await w.call('/api/t/student', { id: w.b }, w.t)).data.lessons.length;
  const sid = (await w.call('/api/t/song/create', { title: 'Never Walk Alone' }, w.t)).data.id;
  const pid = (await w.call('/api/t/song/part/save', { song_id: sid, title: 'Chorus (Easy)', notation: { sig: '4/4', bars: 1, tracks: { bd: [0, 4] } } }, w.t)).data.id;
  assert.equal((await w.call('/api/t/assignment/add', { student_id: w.b, part_id: pid }, w.tb)).status, 403);
  assert.equal((await w.call('/api/t/assignment/add', { student_id: w.b, part_id: pid, start_bpm: 50, target_bpm: 80, due_date: '2026-11-15', version: 'Easy' }, w.t)).status, 200);
  assert.equal((await w.call('/api/t/assignment/add', { student_id: w.b, part_id: pid }, w.t)).status, 409);
  const a = (await w.call('/api/home', {}, w.tb)).data.assignments.find((x) => x.free_text === 'Never Walk Alone: Chorus (Easy)');
  assert.equal(a.start_bpm, 50); assert.equal(a.target_bpm, 80); assert.equal(a.song_id, sid); assert.deepEqual(JSON.parse(a.notation).tracks.bd, [0, 4]);
  assert.equal((await w.call('/api/t/student', { id: w.b }, w.t)).data.lessons.length, before, 'keine Stunde angelegt');
});

test('App Skripte tragen die Version des Service Worker Caches', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8');
  const sw = fs.readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');
  const v = sw.match(/ph-v(\d+)/)[1];
  for (const f of ['notation.js', 'guitar.js']) {
    assert.ok(html.includes(`src="${f}?v=${v}"`), f + ' in index.html mit ?v=' + v);
    assert.ok(sw.includes(`'${f}?v=${v}'`), f + ' im Cache mit ?v=' + v);
  }
  for (const k of ['bd', 'sn', 't1', 't2', 'ft', 'cr', 'hh', 'ho', 'rd']) assert.ok(sw.includes(`'samples/${k}.mp3?v=${v}'`), k + ' Sample im Cache mit ?v=' + v);
});

test('Übungssitzung löschen: nur Lehrer, danach weg bei Schüler und Akte', async () => {
  const w = await world();
  const ha = (await w.call('/api/home', {}, w.ta)).data.assignments[0];
  const now = new Date(), t0 = new Date(now.getTime() - 7 * 3600e3).toISOString(), t1 = new Date(now.getTime() - 3600e3).toISOString();
  await w.call('/api/session/add', { client_id: 'lang1', assignment_id: ha.id, started_at: t0, ended_at: t1, local_date: t0.slice(0, 10), seconds: 21600 }, w.ta);
  const sid = (await w.call('/api/t/student', { id: w.a }, w.t)).data.sessions.find((x) => x.seconds === 21600).id;
  assert.equal((await w.call('/api/t/session/delete', { id: sid }, w.ta)).status, 403, 'Schüler darf nicht löschen');
  assert.equal((await w.call('/api/t/session/delete', { id: sid }, w.t)).status, 200);
  assert.equal((await w.call('/api/t/session/delete', { id: sid }, w.t)).status, 404);
  assert.ok(!(await w.call('/api/t/student', { id: w.a }, w.t)).data.sessions.some((x) => x.id === sid));
  assert.ok(!((await w.call('/api/home', {}, w.ta)).data.sessions || []).some((x) => x.seconds === 21600));
});

test('Song Bausteine sortieren: nur Lehrer, nur eigene Bausteine, neue landen hinten', async () => {
  const w = await world();
  const sid = (await w.call('/api/t/song/create', { title: 'Sortier Song' }, w.t)).data.id;
  const other = (await w.call('/api/t/song/create', { title: 'Anderer Song' }, w.t)).data.id;
  const ids = [];
  for (const t of ['Intro', 'Vers', 'Chorus']) ids.push((await w.call('/api/t/song/part/save', { song_id: sid, title: t, url: 'youtu.be/abcdefghijk' }, w.t)).data.id);
  const foreign = (await w.call('/api/t/song/part/save', { song_id: other, title: 'Fremd', url: 'youtu.be/abcdefghijk' }, w.t)).data.id;
  const order = [ids[2], ids[0], ids[1]];
  assert.equal((await w.call('/api/t/song/parts/reorder', { song_id: sid, ids: order }, w.tb)).status, 403, 'Schüler darf nicht sortieren');
  assert.equal((await w.call('/api/t/song/parts/reorder', { song_id: sid, ids: [ids[0], foreign] }, w.t)).status, 400, 'fremder Baustein');
  assert.equal((await w.call('/api/t/song/parts/reorder', { song_id: sid, ids: [ids[0], ids[0]] }, w.t)).status, 400, 'doppelt');
  assert.equal((await w.call('/api/t/song/parts/reorder', { song_id: sid, ids: order }, w.t)).status, 200);
  assert.deepEqual((await w.call('/api/song', { id: sid }, w.tb)).data.parts.map((p) => p.id), order, 'Schüler sieht neue Reihenfolge');
  await w.call('/api/t/song/part/delete', { id: ids[0] }, w.t);
  const neu = (await w.call('/api/t/song/part/save', { song_id: sid, title: 'Outro', url: 'youtu.be/abcdefghijk' }, w.t)).data.id;
  assert.deepEqual((await w.call('/api/song', { id: sid }, w.t)).data.parts.map((p) => p.id), [ids[2], ids[1], neu], 'neuer Baustein hinten, auch nach Löschen');
});

test('Lektion als Pfad: Elemente sortieren nur Lehrer, fremde IDs ignoriert, Übung mit Kategorie (ph-v150)', async () => {
  const w = await world();
  await w.call('/api/t/course/level/add', { course: 'drums', name: 'Pfad' }, w.t);
  const lid = (await w.call('/api/t/course/lesson/add', { course: 'drums', level: 1, title: 'Pfad Lektion' }, w.t)).data.id;
  const ex = (await w.call('/api/t/exercise/save', { title: 'Pfad Beat', category: 'Grooves', notation: { v: 1, sig: '4/4', bars: 1, bpm: 70, steps: { hh: [0, 2, 4, 6, 8, 10, 12, 14], sn: [4, 12], bd: [0, 8] } } }, w.t)).data.id;
  const ids = [];
  ids.push((await w.call('/api/t/course/item/save', { lesson_id: lid, kind: 'text', title: 'Erst lesen' }, w.t)).data.id);
  ids.push((await w.call('/api/t/course/item/save', { lesson_id: lid, kind: 'exercise', exercise_id: ex, title: 'Pfad Beat' }, w.t)).data.id);
  ids.push((await w.call('/api/t/course/item/save', { lesson_id: lid, kind: 'video', title: 'Video', url: 'https://youtu.be/abcdefghijk' }, w.t)).data.id);
  const order = [ids[2], ids[0], ids[1]];
  assert.equal((await w.call('/api/t/course/items/reorder', { lesson_id: lid, ids: order }, w.tb)).status, 403, 'Schüler darf nicht sortieren');
  assert.equal((await w.call('/api/t/course/items/reorder', { lesson_id: 'gibtsnicht', ids: order }, w.t)).status, 404);
  assert.equal((await w.call('/api/t/course/items/reorder', { lesson_id: lid, ids: ['fremd', ids[2], ids[0]] }, w.t)).status, 200);
  const l = (await w.call('/api/course', { course: 'drums' }, w.t)).data.lessons.find((x) => x.id === lid);
  assert.deepEqual(l.items.map((i) => i.id), order, 'fehlende ID hinten, fremde ignoriert');
  assert.equal(l.items[2].exercise.category, 'Grooves', 'Übung trägt Kategorie');
});

test('Hausaufgaben Reihenfolge per Ziehen, Schüler sieht sie gleich', async () => {
  const w = await world();
  for (const t of ['A', 'B', 'C']) await w.call('/api/t/assignment/add', { student_id: w.b, free_text: 'Reihe ' + t }, w.t);
  const ids = (await w.call('/api/t/student', { id: w.b }, w.t)).data.assignments.filter((a) => /^Reihe/.test(a.free_text)).map((a) => a.id);
  assert.equal((await w.call('/api/t/assignments/reorder', { student_id: w.b, ids: ids.slice().reverse() }, w.tb)).status, 403);
  assert.equal((await w.call('/api/t/assignments/reorder', { student_id: w.a, ids }, w.t)).status, 400, 'fremde Hausaufgaben');
  const order = [ids[1], ids[2], ids[0]];
  assert.equal((await w.call('/api/t/assignments/reorder', { student_id: w.b, ids: order }, w.t)).status, 200);
  const teacher = (await w.call('/api/t/student', { id: w.b }, w.t)).data.assignments.filter((a) => /^Reihe/.test(a.free_text)).map((a) => a.id);
  const student = (await w.call('/api/home', {}, w.tb)).data.assignments.filter((a) => /^Reihe/.test(a.free_text)).map((a) => a.id);
  assert.deepEqual(teacher, order); assert.deepEqual(student, order);
});

test('Eine Quelle: Baustein und Bibliothek Änderungen gelten überall', async () => {
  const w = await world();
  const sid = (await w.call('/api/t/song/create', { title: 'The Blood' }, w.t)).data.id;
  const pid = (await w.call('/api/t/song/part/save', { song_id: sid, title: 'Build', notation: { sig: '4/4', bars: 1, tracks: { sn: [0] } } }, w.t)).data.id;
  await w.call('/api/t/assignment/add', { student_id: w.b, part_id: pid, start_bpm: 50, target_bpm: 80 }, w.t);
  // Baustein im Song bearbeiten: Hausaufgabe zeigt sofort die neuen Noten und den neuen Titel
  assert.equal((await w.call('/api/t/song/part/update', { id: pid, title: 'Final Build', notation: { sig: '4/4', bars: 2, tracks: { sn: [0, 16] } } }, w.tb)).status, 403);
  await w.call('/api/t/song/part/update', { id: pid, title: 'Final Build', notes: 'laut', notation: { sig: '4/4', bars: 2, tracks: { sn: [0, 16] } } }, w.t);
  let a = (await w.call('/api/home', {}, w.tb)).data.assignments.find((x) => x.part_id === pid);
  assert.equal(a.title, 'The Blood: Final Build'); assert.deepEqual(JSON.parse(a.notation).tracks.sn, [0, 16]); assert.equal(a.exercise_notes, 'laut');
  // Noten in der Hausaufgabe bearbeiten: Baustein im Song ändert sich mit
  await w.call('/api/t/assignment/update', { id: a.id, notation: { sig: '4/4', bars: 1, tracks: { sn: [4] } }, start_bpm: 50, target_bpm: 80 }, w.t);
  const part = (await w.call('/api/song', { id: sid }, w.t)).data.parts.find((p) => p.id === pid);
  assert.deepEqual(JSON.parse(part.notation).tracks.sn, [4]);
  // Bibliotheksübung über eine Hausaufgabe bearbeiten: andere Schüler sehen es auch
  const ex = (await w.call('/api/t/exercise/save', { title: 'Groove X', notation: { sig: '4/4', bars: 1, tracks: { bd: [0] } } }, w.t)).data.id;
  await w.call('/api/t/lesson/finish', { student_id: w.a, date: '2026-10-06', new_assignments: [{ exercise_id: ex }] }, w.t);
  await w.call('/api/t/lesson/finish', { student_id: w.b, date: '2026-10-06', new_assignments: [{ exercise_id: ex }] }, w.t);
  const ab = (await w.call('/api/t/student', { id: w.b }, w.t)).data.assignments.find((x) => x.exercise_id === ex);
  assert.equal((await w.call('/api/t/assignment/update', { id: ab.id, title: 'Paradiddle Groove' }, w.t)).status, 409, 'Bibliotheksname bleibt eindeutig');
  await w.call('/api/t/assignment/update', { id: ab.id, title: 'Groove Y', notation: { sig: '4/4', bars: 1, tracks: { bd: [0, 8] } } }, w.t);
  const aa = (await w.call('/api/t/student', { id: w.a }, w.t)).data.assignments.find((x) => x.exercise_id === ex);
  assert.equal(aa.title, 'Groove Y'); assert.deepEqual(JSON.parse(aa.notation).tracks.bd, [0, 8]);
});

test('Song Hausaufgabe: Ziel Tempo ist immer das Original BPM des Songs', async () => {
  const w = await world();
  const sid = (await w.call('/api/t/song/create', { title: 'Tempo Song' }, w.t)).data.id;
  await vids(w, sid);
  await w.env.DB.prepare("INSERT INTO song_files (drive_id, song_id, name, key_sig, bpm, kind, seen_at) VALUES ('f1', ?, 'Tempo Song-E-74.pdf', 'E', 74, 'pdf', '2026-11-09')").bind(sid).run();
  await w.call('/api/t/lesson/finish', { student_id: w.b, date: '2026-10-07', new_assignments: [{ song_id: sid, version: 'Original', start_bpm: 45, target_bpm: 100 }] }, w.t);
  const t = (await w.call('/api/t/student', { id: w.b }, w.t)).data.assignments.find((a) => a.song_id === sid);
  const s = (await w.call('/api/home', {}, w.tb)).data.assignments.find((a) => a.song_id === sid);
  assert.equal(t.target_bpm, 74); assert.equal(s.target_bpm, 74); assert.equal(s.song_bpm, 74);
});

test('Neue Hausaufgaben kommen hinten an, in der Reihenfolge der Stunde', async () => {
  const w = await world();
  const before = (await w.call('/api/home', {}, w.tb)).data.assignments.filter((a) => a.status === 'offen').map((a) => a.id);
  await w.call('/api/t/lesson/finish', { student_id: w.b, date: '2026-10-08', new_assignments: [{ free_text: 'Neu A' }, { free_text: 'Neu B' }] }, w.t);
  await w.call('/api/t/assignment/add', { student_id: w.b, free_text: 'Neu C' }, w.t);
  const now = (await w.call('/api/home', {}, w.tb)).data.assignments.filter((a) => a.status === 'offen');
  assert.deepEqual(now.slice(0, before.length).map((a) => a.id), before, 'alte bleiben vorne');
  assert.deepEqual(now.slice(before.length).map((a) => a.free_text), ['Neu A', 'Neu B', 'Neu C']);
});

test('Song BPM festlegen: gilt für Song und Ziel Tempo der Hausaufgaben', async () => {
  const w = await world();
  const sid = (await w.call('/api/t/song/create', { title: 'Never walk alone' }, w.t)).data.id;
  await vids(w, sid);
  await w.call('/api/t/lesson/finish', { student_id: w.b, date: '2026-10-09', new_assignments: [{ song_id: sid, version: 'Original', start_bpm: 45, target_bpm: 100 }] }, w.t);
  assert.equal((await w.call('/api/t/song/bpm', { song_id: sid, bpm: 72 }, w.tb)).status, 403);
  await w.call('/api/t/song/bpm', { song_id: sid, bpm: 72, source: 'worshiptogether.com' }, w.t);
  const d = (await w.call('/api/song', { id: sid }, w.ta)).data.song; assert.equal(d.bpm, 72); assert.equal(d.bpm_source, 'worshiptogether.com');
  assert.equal((await w.call('/api/home', {}, w.tb)).data.assignments.find((a) => a.song_id === sid).target_bpm, 72);
  assert.equal((await w.call('/api/songs', {}, w.ta)).data.songs.find((s) => s.id === sid).bpm, 72);
});

test('Bausteine pro Version, Übernehmen nur auf Wunsch', async () => {
  const w = await world();
  const sid = (await w.call('/api/t/song/create', { title: 'Versionen' }, w.t)).data.id;
  const pe = (await w.call('/api/t/song/part/save', { song_id: sid, title: 'Chorus (Easy)', version: 'Easy', notation: { sig: '4/4', bars: 1, tracks: { bd: [0] } } }, w.t)).data.id;
  await w.call('/api/t/song/part/save', { song_id: sid, title: 'Chorus (Original)', version: 'Original', notation: { sig: '4/4', bars: 1, tracks: { bd: [0, 8] } } }, w.t);
  let parts = (await w.call('/api/song', { id: sid }, w.t)).data.parts;
  assert.deepEqual(parts.map((p) => p.version), ['Easy', 'Original']);
  // Easy ändern: Original bleibt unverändert
  await w.call('/api/t/song/part/update', { id: pe, title: 'Chorus (Easy)', notation: { sig: '4/4', bars: 1, tracks: { bd: [0, 4] } } }, w.t);
  parts = (await w.call('/api/song', { id: sid }, w.t)).data.parts;
  assert.deepEqual(JSON.parse(parts.find((p) => p.version === 'Original').notation).tracks.bd, [0, 8]);
  // Auf Wunsch übernehmen: gleichnamigen Original Baustein überschreiben
  assert.equal((await w.call('/api/t/song/part/sync', { id: pe, version: 'Original' }, w.tb)).status, 403);
  const r = (await w.call('/api/t/song/part/sync', { id: pe, version: 'Original' }, w.t)).data; assert.equal(r.created, false);
  parts = (await w.call('/api/song', { id: sid }, w.t)).data.parts; assert.equal(parts.length, 2);
  assert.deepEqual(JSON.parse(parts.find((p) => p.version === 'Original').notation).tracks.bd, [0, 4]);
  // Neue Version: wird angelegt mit passendem Titel
  const r2 = (await w.call('/api/t/song/part/sync', { id: pe, version: 'Akustik' }, w.t)).data; assert.equal(r2.created, true);
  assert.ok((await w.call('/api/song', { id: sid }, w.t)).data.parts.some((p) => p.title === 'Chorus (Akustik)' && p.version === 'Akustik'));
});

test('Videos: eigene Version und Titel, Playthrough wird Oti Playthrough', async () => {
  const w = await world();
  const sid = (await w.call('/api/t/song/create', { title: 'Video Song' }, w.t)).data.id;
  await w.call('/api/t/song/links/add', { song_id: sid, lines: 'https://youtu.be/abcdefghijk', version: 'Drumcam Live' }, w.t);
  let l = (await w.call('/api/song', { id: sid }, w.t)).data.links[0]; assert.equal(l.version, 'Drumcam Live');
  assert.equal((await w.call('/api/t/song/link/update', { id: l.id, version: 'Reel', title: 'Reel vom Sonntag' }, w.tb)).status, 403);
  await w.call('/api/t/song/link/update', { id: l.id, version: 'Reel', title: 'Reel vom Sonntag' }, w.t);
  l = (await w.call('/api/song', { id: sid }, w.ta)).data.links[0]; assert.equal(l.version, 'Reel'); assert.equal(l.title, 'Reel vom Sonntag');
  await w.env.DB.prepare("UPDATE song_links SET version = 'Playthrough' WHERE id = ?").bind(l.id).run();
  const { SONG_SCHEMA } = await import('../src/songs.js');
  for (const st of SONG_SCHEMA.split(';').map((x) => x.trim()).filter((x) => /^UPDATE song_links/.test(x))) await w.env.DB.prepare(st).run();
  assert.equal((await w.call('/api/song', { id: sid }, w.t)).data.links[0].version, 'Oti Playthrough');
});

test('Tempo: Song ohne Bereich (Original), Baustein 45 bis Original', async () => {
  const w = await world();
  const sid = (await w.call('/api/t/song/create', { title: 'Tempo Regeln' }, w.t)).data.id;
  await vids(w, sid);
  await w.call('/api/t/song/bpm', { song_id: sid, bpm: 72 }, w.t);
  await w.call('/api/t/lesson/finish', { student_id: w.b, date: '2026-10-10', new_assignments: [{ song_id: sid, version: 'Original', start_bpm: 45, target_bpm: 100 }] }, w.t);
  const pid = (await w.call('/api/t/song/part/save', { song_id: sid, title: 'Chorus', notation: { sig: '4/4', bars: 1, tracks: { sn: [4] } } }, w.t)).data.id;
  await w.call('/api/t/assignment/add', { student_id: w.b, part_id: pid }, w.t);
  const as = (await w.call('/api/home', {}, w.tb)).data.assignments;
  const song = as.find((a) => a.song_id === sid && !a.part_id), part = as.find((a) => a.part_id === pid);
  assert.equal(song.start_bpm, null); assert.equal(song.target_bpm, 72);
  assert.equal(part.start_bpm, 45); assert.equal(part.target_bpm, 72);
});

test('Manifest nimmt den persönlichen Code für die Home Bildschirm App mit', async () => {
  const { manifestFor } = await import('../src/index.js');
  const m = await manifestFor('ABCD2345EF').json();
  assert.equal(m.start_url, '/#c=ABCD2345EF');
  assert.equal(m.scope, '/');
  const bad = await manifestFor('<script>').json();
  assert.equal(bad.start_url, '/');
});

test('Unterrichtsmodus: Üben während der Stunde zählt nicht als Übungszeit', async () => {
  const w = await world();
  assert.equal((await w.call('/api/home', {}, w.ta)).data.lesson_live, null);
  assert.equal((await w.call('/api/t/lesson/live', { student_id: w.a, on: true }, w.ta)).status, 403, 'Schüler startet keine Stunde');
  const on = (await w.call('/api/t/lesson/live', { student_id: w.a, on: true }, w.t)).data;
  assert.ok(on.until > new Date().toISOString());
  assert.equal((await w.call('/api/lesson/live', {}, w.ta)).data.until, on.until);
  assert.equal((await w.call('/api/lesson/live', {}, w.tb)).data.until, null, 'andere Schüler nicht betroffen');
  const t0 = Date.now();
  const iso = (ms) => new Date(t0 + ms).toISOString();
  const r = (await w.call('/api/session/add', { client_id: 'u1', started_at: iso(1000), ended_at: iso(600000), local_date: '2026-11-11', seconds: 599 }, w.ta)).data;
  assert.equal(r.in_lesson, true);
  // Vor der Stunde begonnen: nur die Zeit davor zählt
  const r2 = (await w.call('/api/session/add', { client_id: 'u2', started_at: iso(-300000), ended_at: iso(600000), local_date: '2026-11-11', seconds: 900 }, w.ta)).data;
  assert.ok(r2.trimmed >= 590 && r2.trimmed <= 610, String(r2.trimmed));
  await w.call('/api/t/lesson/finish', { student_id: w.a, notes_shared: '' }, w.t);
  assert.equal((await w.call('/api/lesson/live', {}, w.ta)).data.until, null, 'Stunde beenden beendet den Modus');
  const r3 = (await w.call('/api/session/add', { client_id: 'u3', started_at: iso(5000000), ended_at: iso(5600000), local_date: '2026-11-11', seconds: 600 }, w.ta)).data;
  assert.ok(r3.id && !r3.in_lesson, 'nach der Stunde zählt wieder');
});

test('Hausaufgaben in der Stunde sofort speichern, Song in zwei Versionen, Zuordnung zur Stunde', async () => {
  const w = await world();
  const sg = (await w.call('/api/t/song/create', { title: 'Versionen Song' }, w.t)).data.id;
  await vids(w, sg);
  const r = (await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ song_id: sg, version: 'Original' }] }, w.t)).data;
  assert.equal(r.ids.length, 1);
  assert.equal((await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ song_id: sg, version: 'Reel' }] }, w.t)).data.ids.length, 1, 'andere Version erlaubt');
  const dup = (await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ song_id: sg, version: 'reel' }] }, w.t)).data;
  assert.equal(dup.ids.length, 0); assert.equal(dup.skipped.length, 1);
  assert.equal((await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ free_text: 'X' }] }, w.ta)).status, 403);
  const home = (await w.call('/api/home', {}, w.ta)).data;
  assert.equal(home.assignments.filter((a) => a.song_id === sg).length, 2, 'Schüler sieht sie sofort');
  const fin = (await w.call('/api/t/lesson/finish', { student_id: w.a, date: '2026-11-11', attach_assignments: r.ids }, w.t)).data;
  const f = (await w.call('/api/t/student', { id: w.a }, w.t)).data;
  assert.equal(f.assignments.find((a) => a.id === r.ids[0]).lesson_id, fin.id);
});

test('Baustein in der Stunde aufgeben: verlinkt, Tempo 45 bis Original Tempo, kein Doppel', async () => {
  const w = await world();
  const sg = (await w.call('/api/t/song/create', { title: 'Baustein Song' }, w.t)).data.id;
  await vids(w, sg);
  await w.call('/api/t/song/bpm', { song_id: sg, bpm: 72 }, w.t);
  const pid = (await w.call('/api/t/song/part/save', { song_id: sg, title: 'Chorus' }, w.t)).data.id;
  assert.ok(pid);
  await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ song_id: sg, version: 'Easy' }] }, w.t);
  const r = (await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ part_id: pid, version: 'Easy' }] }, w.t)).data;
  assert.equal(r.ids.length, 1, 'Baustein neben dem Song erlaubt');
  assert.equal((await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ part_id: pid }] }, w.t)).data.ids.length, 0);
  const a = (await w.call('/api/home', {}, w.ta)).data.assignments.find((x) => x.id === r.ids[0]);
  assert.equal(a.title, 'Baustein Song: Chorus'); assert.equal(a.part_id, pid); assert.equal(a.start_bpm, 45); assert.equal(a.target_bpm, 72);
});

test('Unterrichtssongs: Reiter, Kategorien, Vorschläge aus Notizen ohne Setlisten', async () => {
  const w = await world();
  const own = (await w.call('/api/t/song/create', { title: 'Yellow' }, w.t)).data.id;
  const lib = (await w.call('/api/t/song/create', { title: 'Goodness of God' }, w.t)).data.id;
  const setl = (await w.call('/api/t/song/create', { title: 'Mein Retter Erlöser' }, w.t)).data.id;
  // Bibliothekssongs simulieren (wie aus Drive): Sprache en/de
  w.env.DB.raw.prepare("UPDATE songs SET lang = 'en' WHERE id = ?").run(lib); w.env.DB.raw.prepare("INSERT INTO song_files (drive_id, song_id, name, kind, seen_at) VALUES ('d1', ?, 'Goodness of God.pdf', 'pdf', '2026-11-01')").run(lib);
  w.env.DB.raw.prepare("UPDATE songs SET lang = 'de' WHERE id = ?").run(setl);
  await w.call('/api/t/lesson/finish', { student_id: w.a, date: '2026-10-01', notes_teacher: 'Goodness of God – bis Chorus 2\nOpfer: Mein Retter Erlöser E' }, w.t);
  await w.call('/api/t/lesson/finish', { student_id: w.b, date: '2026-10-02', notes_teacher: 'Goodness of God mit Video' }, w.t);
  const sug = (await w.call('/api/t/songs/suggest', {}, w.t)).data.suggestions;
  const g = sug.find((x) => x.id === lib);
  assert.equal(g.lessons, 2); assert.equal(g.students, 2);
  assert.ok(!sug.some((x) => x.id === setl), 'Setlisten zählen nicht');
  assert.ok(!sug.some((x) => x.id === own), 'eigene Unterrichtssongs sind schon drin');
  assert.equal((await w.call('/api/t/songs/suggest', {}, w.ta)).status, 403);
  let songs = (await w.call('/api/songs', {}, w.t)).data.songs;
  assert.equal(songs.find((x) => x.id === own).teach, true); assert.equal(songs.find((x) => x.id === own).kind, 'andere');
  assert.equal(songs.find((x) => x.id === lib).teach, false); assert.equal(songs.find((x) => x.id === lib).kind, 'worship');
  await w.call('/api/t/song/teaching', { song_id: lib, state: 'on' }, w.t);
  await w.call('/api/t/song/teaching', { song_id: own, kind: 'worship' }, w.t);
  songs = (await w.call('/api/songs', {}, w.t)).data.songs;
  assert.equal(songs.find((x) => x.id === lib).teach, true); assert.equal(songs.find((x) => x.id === own).kind, 'worship');
  assert.ok(!(await w.call('/api/t/songs/suggest', {}, w.t)).data.suggestions.some((x) => x.id === lib));
  await w.call('/api/t/song/teaching', { song_id: lib, state: 'off' }, w.t);
  assert.equal((await w.call('/api/songs', {}, w.t)).data.songs.find((x) => x.id === lib).kind, 'worship', 'Aus Unterricht entfernen behält Kategorie');
});

test('Beat Dynamik: betont und leise werden gespeichert, Unsinn verworfen', async () => {
  const w = await world();
  const id = (await w.call('/api/t/exercise/save', { title: 'Akzent Beat', notation: { sig: '4/4', bars: 1, tracks: { hh: [0, 2, 4], sn: [4] }, dyn: { 'hh:0': 'a', 'hh:2': 's', 'sn:4': 'a', 'hh:6': 'a', 'bd:0': 'a', 'cr:0': 'x' } } }, w.t)).data.id;
  const e = (await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === id);
  assert.deepEqual(JSON.parse(e.notation).dyn, { 'hh:0': 'a', 'hh:2': 's', 'sn:4': 'a' });
});

test('Schüler schreiben eigene Beats und Bausteine, Oti sieht sie, andere nicht', async () => {
  const w = await world();
  const sid = (await w.call('/api/t/song/create', { title: 'Kinder Song' }, w.t)).data.id;
  const nt = { sig: '4/4', bars: 1, tracks: { bd: [0, 8], sn: [4, 12] }, dyn: { 'sn:4': 'a' } };
  assert.equal((await w.call('/api/my/beat/save', { title: 'Mein Beat', notation: nt }, w.t)).status, 403);
  assert.equal((await w.call('/api/my/beat/save', { title: '', notation: nt }, w.tb)).status, 400);
  assert.equal((await w.call('/api/my/beat/save', { title: 'Leer', notation: { sig: '4/4', bars: 1, tracks: {} } }, w.tb)).status, 400, 'ohne Noten nicht speichern');
  const id = (await w.call('/api/my/beat/save', { title: 'Mein Chorus', song_id: sid, notation: nt }, w.tb)).data.id;
  let home = (await w.call('/api/home', {}, w.tb)).data; const b = home.my_beats.find((x) => x.id === id);
  assert.equal(b.song_title, 'Kinder Song'); assert.deepEqual(JSON.parse(b.notation).dyn, { 'sn:4': 'a' });
  assert.equal((await w.call('/api/my/beat/save', { id, title: 'Fremd', notation: nt }, w.ta)).status, 404, 'fremder Beat');
  await w.call('/api/my/beat/save', { id, title: 'Mein Chorus 2', song_id: sid, notation: nt }, w.tb);
  assert.ok((await w.call('/api/t/student', { id: w.b }, w.t)).data.beats.some((x) => x.title === 'Mein Chorus 2'));
  assert.ok(!(await w.call('/api/home', {}, w.ta)).data.my_beats.some((x) => x.id === id));
  await w.call('/api/my/beat/delete', { id }, w.ta); assert.ok((await w.call('/api/home', {}, w.tb)).data.my_beats.some((x) => x.id === id), 'andere dürfen nicht löschen');
  await w.call('/api/my/beat/delete', { id }, w.tb); assert.ok(!(await w.call('/api/home', {}, w.tb)).data.my_beats.some((x) => x.id === id));
});

test('Oti übernimmt Schüler Beat: mit Song als Baustein, ohne Song in die Bibliothek', async () => {
  const w = await world();
  const sid = (await w.call('/api/t/song/create', { title: 'Übernahme Song' }, w.t)).data.id;
  const nt = { sig: '4/4', bars: 1, tracks: { bd: [0], sn: [4] } };
  const b1 = (await w.call('/api/my/beat/save', { title: 'Mein Fill', song_id: sid, notation: nt }, w.tb)).data.id;
  const b2 = (await w.call('/api/my/beat/save', { title: 'Freier Groove', notation: nt }, w.tb)).data.id;
  assert.equal((await w.call('/api/t/student/beat/approve', { id: b1 }, w.tb)).status, 403);
  const r1 = (await w.call('/api/t/student/beat/approve', { id: b1, version: 'Easy' }, w.t)).data;
  const part = (await w.call('/api/song', { id: sid }, w.ta)).data.parts.find((p) => p.id === r1.part_id);
  assert.equal(part.title, 'Mein Fill'); assert.equal(part.version, 'Easy'); assert.match(part.notes, /Geschrieben von/);
  assert.equal((await w.call('/api/t/student/beat/approve', { id: b1 }, w.t)).status, 409);
  const r2 = (await w.call('/api/t/student/beat/approve', { id: b2 }, w.t)).data;
  assert.ok((await w.call('/api/t/exercises', {}, w.t)).data.exercises.some((e) => e.id === r2.exercise_id && e.category === 'Schüler Beats'));
  const mine = (await w.call('/api/home', {}, w.tb)).data.my_beats; assert.ok(mine.find((x) => x.id === b1).part_id && mine.find((x) => x.id === b2).exercise_id);
});

test('Oti bearbeitet Schüler Beat vor der Übernahme, danach nicht mehr', async () => {
  const w = await world();
  const nt = { sig: '4/4', bars: 1, tracks: { bd: [0], sn: [4] } }, nt2 = { sig: '4/4', bars: 1, tracks: { bd: [0, 8], sn: [4, 12] } };
  const id = (await w.call('/api/my/beat/save', { title: 'Roh', notation: nt }, w.tb)).data.id;
  assert.equal((await w.call('/api/t/student/beat/update', { id, title: 'X', notation: nt2 }, w.tb)).status, 403, 'Schüler nicht über Lehrer Weg');
  assert.equal((await w.call('/api/t/student/beat/update', { id, title: '', notation: nt2 }, w.t)).status, 400);
  assert.equal((await w.call('/api/t/student/beat/update', { id, title: 'Leer', notation: { sig: '4/4', bars: 1, tracks: {} } }, w.t)).status, 400);
  assert.equal((await w.call('/api/t/student/beat/update', { id, title: 'Sauber', notation: nt2 }, w.t)).status, 200);
  const b = (await w.call('/api/home', {}, w.tb)).data.my_beats.find((x) => x.id === id);
  assert.equal(b.title, 'Sauber'); assert.deepEqual(JSON.parse(b.notation).tracks.bd, [0, 8]);
  await w.call('/api/t/student/beat/approve', { id }, w.t);
  assert.equal((await w.call('/api/t/student/beat/update', { id, title: 'Später', notation: nt }, w.t)).status, 409, 'nach Übernahme nicht mehr');
});

test('Push an Oti bei neuem Schüler Beat, nicht bei Bearbeitung, nur Lehrer abonniert', async () => {
  const w = await world();
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const b64 = (u) => Buffer.from(u).toString('base64url');
  const keys = { p256dh: b64(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))), auth: b64(crypto.getRandomValues(new Uint8Array(16))) };
  const sent = []; const real = globalThis.fetch;
  globalThis.fetch = async (u, o) => { sent.push({ u: String(u), h: o && o.headers }); return new Response(null, { status: 201 }); };
  try {
    assert.equal((await w.call('/api/t/push/subscribe', { endpoint: 'https://push.example/abc', keys }, w.tb)).status, 403, 'Schüler darf nicht abonnieren');
    assert.ok((await w.call('/api/t/push/key', {}, w.t)).data.publicKey.length > 60);
    assert.equal((await w.call('/api/t/push/subscribe', { endpoint: 'http://unsicher', keys }, w.t)).status, 400);
    assert.equal((await w.call('/api/t/push/subscribe', { endpoint: 'https://push.example/abc', keys }, w.t)).status, 200);
    const nt = { sig: '4/4', bars: 1, tracks: { bd: [0], sn: [4] } };
    const id = (await w.call('/api/my/beat/save', { title: 'Push Fill', notation: nt }, w.tb)).data.id;
    assert.equal(sent.length, 1, 'ein Push'); assert.equal(sent[0].u, 'https://push.example/abc'); assert.equal(sent[0].h['Content-Encoding'], 'aes128gcm'); assert.match(sent[0].h.Authorization, /^vapid t=/);
    await w.call('/api/my/beat/save', { id, title: 'Push Fill 2', notation: nt }, w.tb); assert.equal(sent.length, 1, 'Bearbeiten meldet nicht');
    globalThis.fetch = async () => new Response(null, { status: 410 });
    assert.equal((await w.call('/api/my/beat/save', { title: 'Nach Abmeldung', notation: nt }, w.tb)).status, 200, 'Speichern klappt trotz totem Abo');
    globalThis.fetch = async (u) => { sent.push({ u: String(u) }); return new Response(null, { status: 201 }); };
    assert.equal((await w.call('/api/t/push/test', {}, w.t)).data.sent, 0, 'totes Abo wurde entfernt');
  } finally { globalThis.fetch = real; }
});

test('Flam wird gespeichert, nur auf vorhandenen Noten', async () => {
  const w = await world();
  const id = (await w.call('/api/t/exercise/save', { title: 'Flam Beat', notation: { sig: '4/4', bars: 1, tracks: { sn: [0, 4] }, flam: { 'sn:0': 1, 'sn:2': 1, 'hh:0': 1 }, dyn: { 'sn:0': 'a' } } }, w.t)).data.id;
  const e = (await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === id);
  assert.deepEqual(JSON.parse(e.notation).flam, { 'sn:0': 1 }); assert.deepEqual(JSON.parse(e.notation).dyn, { 'sn:0': 'a' });
});

test('Home Bildschirm App pro Schüler: Name und Farbe, Manifest folgt', async () => {
  const w = await world();
  assert.equal((await w.call('/api/home', {}, w.ta)).data.app, null);
  await w.call('/api/t/student/app', { id: w.a, app_name: 'Practice Hub Anna<script>', color: 'pink' }, w.t);
  assert.deepEqual((await w.call('/api/home', {}, w.ta)).data.app, { app_name: 'Practice Hub Annascript', color: 'pink' });
  assert.equal((await w.call('/api/home', {}, w.tb)).data.app, null);
  assert.equal((await w.call('/api/t/student/app', { id: w.a, app_name: 'X', color: 'gold' }, w.t)).data.app.color, null);
  assert.equal((await w.call('/api/t/student/app', { id: w.a }, w.ta)).status, 403);
  const m = await (manifestFor('ABCDEFGH12', 'Practice Hub Miriam', 'pink')).json();
  assert.equal(m.name, 'Practice Hub Miriam'); assert.equal(m.icons[0].src, '/icon-pink-180.png'); assert.equal(m.start_url, '/#c=ABCDEFGH12');
  assert.equal((await manifestFor('ABCDEFGH12', '', 'evil')).json().then((x) => x.icons[0].src).constructor, Promise);
  assert.equal((await (manifestFor(null, null, 'evil')).json()).icons[0].src, '/icon-180.png');
  assert.equal((await (manifestFor('ABCDEFGH12', 'X', 'pink', 'guitar')).json()).icons[0].src, '/icon-guitar-pink-180.png');
  assert.equal((await (manifestFor('ABCDEFGH12', 'X', null, 'drums')).json()).icons[2].src, '/icon-drums.svg');
  assert.equal((await (manifestFor('ABCDEFGH12', 'X', 'blau', '../x')).json()).icons[0].src, '/icon-blau-180.png');
  assert.equal(instrIcon('Gitarre'), 'guitar'); assert.equal(instrIcon('Schlagzeug'), 'drums'); assert.equal(instrIcon('Schlagzeug und Gitarre'), 'drums'); assert.equal(instrIcon(null), 'drums');
  assert.equal((await w.call('/api/home', {}, w.ta)).data.icon, 'drums');
});

test('Sidestick und Tom Rim werden gespeichert', async () => {
  const w = await world();
  const id = (await w.call('/api/t/exercise/save', { title: 'Rim Beat', notation: { sig: '4/4', bars: 1, tracks: { ss: [4, 12], tr: [6], bd: [0] } } }, w.t)).data.id;
  const e = (await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === id);
  const t = JSON.parse(e.notation).tracks; assert.deepEqual(t.ss, [4, 12]); assert.deepEqual(t.tr, [6]);
});

test('Gitarren Übung aus der Stunde landet in der Bibliothek unter Gitarre', async () => {
  const w = await world();
  const g = { kind: 'guitar', v: 1, bpm: 70, capo: 0, key: '', chords: ['G', 'C'], strum: { sub: 8, bars: 1, cells: ['D', '', 'D', 'U', '', 'U', 'D', 'U'] } };
  const r = (await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ free_text: 'Fiona G C Wechsel', notation: g, save_library: true, target_bpm: 90 }] }, w.t)).data;
  assert.equal(r.ids.length, 1);
  const e = (await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.title === 'Fiona G C Wechsel');
  assert.equal(e.category, 'Gitarre'); assert.equal(JSON.parse(e.notation).kind, 'guitar');
});

test('Gitarre: Akkordwechsel Trainer und Gitarre pro Song', async () => {
  const w = await world();
  assert.equal((await w.call('/api/my/changes', { chords: 'G C', count: 24 }, w.ta)).status, 200);
  await w.call('/api/my/changes', { chords: 'G C', count: 31 }, w.ta);
  assert.equal((await w.call('/api/my/changes', { chords: 'G C', count: 5 }, w.t)).status, 403);
  assert.deepEqual((await w.call('/api/home', {}, w.ta)).data.changes.map((x) => x.count).sort(), [24, 31]);
  assert.equal((await w.call('/api/t/student', { id: w.a }, w.t)).data.changes.length, 2);
  assert.equal((await w.call('/api/home', {}, w.tb)).data.changes.length, 0);
  const sg = (await w.call('/api/t/song/create', { title: 'Gitarren Song' }, w.t)).data.id;
  const g = { kind: 'guitar', v: 1, bpm: 72, capo: 2, chords: ['G', 'D', 'Em', 'C'], strum: { sub: 8, bars: 1, cells: ['D', '', 'D', 'U', '', 'U', 'D', 'U'] } };
  await w.call('/api/t/song/guitar', { song_id: sg, notation: g, sheet: 'Vers: G D Em C', key_sig: 'A' }, w.t);
  const d = (await w.call('/api/song', { id: sg }, w.ta)).data;
  assert.equal(d.guitar.sheet, 'Vers: G D Em C'); assert.equal(d.guitar.key_sig, 'A'); assert.equal(JSON.parse(d.guitar.notation).capo, 2);
  assert.equal((await w.call('/api/t/song/guitar', { song_id: sg, sheet: 'x' }, w.ta)).status, 403);
});

test('Songs umbenennen und löschen (ausblenden), offene Hausaufgabe blockiert', async () => {
  const w = await world();
  const a = (await w.call('/api/t/song/create', { title: 'Alter Titel' }, w.t)).data.id;
  const b = (await w.call('/api/t/song/create', { title: 'Anderer Song' }, w.t)).data.id;
  await vids(w, b);
  assert.equal((await w.call('/api/t/song/rename', { id: a, title: 'anderer song' }, w.t)).status, 409);
  assert.equal((await w.call('/api/t/song/rename', { id: a, title: 'Neuer Titel' }, w.t)).status, 200);
  assert.equal((await w.call('/api/song', { id: a }, w.t)).data.song.title, 'Neuer Titel');
  assert.equal((await w.call('/api/t/song/rename', { id: a, title: 'X' }, w.ta)).status, 403);
  await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ song_id: b, free_text: 'Song' }] }, w.t);
  assert.equal((await w.call('/api/t/song/delete', { id: b }, w.t)).status, 409);
  assert.equal((await w.call('/api/t/song/delete', { id: a }, w.t)).status, 200);
  const list = (await w.call('/api/songs', {}, w.t)).data.songs.map((x) => x.id);
  assert.ok(!list.includes(a) && list.includes(b));
  await w.call('/api/t/song/create', { title: 'Alter Titel' }, w.t);
  assert.ok((await w.call('/api/songs', {}, w.t)).data.songs.some((x) => x.id === a), 'neu anlegen holt ihn zurück');
});

test('Song Videos getrennt nach Schlagzeug und Gitarre', async () => {
  const w = await world();
  const sg = (await w.call('/api/t/song/create', { title: 'Zwei Instrumente' }, w.t)).data.id;
  await w.call('/api/t/song/links/add', { song_id: sg, lines: 'Original | https://youtu.be/aaaaaaaaaaa' }, w.t);
  await w.call('/api/t/song/links/add', { song_id: sg, lines: 'Original | https://youtu.be/bbbbbbbbbbb', instrument: 'guitar' }, w.t);
  let d = (await w.call('/api/song', { id: sg }, w.t)).data;
  assert.deepEqual(d.links.map((l) => l.instrument).sort(), ['drums', 'guitar']);
  // Farbmarken: Songliste kennt Gitarren (gv) und Schlagzeug Videos (dv)
  const h = (await w.call('/api/songs', {}, w.t)).data.songs.find((x) => x.id === sg);
  assert.equal(h.gv, true); assert.equal(h.dv, true);
  const dl = d.links.find((l) => l.instrument === 'drums');
  await w.call('/api/t/song/link/update', { id: dl.id, version: 'Easy', instrument: 'guitar' }, w.t);
  d = (await w.call('/api/song', { id: sg }, w.t)).data;
  assert.deepEqual(d.links.map((l) => l.instrument), ['guitar', 'guitar']);
  await w.call('/api/t/song/link/delete', { id: dl.id }, w.t);
  assert.equal((await w.call('/api/song', { id: sg }, w.t)).data.links.length, 1);
  const h2 = (await w.call('/api/songs', {}, w.t)).data.songs.find((x) => x.id === sg);
  assert.equal(h2.gv, true); assert.equal(h2.dv, false);
});

test('Gitarre: Tonleiter wird gespeichert und geprüft', async () => {
  const w = await world();
  const g = { kind: 'guitar', bpm: 70, chords: [], scale: { root: 9, type: 'pent_moll', pos: 2 } };
  const r = await w.call('/api/t/exercise/save', { title: 'A Moll Pentatonik Lage 2', notation: g }, w.t);
  const e = (await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === r.data.id);
  assert.deepEqual(JSON.parse(e.notation).scale, { root: 9, type: 'pent_moll', pos: 2 });
  const bad = await w.call('/api/t/exercise/save', { title: 'Kaputt', notation: { kind: 'guitar', scale: { root: 99, type: 'xx', pos: 50 } } }, w.t);
  const e2 = (await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === bad.data.id);
  assert.equal(JSON.parse(e2.notation).scale, undefined, 'unbekannte Tonleiter fällt weg');
});

test('Gitarre: Fingersatz der Tonleiter bleibt erhalten', async () => {
  const w = await world();
  const r = await w.call('/api/t/exercise/save', { title: 'D Dorisch Box A', notation: { kind: 'guitar', scale: { root: 2, type: 'dorisch', pos: 1, sys: 'a' } } }, w.t);
  const e = (await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === r.data.id);
  assert.equal(JSON.parse(e.notation).scale.sys, 'a');
});

test('Lernspiele melden Fortschritt an die Schülerakte', async () => {
  const w = await world();
  assert.equal((await w.call('/api/my/game', { game: 'noten', done: [1, 2, 99], total: 7 }, w.ta)).data.ok, true);
  await w.call('/api/my/game', { game: 'werte', done: [1, 2, 3, 4, 5, 6, 7, 8], total: 8, cert: '2026-11-16' }, w.ta);
  assert.equal((await w.call('/api/my/game', { game: 'quatsch' }, w.ta)).status, 400);
  assert.equal((await w.call('/api/my/game', { game: 'noten', done: [1] }, w.t)).data.ok, false, 'Lehrer meldet nichts');
  const f = (await w.call('/api/t/student', { id: w.a }, w.t)).data;
  const n = f.games.find((g) => g.game === 'noten'), v = f.games.find((g) => g.game === 'werte');
  assert.deepEqual(n.done, [1, 2], 'ungültige Stufen fallen weg'); assert.equal(n.cert, null); assert.equal(v.cert, '2026-11-16');
  assert.equal((await w.call('/api/t/student', { id: w.b }, w.t)).data.games.length, 0, 'andere Schüler unberührt');
});

test('Noten: 8tel Triolen bleiben gespeichert, 4. Platz der Gruppe wird geleert', async () => {
  const w = await world();
  const tr = { sn: [0, 1, 2, 3, 4, 8, 12], bd: [7] };
  const r = await w.call('/api/t/exercise/save', { title: 'Triolen Test', notation: { v: 2, sig: '4/4', bars: 1, bpm: 70, tracks: tr, trip: [0, 1, 99] } }, w.t);
  const n = JSON.parse((await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === r.data.id).notation);
  assert.deepEqual(n.trip, [0, 1]); assert.deepEqual(n.tracks.sn, [0, 1, 2, 4, 8, 12]); assert.deepEqual(n.tracks.bd, []);
  const r2 = await w.call('/api/t/exercise/save', { title: 'Triolen 68', notation: { v: 2, sig: '6/8', bars: 1, tracks: { sn: [0] }, trip: [0] } }, w.t);
  assert.equal(JSON.parse((await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === r2.data.id).notation).trip, undefined, 'keine Triolen in 6/8');
});

test('Noten: Viertel und 16tel Triolen werden gespeichert und geprüft', async () => {
  const w = await world();
  const nt = { v: 2, sig: '4/4', bars: 1, bpm: 70, tracks: { sn: [0, 4, 9, 12], hh: [8] }, trip: [0],
    tup: [{ g: 1, t: '16' }, { g: 2, t: 'q' }, { g: 3, t: '16' }, { g: 0, t: '16' }],
    tupn: { sn: ['1:0', '1:5', '1:9', '2:2', '7:1'], bd: ['2:0'] } };
  const r = await w.call('/api/t/exercise/save', { title: 'Tuplet Test', notation: nt }, w.t);
  const n = JSON.parse((await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === r.data.id).notation);
  assert.deepEqual(n.tup, [{ g: 1, t: '16' }, { g: 2, t: 'q' }], 'überlappende und belegte Schläge fallen weg');
  assert.deepEqual(n.tupn, { sn: ['1:0', '1:5', '2:2'], bd: ['2:0'] });
  assert.deepEqual(n.tracks.sn, [0], 'normale Noten in Triolen Schlägen werden geleert'); assert.deepEqual(n.tracks.hh, []);
  const r2 = await w.call('/api/t/exercise/save', { title: 'Tuplet Taktgrenze', notation: { v: 2, sig: '4/4', bars: 2, tracks: {}, tup: [{ g: 3, t: 'q' }] } }, w.t);
  assert.equal(JSON.parse((await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === r2.data.id).notation).tup, undefined, 'Viertel Triole nicht über die Taktgrenze');
});

test('Lehrer Code als Secret: Trennzeichen egal, Secret geht vor altem Hash, zu kurzes Secret zählt nicht', async () => {
  const w = setup();
  w.env.TEACHER_CODE = 'lehrer-2345 xy';
  w.env.TEACHER_CODE_HASH = 'ff'.repeat(32); // alter Hash darf nicht mehr gewinnen
  assert.equal((await w.call('/api/login', { code: 'LEHRER2345XY' })).status, 200);
  assert.equal((await w.call('/api/login', { code: 'LEHRER-2345-XY' })).status, 200);
  const k = setup();
  k.env.TEACHER_CODE = 'ABC';
  assert.equal((await k.call('/api/login', { code: 'ABCABCABC' }, null, '2.2.2.2')).status, 401);
  const o = setup();
  delete o.env.TEACHER_CODE;
  assert.equal((await o.call('/api/login', { code: 'LEHRER2345XY' }, null, '3.3.3.3')).status, 401); // ohne Secret und ohne Hash kein Lehrer Zugang
});

test('TEACHER_SESSIONS_AFTER sperrt ältere Lehrer Anmeldungen, Schüler bleiben angemeldet', async () => {
  const w = await world();
  assert.equal((await w.call('/api/home', {}, w.t)).status, 200);
  w.env.TEACHER_SESSIONS_AFTER = new Date(Date.now() + 60000).toISOString();
  assert.equal((await w.call('/api/home', {}, w.t)).status, 401);
  assert.equal((await w.call('/api/home', {}, w.ta)).status, 200);
  w.env.TEACHER_SESSIONS_AFTER = new Date(Date.now() - 60000).toISOString();
  const t2 = (await w.call('/api/login', { code: 'LEHRER2345XY' })).data.token;
  assert.equal((await w.call('/api/home', {}, t2)).status, 200);
});

test('Kein Lehrer Code und kein Hash in wrangler.toml', async () => {
  const { readFileSync } = await import('node:fs');
  const toml = readFileSync(fileURLToPath(new URL('../../wrangler.toml', import.meta.url)), 'utf8').replace(/^\s*#.*$/gm, '');
  assert.ok(!/TEACHER_CODE/.test(toml), 'TEACHER_CODE oder TEACHER_CODE_HASH gehört nicht ins Repo');
  assert.ok(!/\b[0-9a-f]{64}\b/.test(toml), 'kein Hash im Repo');
});

// ---------- Missionen (ph-v108) ----------
async function missionWorld() {
  const w = await world();
  const sid = (await w.call('/api/t/song/create', { title: 'Thank God Im Free' }, w.t)).data.id;
  const p1 = (await w.call('/api/t/song/part/save', { song_id: sid, title: 'Groove Strophe', notation: { sig: '4/4', bars: 1, tracks: { bd: [0, 8], sn: [4, 12] } } }, w.t)).data.id;
  const p2 = (await w.call('/api/t/song/part/save', { song_id: sid, title: 'Fill 1', notation: { sig: '4/4', bars: 1, tracks: { sn: [0, 2, 4, 6] } } }, w.t)).data.id;
  const mid = (await w.call('/api/t/mission/save', { title: 'Thank God Im Free spielen', goal: 'Ganzer Song mit Video', instrument: 'drums' }, w.t)).data.id;
  const s1 = (await w.call('/api/t/mission/step/add', { mission_id: mid, kind: 'part', part_id: p1, start_bpm: 60, target_bpm: 128 }, w.t)).data.id;
  const s2 = (await w.call('/api/t/mission/step/add', { mission_id: mid, kind: 'part', part_id: p2 }, w.t)).data.id;
  const s3 = (await w.call('/api/t/mission/step/add', { mission_id: mid, kind: 'song', song_id: sid, version: 'Original' }, w.t)).data.id;
  return { ...w, sid, p1, p2, mid, s1, s2, s3 };
}

test('Missionen: nur Oti baut und gibt auf, Schüler sieht nur eigene Mission', async () => {
  const w = await missionWorld();
  assert.equal((await w.call('/api/t/missions', {}, w.ta)).status, 403);
  assert.equal((await w.call('/api/t/mission/save', { title: 'X' }, w.ta)).status, 403);
  const list = (await w.call('/api/t/missions', {}, w.t)).data.missions;
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].steps.map((x) => x.title), ['Thank God Im Free: Groove Strophe', 'Thank God Im Free: Fill 1', 'Thank God Im Free (Original)']);
  const r = (await w.call('/api/t/mission/assign', { mission_id: w.mid, student_ids: [w.a] }, w.t)).data;
  assert.deepEqual(r.assigned, ['Anna']);
  const home = (await w.call('/api/home', {}, w.ta)).data;
  assert.equal(home.missions.length, 1);
  assert.deepEqual(home.missions[0].steps.map((x) => x.status), ['offen', 'gesperrt', 'gesperrt']);
  const step1 = home.assignments.find((a) => a.id === home.missions[0].steps[0].assignment_id);
  assert.equal(step1.part_id, w.p1);
  assert.equal(step1.start_bpm, 60);
  assert.equal(step1.target_bpm, 128);
  assert.equal((await w.call('/api/home', {}, w.tb)).data.missions.length, 0);
});

test('Missionen: fertig melden schaltet nicht frei, erst Otis Haken; am Ende geschafft', async () => {
  const w = await missionWorld();
  await w.call('/api/t/mission/assign', { mission_id: w.mid, student_ids: [w.a] }, w.t);
  let m = (await w.call('/api/home', {}, w.ta)).data.missions[0];
  const a1 = m.steps[0].assignment_id;
  await w.call('/api/assignment/toggle', { id: a1, done: true }, w.ta);
  m = (await w.call('/api/home', {}, w.ta)).data.missions[0];
  assert.equal(m.steps[0].reported, true);
  assert.equal(m.steps[1].status, 'gesperrt');
  await w.call('/api/t/assignment/status', { id: a1, status: 'erledigt' }, w.t);
  m = (await w.call('/api/home', {}, w.ta)).data.missions[0];
  assert.deepEqual(m.steps.map((x) => x.status), ['fertig', 'offen', 'gesperrt']);
  assert.equal(m.done, 1);
  // Schritt 2 in der Stunde schließen (close_assignments), Schritt 3 per Löschen überspringen
  await w.call('/api/t/lesson/finish', { student_id: w.a, date: '2026-11-19', close_assignments: [m.steps[1].assignment_id] }, w.t);
  m = (await w.call('/api/home', {}, w.ta)).data.missions[0];
  assert.deepEqual(m.steps.map((x) => x.status), ['fertig', 'fertig', 'offen']);
  await w.call('/api/t/assignment/status', { id: m.steps[2].assignment_id, status: 'erledigt' }, w.t);
  m = (await w.call('/api/home', {}, w.ta)).data.missions[0];
  assert.equal(m.status, 'fertig');
  assert.ok(m.done_at);
  assert.equal(m.done, 3);
  const file = (await w.call('/api/t/student', { id: w.a }, w.t)).data;
  assert.equal(file.missions[0].status, 'fertig');
});

test('Missionen: Wiederöffnen setzt den Schritt zurück, Löschen zählt als erledigt', async () => {
  const w = await missionWorld();
  await w.call('/api/t/mission/assign', { mission_id: w.mid, student_ids: [w.a] }, w.t);
  let m = (await w.call('/api/home', {}, w.ta)).data.missions[0];
  const a1 = m.steps[0].assignment_id;
  await w.call('/api/t/assignment/status', { id: a1, status: 'erledigt' }, w.t);
  await w.call('/api/t/assignment/status', { id: a1, status: 'offen' }, w.t);
  m = (await w.call('/api/home', {}, w.ta)).data.missions[0];
  assert.equal(m.steps[0].status, 'offen');
  await w.call('/api/t/assignment/delete', { id: m.steps[1].assignment_id }, w.t);
  await w.call('/api/t/assignment/delete', { id: a1 }, w.t);
  m = (await w.call('/api/home', {}, w.ta)).data.missions[0];
  assert.deepEqual(m.steps.map((x) => x.status), ['fertig', 'fertig', 'offen']);
});

test('Missionen: Instrument passt, keine doppelte Mission, vorhandene Hausaufgabe wird verknüpft', async () => {
  const w = await missionWorld();
  const g = (await w.call('/api/t/student/save', { first_name: 'Fiona', birth_year: 2010, instrument: 'Gitarre' }, w.t)).data.id;
  const d = (await w.call('/api/t/student/save', { first_name: 'Andrei', birth_year: 2010, instrument: 'Schlagzeug und Gitarre' }, w.t)).data.id;
  const gm = (await w.call('/api/t/mission/save', { title: 'Akkorde G C D', instrument: 'guitar' }, w.t)).data.id;
  await w.call('/api/t/mission/step/add', { mission_id: gm, kind: 'text', free_text: 'G zu C wechseln, 1 Minute' }, w.t);
  const r1 = (await w.call('/api/t/mission/assign', { mission_id: w.mid, student_ids: [g, d] }, w.t)).data;
  assert.deepEqual(r1.assigned, ['Andrei']);
  assert.match(r1.skipped[0], /Fiona/);
  const r2 = (await w.call('/api/t/mission/assign', { mission_id: gm, student_ids: [g, d, w.a] }, w.t)).data;
  assert.deepEqual(r2.assigned, ['Fiona', 'Andrei']);
  const r3 = (await w.call('/api/t/mission/assign', { mission_id: w.mid, student_ids: [d] }, w.t)).data;
  assert.match(r3.skipped[0], /läuft schon/);
  // Baustein schon als normale Hausaufgabe offen: wird verknüpft, nicht doppelt angelegt
  await w.call('/api/t/assignment/add', { student_id: w.b, part_id: w.p1 }, w.t);
  await w.call('/api/t/mission/assign', { mission_id: w.mid, student_ids: [w.b] }, w.t);
  const fb = (await w.call('/api/t/student', { id: w.b }, w.t)).data;
  assert.equal(fb.assignments.filter((a) => a.part_id === w.p1).length, 1);
  assert.equal(fb.missions[0].steps[0].assignment_id, fb.assignments.find((a) => a.part_id === w.p1).id);
});

test('Missionen: Schritte sortieren und löschen, Mission beenden, Schüler löschen räumt auf', async () => {
  const w = await missionWorld();
  assert.equal((await w.call('/api/t/mission/steps/reorder', { mission_id: w.mid, ids: [w.s3, w.s1] }, w.t)).status, 400);
  await w.call('/api/t/mission/steps/reorder', { mission_id: w.mid, ids: [w.s2, w.s1, w.s3] }, w.t);
  let list = (await w.call('/api/t/missions', {}, w.t)).data.missions;
  assert.equal(list[0].steps[0].id, w.s2);
  await w.call('/api/t/mission/step/delete', { id: w.s3 }, w.t);
  list = (await w.call('/api/t/missions', {}, w.t)).data.missions;
  assert.equal(list[0].steps.length, 2);
  await w.call('/api/t/mission/assign', { mission_id: w.mid, student_ids: [w.a] }, w.t);
  const sm = (await w.call('/api/t/student', { id: w.a }, w.t)).data.missions[0];
  await w.call('/api/t/mission/cancel', { id: sm.id }, w.t);
  const f = (await w.call('/api/t/student', { id: w.a }, w.t)).data;
  assert.equal(f.missions.length, 0);
  assert.ok(f.assignments.some((a) => a.part_id === w.p2 && a.status === 'offen'), 'offene Hausaufgabe bleibt');
  await w.call('/api/t/mission/assign', { mission_id: w.mid, student_ids: [w.a] }, w.t);
  await w.call('/api/t/student/delete', { id: w.a }, w.t);
  const left = await w.env.DB.prepare('SELECT COUNT(*) AS n FROM student_missions').first();
  assert.equal(left.n, 0);
  await w.call('/api/t/mission/archive', { id: w.mid }, w.t);
  assert.equal((await w.call('/api/t/missions', {}, w.t)).data.missions.length, 0);
});

test('Triolen Zusätze bleiben beim Speichern erhalten, 20 Takte erlaubt', async () => {
  const w = await world();
  const nt = { sig: '4/4', bars: 20, tracks: { bd: [0, 319, 320] }, tup: [{ g: 1, t: '16' }], tupn: { sn: ['1:0', '1:2', '1:4'] }, tdyn: { 'sn:1:0': 'a', 'sn:1:2': 's', 'sn:1:5': 'a' }, tflam: { 'sn:1:4': 1, 'sn:9:0': 1 }, tstick: { '1:0': 'R', '1:1': 'L', '1:7': 'R', '2:0': 'L' } };
  const id = (await w.call('/api/t/exercise/save', { title: 'Triolen', notation: nt }, w.t)).data.id;
  const n = JSON.parse((await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === id).notation);
  assert.equal(n.bars, 20); assert.deepEqual(n.tracks.bd, [0, 319]);
  assert.deepEqual(n.tdyn, { 'sn:1:0': 'a', 'sn:1:2': 's' }); assert.deepEqual(n.tflam, { 'sn:1:4': 1 }); assert.deepEqual(n.tstick, { '1:0': 'R', '1:1': 'L' });
});

test('Neu seit dem letzten Besuch: Notizen, eigene Ziele, Beats; Gesehen pro Schüler; Push gebündelt', async () => {
  const w = await world();
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const b64 = (u) => Buffer.from(u).toString('base64url');
  const keys = { p256dh: b64(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))), auth: b64(crypto.getRandomValues(new Uint8Array(16))) };
  const sent = []; const real = globalThis.fetch;
  globalThis.fetch = async (u, o) => { sent.push({ u: String(u), h: o && o.headers }); return new Response(null, { status: 201 }); };
  try {
    await w.call('/api/t/push/subscribe', { endpoint: 'https://push.example/neu', keys }, w.t);
    const start = new Date(Date.now() - 600000).toISOString(), end = new Date(Date.now() - 60000).toISOString(), day = end.slice(0, 10);
    const base = { started_at: start, ended_at: end, local_date: day, seconds: 540 };
    await w.call('/api/session/add', { ...base, client_id: 'n0' }, w.ta);
    assert.equal(sent.length, 0, 'ohne Notiz kein Push');
    await w.call('/api/session/add', { ...base, client_id: 'n1', exercise_id: w.ex, note: 'Takt 3 klappt nicht' }, w.ta);
    assert.equal(sent.length, 1, 'Notiz meldet'); assert.equal(sent[0].h.Topic, 'neu-' + w.a, 'ein Tag pro Schüler, neue Meldung ersetzt alte');
    await w.call('/api/goal/add', { title: 'Fill auf 100' }, w.tb); assert.equal(sent.length, 2, 'eigenes Ziel meldet');
    const nt = { sig: '4/4', bars: 1, tracks: { bd: [0], sn: [4] } };
    const bid = (await w.call('/api/my/beat/save', { title: 'Mein Fill', notation: nt }, w.tb)).data.id; assert.equal(sent.length, 3, 'neuer Beat meldet');
    let news = (await w.call('/api/home', {}, w.t)).data.news;
    const A = news.find((g) => g.student_id === w.a), B = news.find((g) => g.student_id === w.b);
    assert.equal(A.items.length, 1); assert.equal(A.items[0].kind, 'note'); assert.equal(A.items[0].text, 'Takt 3 klappt nicht'); assert.equal(A.items[0].title, 'Paradiddle Groove');
    assert.deepEqual(B.items.map((x) => x.kind).sort(), ['beat', 'goal']);
    assert.ok(!JSON.stringify(news).includes('Groove auf 96'), 'Ziele von Oti zählen nicht');
    assert.equal((await w.call('/api/t/news', {}, w.ta)).status, 403, 'Schüler sieht keine Neuigkeiten');
    await w.call('/api/t/news/seen', { student_id: w.a }, w.t);
    news = (await w.call('/api/t/news', {}, w.t)).data.news;
    assert.ok(!news.find((g) => g.student_id === w.a), 'Anna gesehen'); assert.ok(news.find((g) => g.student_id === w.b), 'Ben noch neu');
    await w.call('/api/t/news/seen', {}, w.t);
    assert.equal((await w.call('/api/t/news', {}, w.t)).data.news.length, 0, 'alles gesehen');
    await new Promise((r) => setTimeout(r, 5));
    await w.call('/api/my/beat/save', { id: bid, title: 'Mein Fill 2', notation: nt }, w.tb);
    assert.equal(sent.length, 3, 'Bearbeiten ohne Push');
    news = (await w.call('/api/t/news', {}, w.t)).data.news;
    assert.equal(news[0].items[0].kind, 'beat_edit', 'Bearbeitung steht trotzdem in der Karte');
  } finally { globalThis.fetch = real; }
});

test('Songform Spiel: alle Bausteine mit Noten für Schüler lesbar, ohne Anmeldung nicht', async () => {
  const w = await world();
  const sid = (await w.call('/api/t/song/create', { title: 'Testsong' }, w.t)).data.id;
  await w.call('/api/t/song/part/save', { song_id: sid, title: 'Groove Strophe', notation: { sig: '4/4', bars: 1, tracks: { bd: [0, 8] } } }, w.t);
  await w.call('/api/t/song/part/save', { song_id: sid, title: 'Nur Video', url: 'youtu.be/abcdefghijk' }, w.t);
  const d = (await w.call('/api/game/parts', {}, w.ta)).data;
  const mine = d.parts.filter((p) => p.song === 'Testsong');
  assert.equal(mine.length, 1); assert.equal(mine[0].title, 'Groove Strophe'); assert.deepEqual(JSON.parse(mine[0].notation).tracks.bd, [0, 8]);
  assert.equal((await w.call('/api/game/parts', {})).status, 401);
});

test('Roadmap: speichern, prüfen, lesen (Schüler), löschen, nur Lehrer schreibt', async () => {
  const w = await world();
  const sg = (await w.call('/api/t/song/create', { title: 'Roadmap Song' }, w.t)).data.id;
  const rm = { sig: '4/4', bpm: 72, key: 'G', sections: [
    { id: 'v', type: 'verse', bars: [{ c: ['G'] }, { c: ['D/F#'] }, { c: ['Em7', 'C'] }, { c: ['%'], m: ['fill'] }] },
    { id: 'c', type: 'chorus', name: 'Chorus', bars: [{ c: ['C'], m: ['crash', 'quatsch'] }, { c: ['G'] }, { c: ['D'] }, { c: ['Em'], m: ['hit'], t: 'Stopp auf 4' }] },
  ], order: [{ s: 'v', x: 1, dyn: 'p' }, { s: 'c', x: 2, feel: 'h' }, { s: 'gibtsnicht' }, { s: 'c', x: 1, dyn: 'f', note: 'alle rein' }] };
  const r = await w.call('/api/t/song/roadmap', { song_id: sg, roadmap: rm }, w.t);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.roadmap.sections[1].bars[0].m, ['crash']);
  assert.equal(r.data.roadmap.order.length, 3);
  assert.equal(r.data.roadmap.order[1].feel, 'h');
  const d = (await w.call('/api/song', { id: sg }, w.ta)).data;
  assert.equal(d.roadmap.key, 'G'); assert.equal(d.roadmap.sections[0].bars[1].c[0], 'D/F#');
  // Unbekannter Akkord wird abgelehnt statt still verworfen
  const bad = await w.call('/api/t/song/roadmap', { song_id: sg, roadmap: { sections: [{ type: 'verse', bars: [{ c: ['Hallo'] }] }] } }, w.t);
  assert.equal(bad.status, 400); assert.match(bad.data.error, /Hallo/);
  assert.equal((await w.call('/api/t/song/roadmap', { song_id: sg, roadmap: { sections: [] } }, w.t)).status, 400);
  const long = { sections: [{ id: 'a', bars: Array.from({ length: 32 }, () => ({ c: ['G'] })) }], order: Array.from({ length: 20 }, () => ({ s: 'a', x: 1 })) };
  assert.equal((await w.call('/api/t/song/roadmap', { song_id: sg, roadmap: long }, w.t)).status, 400);
  assert.equal((await w.call('/api/t/song/roadmap', { song_id: sg, roadmap: rm }, w.ta)).status, 403);
  assert.equal((await w.call('/api/t/song/roadmap', { song_id: 'nix', roadmap: rm }, w.t)).status, 404);
  const home = (await w.call('/api/songs', {}, w.ta)).data.songs.find((x) => x.id === sg);
  assert.equal(home.rm, true);
  await w.call('/api/t/song/teaching', { song_id: sg, state: 'on', kind: 'jazz' }, w.t);
  assert.equal((await w.call('/api/songs', {}, w.t)).data.songs.find((x) => x.id === sg).kind, 'jazz');
  await w.call('/api/t/song/roadmap', { song_id: sg, roadmap: null }, w.t);
  assert.equal((await w.call('/api/song', { id: sg }, w.ta)).data.roadmap, null);
  assert.equal((await w.call('/api/songs', {}, w.ta)).data.songs.find((x) => x.id === sg).rm, false);
});

test('Roadmap Logik: Ablauf, Cheat Sheet, Transponieren, Nashville, Capo', async () => {
  const { createRequire } = await import('node:module');
  const R = createRequire(import.meta.url)('../../public/roadmap.js');
  const rm = { sig: '4/4', key: 'G', sections: [
    { id: 'v', type: 'verse', bars: [{ c: ['G'] }, { c: ['%'] }, { c: ['Em7', 'D/F#'] }, { c: ['C'] }] },
    { id: 'c', type: 'chorus', bars: [{ c: ['C'] }, { c: ['G'] }] },
    { id: 'b', type: 'bridge', bars: [{ c: ['Am'] }] },
  ], order: [{ s: 'v', x: 1 }, { s: 'c', x: 2 }, { s: 'b', x: 1 }, { s: 'c', x: 1, dyn: 'f' }] };
  assert.equal(R.cheatSheet(rm), 'V C x2 B C');
  const bars = R.expand(rm);
  assert.equal(bars.length, 4 + 4 + 1 + 2);
  assert.deepEqual(bars[1].chords, ['G']);
  assert.equal(bars[4].type, 'chorus'); assert.equal(bars[6].pass, 1); assert.equal(bars[9].dyn, 'f');
  assert.equal(R.duration(rm, 60), 44);
  assert.equal(R.transposeChord('D/F#', 2), 'E/G#');
  assert.equal(R.transposeChord('Em7', 3, true), 'Gm7');
  assert.equal(R.transposeChord('Bbmaj7', 2), 'Cmaj7');
  assert.equal(R.transposeKey('G', 3), 'Bb'); assert.equal(R.transposeKey('A', 1), 'Bb'); assert.equal(R.transposeKey('E', 2), 'F#');
  assert.equal(R.nashville('Em7', 'G'), '6m7'); assert.equal(R.nashville('D/F#', 'G'), '5/7'); assert.equal(R.nashville('C', 'G'), '4');
  assert.equal(R.nashville('G', 'Em'), 'b3'); assert.equal(R.nashville('Cm7', 'Cm'), '1m7');
  const cap = R.capoOptions('B');
  assert.deepEqual(cap[0], { shape: 'A', capo: 2 }); assert.ok(cap.some((x) => x.shape === 'G' && x.capo === 4));
  assert.equal(R.shapeChord('B', 4, 'G'), 'G'); assert.equal(R.shapeChord('F#/A#', 4, 'G'), 'D/F#');
  assert.equal(R.keyCycle('C').length, 12); assert.equal(new Set(R.keyCycle('C')).size, 12);
  assert.equal(R.cheatSheet({ sections: [{ id: 'a', type: 'verse', name: 'Strophe 1', bars: [] }, { id: 'b', type: 'verse', name: 'Strophe 2', bars: [] }], order: [{ s: 'a' }, { s: 'b' }] }), 'V1 V2');
});

test('Roadmap: iReal Pro Import (Otis Playlist) besteht die Server Prüfung', async () => {
  const fs = await import('node:fs');
  const { createRequire } = await import('node:module');
  const { cleanRoadmap } = await import('../src/roadmap.js');
  const R = createRequire(import.meta.url)('../../public/roadmap.js');
  const data = JSON.parse(fs.readFileSync(new URL('../../tools/ireal/jazz-einstieg.json', import.meta.url)));
  assert.equal(data.length, 9);
  for (const s of data) { const out = JSON.parse(cleanRoadmap(s.roadmap)); assert.deepEqual(R.expand(out).map((b) => b.chords), R.expand(s.roadmap).map((b) => b.chords), s.title); }
  // Ein Song Link wie aus iReal Pro (Blues Simple aus Otis Playlist)
  const link = 'irealb://Blues%20-%20Simple%3DExercise%3D%3DShuffle%3DA%3D4%3D1r34LbKcu7X7EZL7XyQKyX7AZL%20lcKQyX7ZDL%20x%20ZL%20x%20ZL%20lcQKcl%20A44T%5ByQ%7CD7XyQ%7CA7XyQKcl%20%20Z%20%3D%3D90%3D6===';
  const one = R.fromIreal(link);
  assert.equal(one.length, 1); assert.equal(one[0].title, 'Blues - Simple'); assert.equal(one[0].roadmap.key, 'A');
  assert.equal(R.cheatSheet(one[0].roadmap), 'Blues'); assert.equal(R.totalBars(one[0].roadmap), 12);
  assert.ok(cleanRoadmap(one[0].roadmap));
});

test('Lernspiele: Spielzeit wird extra gezählt und in Akte und Schüleransicht geliefert', async () => {
  const w = await world();
  const day = new Date().toISOString().slice(0, 10);
  assert.equal((await w.call('/api/my/game', { game: 'takt', add_seconds: 120, local_date: day }, w.ta)).status, 200);
  await w.call('/api/my/game', { game: 'takt', add_seconds: 9999, local_date: day }, w.ta);
  assert.equal((await w.call('/api/my/game', { game: 'takt', add_seconds: 60, local_date: 'gestern' }, w.ta)).status, 400);
  const me = (await w.call('/api/home', {}, w.ta)).data;
  assert.deepEqual(me.game_time.map((r) => [r.game, r.seconds]), [['takt', 720]]);
}); 

test('Serie: Zieltage pro Schüler (Lehrer setzt, Schüler sieht), Ferienpause und längste Serie', async () => {
  const w = await world();
  assert.equal((await w.call('/api/home', {}, w.ta)).data.streak_days, 3);
  assert.equal((await w.call('/api/t/student/streak', { id: w.a, days: 2 }, w.t)).status, 200);
  assert.equal((await w.call('/api/home', {}, w.ta)).data.streak_days, 2);
  assert.equal((await w.call('/api/t/student', { id: w.a }, w.t)).data.streak_days, 2);
  assert.equal((await w.call('/api/t/student/streak', { id: w.a, days: 9 }, w.t)).status, 400);
  assert.equal((await w.call('/api/t/student/streak', { id: w.a, days: 4 }, w.ta)).status, 403);
  const { createRequire } = await import('node:module');
  const P = createRequire(import.meta.url)('../../public/progress.js');
  // Herbstferien 26.10. bis 31.10.2026: Woche ohne Üben bricht die Serie nicht
  const dates = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-19', '2026-10-20', '2026-10-21', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-09'];
  const r = P.streak(dates, 3, '2026-11-11');
  assert.equal(r.weeks, 3, '2 Wochen vor den Ferien plus Woche danach, Ferienwoche pausiert'); assert.equal(r.paused, 1);
  assert.equal(r.current.n, 1); assert.equal(r.left, 2); assert.equal(r.current.done, false);
  // Normale Woche ohne Üben bricht die Serie
  const r2 = P.streak(['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-16', '2026-11-17', '2026-11-18'], 3, '2026-11-18');
  assert.equal(r2.weeks, 1); assert.equal(r2.best, 1);
  assert.equal(P.streak(['2026-11-16'], 1, '2026-11-18').weeks, 1, 'Zieltag 1 erreicht zählt sofort');
  assert.equal(P.holidayWeek('2026-12-21'), true); assert.equal(P.holidayWeek('2026-11-16'), false);
  assert.equal(P.dayStreakBest(['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-05']), 3);
  const m = P.month(2026, 10, { '2026-11-03': 20 }, '2026-11-23');
  assert.equal(m.length % 7, 0); assert.equal(m[0].date, '2026-10-26'); assert.ok(m.find((c) => c.date === '2026-11-03').played);
});

test('Übe Erinnerungen: Abo nur Schüler, unter 16 nur mit Einwilligung, Regeln für Tag, Stunde, Sonntag, Ferien, Serie', async () => {
  const w = await world();
  const sub = { endpoint: 'https://push.example/abc', keys: { p256dh: 'p'.repeat(40), auth: 'a'.repeat(16) } };
  assert.equal((await w.call('/api/my/push/subscribe', sub, w.ta)).status, 403, 'Anna ist minderjährig, Eltern haben noch nicht zugestimmt');
  assert.equal((await w.call('/api/my/push/subscribe', sub, w.t)).status, 403, 'Lehrer nicht');
  assert.equal((await w.call('/api/my/push/subscribe', sub, w.tb)).status, 200, 'Ben ist erwachsen');
  assert.deepEqual((await w.call('/api/home', {}, w.tb)).data.push, { prefs: { days: [1, 2, 3, 4, 5], hour: 17 }, subs: 1 });
  assert.equal((await w.call('/api/my/push/prefs', { days: [7, 9], hour: 17 }, w.tb)).status, 400, 'Sonntag nicht wählbar');
  assert.deepEqual((await w.call('/api/my/push/prefs', { days: [1, 3, 6], hour: 30 }, w.tb)).data.prefs, { days: [1, 3, 6], hour: 17 });
  const sent = []; const send = async (x, p) => { sent.push(p); return { ok: true }; };
  // Mi 25.11.2026, 17 Uhr in Berlin (16 Uhr UTC), Ben hat heute nicht geübt
  let r = await sendStudentReminders(w.env, new Date('2026-11-25T16:20:00Z'), send);
  assert.equal(r.sent, 1); assert.match(sent[0].body, /Ben, heute noch nicht geübt/);
  r = await sendStudentReminders(w.env, new Date('2026-11-25T16:40:00Z'), send); assert.equal(r.sent, 0, 'höchstens 1 pro Tag');
  r = await sendStudentReminders(w.env, new Date('2026-11-26T16:20:00Z'), send); assert.equal(r.sent, 0, 'Donnerstag nicht gewählt');
  r = await sendStudentReminders(w.env, new Date('2026-11-29T16:20:00Z'), send); assert.equal(r.sent, 0, 'Sonntag still');
  r = await sendStudentReminders(w.env, new Date('2026-12-28T16:20:00Z'), send); assert.equal(r.sent, 0, 'Weihnachtsferien still');
  // Heute schon geübt: keine Erinnerung
  await w.call('/api/session/add', { client_id: 'b1', seconds: 600, local_date: '2026-11-30', started_at: '2026-11-30T15:00:00Z', ended_at: '2026-11-30T15:10:00Z' }, w.tb);
  r = await sendStudentReminders(w.env, new Date('2026-11-30T16:20:00Z'), send); assert.equal(r.sent, 0, 'schon geübt');
  // Abmelden
  await w.call('/api/my/push/unsubscribe', { endpoint: sub.endpoint }, w.tb);
  assert.equal((await w.call('/api/home', {}, w.tb)).data.push.subs, 0);
});

test('Übe Erinnerungen: Serien Warnung und gleiche Regeln wie in der App', async () => {
  const { reminderText, weekStreak, HOLIDAYS_BW } = await import('../src/progress.js');
  const { createRequire } = await import('node:module');
  const P = createRequire(import.meta.url)('../../public/progress.js');
  assert.deepEqual(HOLIDAYS_BW, P.HOLIDAYS_BW, 'Ferien in App und Server gleich');
  const dates = ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-23'];
  for (const today of ['2026-11-25', '2026-11-27', '2026-11-04']) { const a = weekStreak(dates, 3, today), b = P.streak(dates, 3, today); assert.equal(a.weeks, b.weeks, today); assert.equal(a.left, b.left, today); }
  const prefs = { days: [1, 2, 3, 4, 5, 6], hour: 17 };
  // Freitag, 1 von 3 Tagen, nur noch Fr, Sa, So: Serie in Gefahr
  const m = reminderText({ name: 'Ben', prefs, now: { date: '2026-11-27', hour: 17, weekday: 5 }, dates, target: 3, sentToday: false });
  assert.equal(m.kind, 'serie'); assert.match(m.title, /2 Wochen/); assert.match(m.body, /Noch 2 Tage/);
  const m2 = reminderText({ name: 'Ben', prefs, now: { date: '2026-11-24', hour: 17, weekday: 2 }, dates, target: 3, sentToday: false });
  assert.equal(m2.kind, 'ueben');
  assert.equal(reminderText({ name: 'Ben', prefs, now: { date: '2026-11-24', hour: 16, weekday: 2 }, dates, target: 3, sentToday: false }), null, 'falsche Stunde');
});

test('Kurs Worship E Gitarre: Import, zehn Level, Gitarrenkurs, Schüler sieht keine Lehrer Hinweise', async () => {
  const fs = await import('node:fs');
  const w = await world();
  const data = JSON.parse(fs.readFileSync(new URL('../../tools/kurse/worship-e-gitarre.json', import.meta.url)));
  const r = await w.call('/api/t/course/import', data, w.t);
  assert.equal(r.status, 200);
  const c = (await w.call('/api/course', { course: 'worship' }, w.t)).data;
  assert.equal(c.course, 'worship'); assert.equal(c.levels.length, 10); assert.equal(c.lessons.length, data.lessons.length);
  assert.ok(c.lessons.every((l) => l.level >= 1 && l.level <= 10), 'Lektionen nur in Level 1 bis 10');
  assert.deepEqual(c.lessons.map((l) => l.num).sort((a, b) => a - b), data.lessons.map((_, i) => i + 1), 'Nummern lückenlos');
  assert.equal((await w.call('/api/course', { course: 'guitar' }, w.t)).data.lessons.length, 0, 'Grundkurs unverändert');
  const cs = (await w.call('/api/course', { course: 'worship' }, w.tb)).data;
  assert.ok(!JSON.stringify(cs).includes('Lehrer Hinweis'), 'material nur für Oti');
  assert.equal((await w.call('/api/t/course/path', { student_id: w.b, course: 'worship' }, w.t)).status, 200, 'worship ist ein gültiger Weg Kurs');
});

test('Kurs Indie Gitarre: Import, dritter Kurs, Gitarrenschüler wählen ihn', async () => {
  const fs = await import('node:fs');
  const w = await world();
  const data = JSON.parse(fs.readFileSync(new URL('../../tools/kurse/indie-gitarre.json', import.meta.url)));
  const r = await w.call('/api/t/course/import', data, w.t);
  assert.equal(r.status, 200);
  const c = (await w.call('/api/course', { course: 'indie' }, w.t)).data;
  assert.equal(c.course, 'indie'); assert.equal(c.levels.length, 6); assert.equal(c.lessons.length, 17);
  assert.equal((await w.call('/api/course', { course: 'drums' }, w.t)).data.lessons.length, 0, 'Indie Import ändert den Schlagzeugkurs nicht');
  // Schüler sieht keine Lehrer Hinweise
  const cs = (await w.call('/api/course', { course: 'indie' }, w.tb)).data;
  const items = Object.values(cs.items || {}).flat ? Object.values(cs.items || {}).flat() : [];
  assert.ok(!JSON.stringify(cs).includes('Lehrer Hinweis'), 'material nur für Oti');
  assert.equal((await w.call('/api/t/course/level/add', { course: 'indie', name: 'Extra' }, w.t)).data.level, 7);
});

test('Kurs Funk Gitarre: Import, vierter Kurs, Gitarrenschüler mit Funk Lektionen starten im Funk Kurs', async () => {
  const fs = await import('node:fs');
  const w = await world();
  const indie = JSON.parse(fs.readFileSync(new URL('../../tools/kurse/indie-gitarre.json', import.meta.url)));
  const funk = JSON.parse(fs.readFileSync(new URL('../../tools/kurse/funk-gitarre.json', import.meta.url)));
  assert.equal(funk.course, 'funk');
  assert.equal((await w.call('/api/t/course/import', indie, w.t)).status, 200);
  assert.equal((await w.call('/api/t/course/import', funk, w.t)).status, 200);
  const c = (await w.call('/api/course', { course: 'funk' }, w.t)).data;
  assert.equal(c.course, 'funk'); assert.equal(c.levels.length, 6); assert.equal(c.lessons.length, 17);
  assert.equal(c.levels[0].name, 'Funk Starter');
  assert.equal((await w.call('/api/course', { course: 'indie' }, w.t)).data.lessons.length, 17, 'Funk Import ändert den Indie Kurs nicht');
  assert.equal((await w.call('/api/t/course/import', funk, w.t)).status, 409, 'zweiter Import ohne replace abgelehnt');
  // Jede Lektion hat Ziel, jedes Video eine YouTube Adresse
  for (const l of funk.lessons) {
    assert.ok(/^Ziel: /.test(l.body), 'Ziel in ' + l.title);
    for (const it of l.items.filter((i) => i.kind === 'video')) assert.match(it.url, /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/);
  }
  assert.ok(!JSON.stringify(funk).match(/[\u2013\u2014]/), 'keine Gedankenstriche');
  // Schüler sieht keine Lehrer Hinweise
  assert.ok(!JSON.stringify((await w.call('/api/course', { course: 'funk' }, w.tb)).data).includes('Lehrer Hinweis'));
  // Gitarrenprofil mit nur Funk Lektionen startet im Funk Kurs
  const g = (await w.call('/api/t/self/open', { instrument: 'guitar' }, w.t)).data;
  const f = c.lessons.filter((l) => l.level === 1);
  for (const l of f) assert.equal((await w.call('/api/t/course/assign', { student_id: 'self-guitar', lesson_id: l.id, status: 'offen' }, w.t)).status, 200);
  assert.equal((await w.call('/api/course', {}, g.token)).data.course, 'funk', 'mehr Funk als Indie Lektionen');
});

test('ph-v148 Kurs 10 Habits of Lincoln Brewster: Import, fünfter Kurs, Tab Übungen mit Raster 16, 32 und 48', async () => {
  const fs = await import('node:fs');
  const w = await world();
  const kurs = JSON.parse(fs.readFileSync(new URL('../../tools/kurse/brewster-gitarre.json', import.meta.url)));
  const ex = JSON.parse(fs.readFileSync(new URL('../../tools/kurse/brewster-uebungen.json', import.meta.url)));
  assert.equal(kurs.course, 'brewster');
  assert.equal((await w.call('/api/t/course/import', kurs, w.t)).status, 200);
  const c = (await w.call('/api/course', { course: 'brewster' }, w.t)).data;
  assert.equal(c.course, 'brewster'); assert.equal(c.levels.length, 3); assert.equal(c.lessons.length, 10);
  assert.deepEqual(c.lessons.map((l) => Number(l.title.match(/^Habit (\d+):/)[1])).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (const l of kurs.lessons) for (const it of l.items) assert.match(it.url, /^https:\/\/www\.youtube\.com\/watch\?v=37woSeVit-s&t=\d+s$/);
  assert.ok(!JSON.stringify(kurs).match(/[–—]/) && !JSON.stringify(ex).match(/[–—]/), 'keine Gedankenstriche');
  assert.equal((await w.call('/api/t/course/lesson/add', { course: 'brewster', level: 1, title: 'Test' }, w.t)).status, 200, 'Lektion im Brewster Kurs anlegen');
  // Alle 10 Übungen speichern: Raster bleibt, keine Note geht verloren
  for (const e of ex) {
    const r = await w.call('/api/t/exercise/save', e, w.t); assert.equal(r.status, 200, e.title);
    const saved = (await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === r.data.id);
    const n = JSON.parse(saved.notation);
    assert.equal(n.tab.notes.length, e.notation.tab.notes.length, 'alle Noten ' + e.title);
    assert.equal(n.tab.sub, e.notation.tab.sub, 'Raster ' + e.title);
    assert.equal(n.tab.bars, e.notation.tab.bars);
  }
  // Raster: unbekannt fällt auf 16, Schritte außerhalb des Rasters fliegen raus
  const r2 = await w.call('/api/t/exercise/save', { title: 'Raster Test V148', category: 'Gitarre', notation: { kind: 'guitar', tab: { bars: 1, sub: 20, notes: [[5, 3, 5], [5, 20, 5]] } } }, w.t);
  const n2 = JSON.parse((await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === r2.data.id).notation);
  assert.equal(n2.tab.sub, undefined); assert.deepEqual(n2.tab.notes, [[5, 3, 5]]);
  // Gitarrenprofil mit nur Brewster Lektionen startet im Brewster Kurs
  const g = (await w.call('/api/t/self/open', { instrument: 'guitar' }, w.t)).data;
  assert.equal((await w.call('/api/t/course/assign', { student_id: 'self-guitar', lesson_id: c.lessons[0].id, status: 'offen' }, w.t)).status, 200);
  assert.equal((await w.call('/api/course', {}, g.token)).data.course, 'brewster');
});

test('Kurs als Weg: ganzen Kurs aufgeben, nach Geschafft kommt die nächste Lektion', async () => {
  const fs = await import('node:fs');
  const w = await world();
  await w.call('/api/t/course/import', JSON.parse(fs.readFileSync(new URL('../../tools/kurse/funk-gitarre.json', import.meta.url))), w.t);
  await w.call('/api/t/self/open', { instrument: 'guitar' }, w.t);
  const sid = 'self-guitar';
  assert.equal((await w.call('/api/t/course/path', { student_id: sid, course: 'funk' }, w.ta)).status, 403, 'nur Lehrer');
  assert.equal((await w.call('/api/t/course/path', { student_id: sid, course: 'quatsch' }, w.t)).status, 400);
  const r = (await w.call('/api/t/course/path', { student_id: sid, course: 'funk' }, w.t)).data;
  let c = (await w.call('/api/course', { student_id: sid }, w.t)).data;
  assert.equal(c.course, 'funk', 'Weg bestimmt den Standardkurs'); assert.equal(c.path, 'funk');
  const l1 = c.lessons.find((l) => l.level === 1 && l.num === 1), l2 = c.lessons.find((l) => l.level === 1 && l.num === 2);
  assert.equal(r.next, l1.id); assert.equal(c.progress[l1.id].status, 'offen');
  // Zweites Setzen gibt nichts doppelt auf
  assert.equal((await w.call('/api/t/course/path', { student_id: sid, course: 'funk' }, w.t)).data.next, null);
  const a = (await w.call('/api/t/course/assign', { student_id: sid, lesson_id: l1.id, status: 'fertig' }, w.t)).data;
  assert.equal(a.next, l2.id, 'nächste Lektion automatisch');
  c = (await w.call('/api/course', { student_id: sid }, w.t)).data;
  assert.equal(c.progress[l2.id].status, 'offen');
  const home = (await w.call('/api/t/preview', { id: sid }, w.t)).data;
  assert.deepEqual(home.open_lessons.map((x) => [x.course, x.title]), [['funk', l2.title]], 'Home Daten enthalten die offene Kurslektion');
  assert.equal(home.open_lessons[0].videos, 2);
  // Weg beenden: nichts mehr automatisch, Aufgegebenes bleibt
  await w.call('/api/t/course/path', { student_id: sid, course: null }, w.t);
  assert.equal((await w.call('/api/t/course/assign', { student_id: sid, lesson_id: l2.id, status: 'fertig' }, w.t)).data.next, null);
  c = (await w.call('/api/course', { student_id: sid, course: 'funk' }, w.t)).data;
  assert.equal(c.path, null); assert.equal(Object.values(c.progress).filter((p) => p.status === 'offen').length, 0);
});

test('Wiederholung: abgeschlossener Song kommt nach 6 Wochen, dann alle 3 Monate, höchstens eine offen', async () => {
  const w = await world();
  const { scheduleReviews } = await import('../src/index.js');
  const DAY = 864e5, t0 = Date.parse('2026-01-05T10:00:00Z');
  const sid = (await w.call('/api/t/student/save', { first_name: 'Rev', birth_year: 2005, weekday: 2, lesson_time: '16:00', instrument: 'Schlagzeug' }, w.t)).data.id;
  const songs = [];
  for (const title of ['Alpha Song', 'Beta Song']) { const id = crypto.randomUUID(); w.env.DB.raw.prepare("INSERT INTO songs (id, title, updated_at) VALUES (?, ?, ?)").run(id, title, new Date(t0).toISOString()); songs.push(id); }
  // Zwei abgeschlossene Songs: Alpha vor 50 Tagen, Beta vor 45 Tagen
  const done = async (song, daysAgo, version) => { const aid = crypto.randomUUID(); w.env.DB.raw.prepare("INSERT INTO assignments (id, student_id, free_text, target_bpm, minutes_per_day, status, done_at, created_at) VALUES (?, ?, 'x', 120, 10, 'erledigt', ?, ?)").run(aid, sid, new Date(t0 - daysAgo * DAY).toISOString(), new Date(t0 - (daysAgo + 14) * DAY).toISOString()); w.env.DB.raw.prepare('INSERT INTO assignment_songs (assignment_id, song_id, version) VALUES (?, ?, ?)').run(aid, song, version); };
  await done(songs[0], 50, 'Original'); await done(songs[1], 45, 'Easy');
  assert.equal(await scheduleReviews(w.env, t0 - 10 * DAY), 0, 'vor 6 Wochen nichts');
  assert.equal(await scheduleReviews(w.env, t0), 1, 'eine Wiederholung');
  assert.equal(await scheduleReviews(w.env, t0), 0, 'höchstens eine offen');
  let f = (await w.call('/api/t/student', { id: sid }, w.t)).data;
  const rv = f.assignments.filter((a) => a.review);
  assert.equal(rv.length, 1); assert.equal(rv[0].song_id, songs[0], 'die am längsten fällige zuerst'); assert.equal(rv[0].free_text, 'Alpha Song (Original)'); assert.equal(rv[0].target_bpm, 120);
  // Schüler sieht die Markierung
  const home = (await w.call('/api/t/preview', { id: sid }, w.t)).data;
  assert.ok(home.assignments.find((a) => a.id === rv[0].id).review);
  // Wiederholung erledigt: dann kommt Beta, Alpha erst 3 Monate nach der Wiederholung
  w.env.DB.raw.prepare("UPDATE assignments SET status = 'erledigt', done_at = ? WHERE id = ?").run(new Date(t0 + DAY).toISOString(), rv[0].id);
  assert.equal(await scheduleReviews(w.env, t0 + 2 * DAY), 1);
  f = (await w.call('/api/t/student', { id: sid }, w.t)).data;
  const open = f.assignments.filter((a) => a.review && a.status === 'offen');
  assert.equal(open.length, 1); assert.equal(open[0].song_id, songs[1]); assert.equal(open[0].song_version, 'Easy');
  w.env.DB.raw.prepare("UPDATE assignments SET status = 'erledigt', done_at = ? WHERE id = ?").run(new Date(t0 + 3 * DAY).toISOString(), open[0].id);
  assert.equal(await scheduleReviews(w.env, t0 + 60 * DAY), 0, 'Alpha noch nicht wieder fällig');
  assert.equal(await scheduleReviews(w.env, t0 + 93 * DAY), 1, 'Alpha 3 Monate nach der Wiederholung');
  // Song schon offen: keine Wiederholung
  w.env.DB.raw.prepare("UPDATE assignments SET status = 'erledigt', done_at = ? WHERE status = 'offen' AND student_id = ?").run(new Date(t0 + 94 * DAY).toISOString(), sid);
  const oid = crypto.randomUUID(); w.env.DB.raw.prepare("INSERT INTO assignments (id, student_id, free_text, status, created_at) VALUES (?, ?, 'Beta Song', 'offen', ?)").run(oid, sid, new Date(t0).toISOString()); w.env.DB.raw.prepare('INSERT INTO assignment_songs (assignment_id, song_id, version) VALUES (?, ?, NULL)').run(oid, songs[1]);
  assert.equal(await scheduleReviews(w.env, t0 + 200 * DAY), 1, 'Alpha wieder, Beta ist offen und wird übersprungen');
  f = (await w.call('/api/t/student', { id: sid }, w.t)).data;
  assert.equal(f.assignments.filter((a) => a.review && a.status === 'offen')[0].song_id, songs[0]);
});

test('Mein Üben: Oti bekommt eigene Profile Gitarre (Indie Kurs) und Drums, versteckt in Liste und Neu', async () => {
  const fs = await import('node:fs');
  const w = await world();
  await w.call('/api/t/course/import', JSON.parse(fs.readFileSync(new URL('../../tools/kurse/indie-gitarre.json', import.meta.url))), w.t);
  assert.equal((await w.call('/api/t/self/open', { instrument: 'guitar' }, w.ta)).status, 403, 'nur Lehrer');
  const g = (await w.call('/api/t/self/open', { instrument: 'guitar' }, w.t)).data;
  assert.equal(g.role, 'student'); assert.ok(g.token);
  const home = (await w.call('/api/home', {}, g.token)).data;
  assert.equal(home.student.first_name, 'Oti'); assert.equal(home.student.instrument, 'Gitarre');
  const c = (await w.call('/api/course', {}, g.token)).data;
  assert.equal(c.course, 'indie', 'Gitarrenprofil startet im Indie Kurs');
  const d = (await w.call('/api/t/self/open', { instrument: 'drums' }, w.t)).data;
  const hd = (await w.call('/api/home', {}, d.token)).data;
  assert.equal(hd.student.instrument, 'Schlagzeug'); assert.notEqual(hd.student.id, home.student.id);
  assert.equal((await w.call('/api/course', {}, d.token)).data.course, 'drums');
  // Zweites Öffnen legt kein neues Profil an
  const g2 = (await w.call('/api/t/self/open', { instrument: 'guitar' }, w.t)).data;
  assert.equal((await w.call('/api/home', {}, g2.token)).data.student.id, home.student.id);
  // Üben wird gespeichert, taucht aber nicht in Otis Schülerliste auf
  const day = new Date().toISOString().slice(0, 10);
  const add = await w.call('/api/session/add', { client_id: 'self-1', free_text: 'Indie 1.1', note: 'Indie 1.1 lief gut', seconds: 600, local_date: day, started_at: new Date(Date.now() - 600000).toISOString(), ended_at: new Date().toISOString() }, g.token);
  assert.equal(add.status, 200, JSON.stringify(add.data));
  assert.equal((await w.call('/api/home', {}, g.token)).data.sessions.length, 1);
  const ov = (await w.call('/api/home', {}, w.t)).data;
  assert.ok(!ov.students.some((x) => x.first_name === 'Oti'), 'nicht in der Schülerliste');
  assert.ok(!JSON.stringify(ov.news || []).includes('lief gut'), 'nicht in Neu');
});

// Videos für Song Hausaufgaben (ganzer Song braucht ein Video, Oti 25.11.)
async function vids(w, sid, versions = ['Original', 'Reel', 'Easy']) {
  const lines = versions.map((v, i) => v + ' | https://youtu.be/vid' + String(i).padStart(8, '0')).join('\n');
  await w.call('/api/t/song/links/add', { song_id: sid, lines }, w.t);
}

test('Ganzer Song nur mit Video: ohne Video blockiert, falsche Version blockiert, Baustein geht', async () => {
  const w = await world();
  const sg = (await w.call('/api/t/song/create', { title: 'Ohne Video Song' }, w.t)).data.id;
  const no = await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ song_id: sg, version: 'Original' }] }, w.t);
  assert.equal(no.status, 400); assert.match(no.data.error || JSON.stringify(no.data), /kein Video/);
  const pid = (await w.call('/api/t/song/part/save', { song_id: sg, title: 'Chorus', notation: { sig: '4/4', bars: 1, tracks: { sn: [4] } } }, w.t)).data.id;
  assert.equal((await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ part_id: pid }] }, w.t)).data.ids.length, 1, 'Baustein ohne Video erlaubt');
  await vids(w, sg, ['Easy']);
  assert.equal((await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ song_id: sg, version: 'Original' }] }, w.t)).status, 400, 'Version ohne Video');
  assert.equal((await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ song_id: sg, version: 'Easy' }] }, w.t)).data.ids.length, 1);
  const fin = (await w.call('/api/t/lesson/finish', { student_id: w.b, date: '2026-11-25', new_assignments: [{ song_id: sg, version: 'Original' }, { free_text: 'Bleibt' }] }, w.t));
  assert.equal(fin.status, 200, 'Stunde speichert trotzdem'); assert.equal(fin.data.skipped.length, 1);
});

test('32tel: ein Schlag mit 8 Noten wird gespeichert, Plätze über 7 fallen weg', async () => {
  const w = await world();
  const nt = { v: 2, sig: '4/4', bars: 1, bpm: 70, tracks: { sn: [12, 13], hh: [0] }, tup: [{ g: 3, t: '32' }], tupn: { sn: ['3:0', '3:7', '3:8'] }, tstick: { '3:7': 'L', '3:8': 'R' } };
  const r = await w.call('/api/t/exercise/save', { title: '32tel Test', notation: nt }, w.t);
  const n = JSON.parse((await w.call('/api/t/exercises', {}, w.t)).data.exercises.find((x) => x.id === r.data.id).notation);
  assert.deepEqual(n.tup, [{ g: 3, t: '32' }]); assert.deepEqual(n.tupn, { sn: ['3:0', '3:7'] }); assert.deepEqual(n.tstick, { '3:7': 'L' });
  assert.deepEqual(n.tracks.sn, [], 'normale Noten im 32tel Schlag werden geleert');
});

test('Song zusammenführen: Hausaufgaben, Videos, Bausteine wandern, alter Song ausgeblendet, neuer Titel', async () => {
  const w = await world();
  const de = (await w.call('/api/t/song/create', { title: 'Ich laufe zum Vater' }, w.t)).data.id;
  const en = (await w.call('/api/t/song/create', { title: 'Run to the Father' }, w.t)).data.id;
  await vids(w, de, ['Original']);
  const pid = (await w.call('/api/t/song/part/save', { song_id: de, title: 'Chorus' }, w.t)).data.id;
  await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ song_id: de, version: 'Original' }] }, w.t);
  assert.equal((await w.call('/api/t/song/merge', { from_id: de, into_id: en, title: 'Run to the Father (Ich laufe zum Vater)' }, w.ta)).status, 403);
  assert.equal((await w.call('/api/t/song/merge', { from_id: de, into_id: en, title: 'Run to the Father (Ich laufe zum Vater)' }, w.t)).status, 200);
  const d = (await w.call('/api/song', { id: en }, w.t)).data;
  assert.equal(d.song.title, 'Run to the Father (Ich laufe zum Vater)'); assert.equal(d.links.length, 1); assert.ok(d.parts.some((p) => p.id === pid));
  assert.ok((await w.call('/api/home', {}, w.ta)).data.assignments.some((a) => a.song_id === en), 'Hausaufgabe hängt am englischen Song');
  const list = (await w.call('/api/songs', {}, w.t)).data.songs.map((x) => x.id);
  assert.ok(!list.includes(de) && list.includes(en));
});

test('Liedpfad: Songlevel und Schülerlevel setzen, nur Lehrer, unbekanntes Level abgelehnt', async () => {
  const w = await world();
  const sg = (await w.call('/api/t/song/create', { title: 'Level Song' }, w.t)).data.id;
  assert.equal((await w.call('/api/t/song/level', { song_id: sg, level: '2b' }, w.ta)).status, 403);
  assert.equal((await w.call('/api/t/song/level', { song_id: sg, level: '9' }, w.t)).status, 400);
  await w.call('/api/t/song/level', { items: [{ song_id: sg, level: '2B' }] }, w.t);
  assert.equal((await w.call('/api/songs', {}, w.t)).data.songs.find((x) => x.id === sg).level, '2b');
  await w.call('/api/t/student/level', { student_id: w.a, level: '5' }, w.t);
  assert.equal((await w.call('/api/t/student', { id: w.a }, w.t)).data.level_set.level, '5');
  await w.call('/api/t/student/level', { student_id: w.a, level: '' }, w.t);
  assert.equal((await w.call('/api/t/student', { id: w.a }, w.t)).data.level_set, null, 'zurück auf automatisch');
});

test('Einstufung: Level, Songs und Lücken werden gespeichert', async () => {
  const w = await world();
  await w.call('/api/t/course/import', { course: 'drums', replace: true, levels: [{ level: 1, name: 'Starter' }], lessons: [{ level: 1, num: 1, title: 'A' }, { level: 1, num: 2, title: 'B' }] }, w.t);
  const c = (await w.call('/api/course', { student_id: w.a }, w.t)).data;
  const sg = (await w.call('/api/t/song/create', { title: 'Einstufung Song' }, w.t)).data.id;
  assert.equal((await w.call('/api/t/student/assess', { student_id: w.a, level: '3' }, w.ta)).status, 403);
  assert.equal((await w.call('/api/t/student/assess', { student_id: w.a, level: 'x' }, w.t)).status, 400);
  await w.call('/api/t/student/assess', { student_id: w.a, level: '2b', songs: [{ song_id: sg, version: 'Easy' }], lessons_done: [c.lessons[0].id], lessons_gap: [c.lessons[1].id] }, w.t);
  const f = (await w.call('/api/t/student', { id: w.a }, w.t)).data;
  assert.equal(f.level_set.level, '2b'); assert.ok(f.assessed); assert.deepEqual(f.known_songs.map((k) => [k.song_id, k.version]), [[sg, 'Easy']]);
  const c2 = (await w.call('/api/course', { student_id: w.a }, w.t)).data;
  assert.equal(c2.progress[c.lessons[0].id].status, 'fertig'); assert.equal(c2.progress[c.lessons[1].id].status, 'offen');
  assert.equal((await w.call('/api/home', {}, w.ta)).data.level, '2b', 'Schüler sieht sein Level');
});

test('Abschlusslieder: Level erst mit Liedern geschafft, Weg gibt Lieder auf, Easy nur bis Level 3', async () => {
  const w = await world();
  await w.call('/api/t/course/import', { course: 'drums', replace: true, levels: [{ level: 1, name: 'Starter' }, { level: 2, name: 'Beat Builder' }, { level: 4, name: 'Fill Master' }],
    lessons: [{ level: 1, num: 1, title: 'Beat 1' }, { level: 2, num: 2, title: 'Beat 2' }, { level: 4, num: 3, title: 'Fills' }] }, w.t);
  const mk = async (title, easy) => { const id = (await w.call('/api/t/song/create', { title }, w.t)).data.id; await w.call('/api/t/song/links/add', { song_id: id, lines: 'Original | https://youtu.be/aaaaaaaaaaa' + (easy ? '\nEasy | https://youtu.be/bbbbbbbbbbb' : '') }, w.t); return id; };
  const yellow = await mk('Yellow AL', true), bj = await mk('Billie AL', false), fill = await mk('Fill Song AL', true);
  assert.equal((await w.call('/api/t/course/levelsongs', { course: 'drums', level: 1, song_ids: [yellow, bj] }, w.ta)).status, 403, 'nur Lehrer');
  await w.call('/api/t/course/levelsongs', { course: 'drums', level: 1, song_ids: [yellow, bj] }, w.t);
  await w.call('/api/t/course/levelsongs', { course: 'drums', level: 4, song_ids: [fill] }, w.t);
  let c = (await w.call('/api/course', { student_id: w.a, course: 'drums' }, w.t)).data;
  assert.deepEqual(c.levels[0].songs.map((x) => x.title), ['Yellow AL', 'Billie AL']);
  const l = (n) => c.lessons.find((x) => x.num === n).id;
  // Weg: Lektion 1 kommt, nach Geschafft kommen die Abschlusslieder statt Lektion 2
  await w.call('/api/t/course/path', { student_id: w.a, course: 'drums' }, w.t);
  await w.call('/api/t/course/assign', { student_id: w.a, lesson_id: l(1), status: 'fertig' }, w.t);
  c = (await w.call('/api/course', { student_id: w.a, course: 'drums' }, w.t)).data;
  assert.equal(c.level.level, 1, 'Level 1 noch nicht geschafft'); assert.equal(c.level.songs_total, 2); assert.equal(c.level.songs_done, 0);
  assert.ok(!c.progress[l(2)], 'Lektion 2 noch nicht aufgegeben');
  let asg = (await w.call('/api/t/student', { id: w.a }, w.t)).data.assignments.filter((a) => /AL/.test(a.free_text || ''));
  assert.deepEqual(asg.map((a) => a.free_text).sort(), ['Billie AL (Original)', 'Yellow AL (Easy)'], 'Easy, wenn es ein Easy Video gibt');
  assert.ok(c.levels[0].songs.every((x) => x.open));
  // Ein Lied geschafft: Level noch offen. Zweites geschafft: Level 2 beginnt mit Lektion 2.
  await w.call('/api/t/assignment/status', { id: asg.find((a) => /Yellow/.test(a.free_text)).id, status: 'erledigt' }, w.t);
  c = (await w.call('/api/course', { student_id: w.a, course: 'drums' }, w.t)).data;
  assert.equal(c.level.level, 1); assert.equal(c.level.songs_done, 1); assert.ok(!c.progress[l(2)]);
  await w.call('/api/t/assignment/status', { id: asg.find((a) => /Billie/.test(a.free_text)).id, status: 'erledigt' }, w.t);
  c = (await w.call('/api/course', { student_id: w.a, course: 'drums' }, w.t)).data;
  assert.equal(c.level.level, 2, 'Level 1 geschafft'); assert.equal(c.progress[l(2)].status, 'offen', 'Weg gibt Lektion 2 auf');
  // Level 4: Easy zählt nicht
  await w.call('/api/t/course/assign', { student_id: w.a, lesson_id: l(2), status: 'fertig' }, w.t);
  await w.call('/api/t/course/assign', { student_id: w.a, lesson_id: l(3), status: 'fertig' }, w.t);
  asg = (await w.call('/api/t/student', { id: w.a }, w.t)).data.assignments.filter((a) => /Fill Song AL/.test(a.free_text || ''));
  assert.deepEqual(asg.map((a) => a.free_text), ['Fill Song AL (Original)'], 'ab Level 4 Original');
  const easy = (await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ song_id: fill, version: 'Easy' }] }, w.t)).data.ids[0];
  await w.call('/api/t/assignment/status', { id: easy, status: 'erledigt' }, w.t);
  c = (await w.call('/api/course', { student_id: w.a, course: 'drums' }, w.t)).data;
  assert.equal(c.levels.find((x) => x.level === 4).songs[0].done, false, 'Easy zählt in Level 4 nicht');
  assert.equal(c.level.level, 4);
  await w.call('/api/t/assignment/status', { id: asg[0].id, status: 'erledigt' }, w.t);
  c = (await w.call('/api/course', { student_id: w.a, course: 'drums' }, w.t)).data;
  assert.equal(c.level.complete, true, 'alle Level geschafft');
  // Gerade so von Hand aufgeben
  assert.equal((await w.call('/api/t/course/levelsong/assign', { student_id: w.b, course: 'drums', level: 1, song_id: yellow }, w.t)).data.ids.length, 1);
});

test('Freigabe pro Song: Schüler bearbeitet und ergänzt Bausteine, löscht nichts, Oti setzt zurück', async () => {
  const w = await world();
  const sid = (await w.call('/api/t/song/create', { title: 'Freigabe Song' }, w.t)).data.id;
  const other = (await w.call('/api/t/song/create', { title: 'Anderer Song' }, w.t)).data.id;
  const nt = { sig: '4/4', bars: 1, tracks: { bd: [0, 8], sn: [4, 12] } };
  const nt2 = { sig: '4/4', bars: 1, tracks: { bd: [0], sn: [4] } };
  const pid = (await w.call('/api/t/song/part/save', { song_id: sid, title: 'Groove Vers', notes: 'locker', notation: nt }, w.t)).data.id;
  const opid = (await w.call('/api/t/song/part/save', { song_id: other, title: 'Fremd', notation: nt }, w.t)).data.id;
  // ohne Freigabe nichts
  assert.equal((await w.call('/api/song', { id: sid }, w.tb)).data.can_edit, false);
  assert.equal((await w.call('/api/my/song/part/update', { id: pid, title: 'X', notation: nt2 }, w.tb)).status, 403);
  assert.equal((await w.call('/api/my/song/part/save', { song_id: sid, title: 'X', notation: nt2 }, w.tb)).status, 403);
  // Nur Oti schaltet frei
  assert.equal((await w.call('/api/t/song/editor', { song_id: sid, student_id: w.b, on: true }, w.tb)).status, 403);
  await w.call('/api/t/song/editor', { song_id: sid, student_id: w.b, on: true }, w.t);
  const td = (await w.call('/api/song', { id: sid }, w.t)).data; assert.deepEqual(td.editors.map((e) => e.first_name), ['Ben']);
  assert.equal((await w.call('/api/song', { id: sid }, w.tb)).data.can_edit, true);
  assert.equal((await w.call('/api/song', { id: sid }, w.ta)).data.can_edit, false, 'Anna nicht');
  // Bearbeiten: Noten und Titel ändern, alter Stand im Verlauf
  assert.equal((await w.call('/api/my/song/part/update', { id: pid, title: 'Groove Vers neu', notes: 'mit Ghost Notes', notation: nt2 }, w.tb)).status, 200);
  let p = (await w.call('/api/song', { id: sid }, w.ta)).data.parts.find((x) => x.id === pid);
  assert.equal(p.title, 'Groove Vers neu'); assert.deepEqual(JSON.parse(p.notation).tracks.bd, [0]);
  // Noten leeren geht nicht (zählt als Löschen): ohne Noten bleibt der Beat
  await w.call('/api/my/song/part/update', { id: pid, title: 'Groove Vers neu', notation: null }, w.tb);
  p = (await w.call('/api/song', { id: sid }, w.t)).data.parts.find((x) => x.id === pid); assert.ok(p.notation, 'Noten bleiben');
  // Hinzufügen, auch in andere Songs nicht
  const nid = (await w.call('/api/my/song/part/save', { song_id: sid, title: 'Fill Chorus', notation: nt }, w.tb)).data.id; assert.ok(nid);
  assert.equal((await w.call('/api/my/song/part/save', { song_id: sid, title: 'Ohne Noten' }, w.tb)).status, 400);
  assert.equal((await w.call('/api/my/song/part/update', { id: opid, title: 'Hack', notation: nt2 }, w.tb)).status, 403, 'anderer Song');
  // Löschen, Reihenfolge, Lehrer Bearbeiten bleiben verboten
  assert.equal((await w.call('/api/t/song/part/delete', { id: pid }, w.tb)).status, 403);
  assert.equal((await w.call('/api/t/song/parts/reorder', { song_id: sid, ids: [nid, pid] }, w.tb)).status, 403);
  assert.equal((await w.call('/api/t/song/part/update', { id: pid, title: 'Y' }, w.tb)).status, 403);
  // Oti sieht es unter Neu
  const news = (await w.call('/api/t/news', {}, w.t)).data.news.find((g) => g.student_id === w.b);
  assert.ok(news.items.some((i) => i.kind === 'part_edit' && i.song === 'Freigabe Song'));
  assert.ok(news.items.some((i) => i.kind === 'part_add' && i.text === 'Fill Chorus'));
  // Verlauf und Zurücksetzen
  const hist = (await w.call('/api/t/song/part/history', { id: pid }, w.t)).data.history;
  assert.equal(hist.length, 2); assert.equal(hist[1].title, 'Groove Vers'); assert.equal(hist[1].first_name, 'Ben');
  assert.equal((await w.call('/api/t/song/part/history', { id: pid }, w.tb)).status, 403);
  await w.call('/api/t/song/part/restore', { id: hist[1].id }, w.t);
  p = (await w.call('/api/song', { id: sid }, w.t)).data.parts.find((x) => x.id === pid);
  assert.equal(p.title, 'Groove Vers'); assert.equal(p.notes, 'locker'); assert.deepEqual(JSON.parse(p.notation).tracks.bd, [0, 8]);
  // Entziehen
  await w.call('/api/t/song/editor', { song_id: sid, student_id: w.b, on: false }, w.t);
  assert.equal((await w.call('/api/my/song/part/update', { id: pid, title: 'Z', notation: nt2 }, w.tb)).status, 403);
  // Löschkonzept: Freigabe weg, Verlauf ohne Namen
  await w.call('/api/t/song/editor', { song_id: sid, student_id: w.b, on: true }, w.t);
  await w.call('/api/t/student/delete', { id: w.b }, w.t);
  assert.equal((await w.env.DB.prepare('SELECT COUNT(*) AS n FROM song_editors').first()).n, 0);
  assert.equal((await w.env.DB.prepare('SELECT COUNT(*) AS n FROM song_part_history WHERE student_id IS NOT NULL').first()).n, 0);
});

test('Einmalige Freigabe Effi für Antiteza, entzogen bleibt entzogen', async () => {
  const w = setup();
  const t = (await w.call('/api/login', { code: 'lehrer2345xy' })).data.token;
  const e = (await w.call('/api/t/student/save', { first_name: 'Effi', birth_year: 2012, weekday: 2, lesson_time: '15:00' }, t)).data.id;
  const sid = (await w.call('/api/t/song/create', { title: 'Antiteza' }, t)).data.id;
  const { ensureSchema } = await import('../src/index.js');
  const reseed = async () => { const { SONG_SCHEMA } = await import('../src/songs.js'); const q = SONG_SCHEMA.replace(/--[^\n]*/g, '').split(';').map((x) => x.trim()).filter((x) => /seed_effi_antiteza/.test(x)); for (const x of q) await w.env.DB.prepare(x).run(); };
  assert.ok(ensureSchema);
  await reseed();
  let d = (await w.call('/api/song', { id: sid }, t)).data; assert.deepEqual(d.editors.map((x) => x.id), [e]);
  await w.call('/api/t/song/editor', { song_id: sid, student_id: e, on: false }, t);
  await reseed();
  d = (await w.call('/api/song', { id: sid }, t)).data; assert.equal(d.editors.length, 0, 'bleibt entzogen');
});

test('Schlagzeug und Gitarre: Hausaufgaben pro Instrument getrennt, Oti ordnet um, Kurs nach Modus', async () => {
  const { call, t, a, ta, tb } = await world();
  await call('/api/t/student/save', { id: a, first_name: 'Anna', birth_year: 2013, weekday: 3, lesson_time: '16:00', instrument: 'Schlagzeug und Gitarre' }, t);
  const g = (await call('/api/t/exercise/save', { title: 'Am Riff', category: 'Gitarre', source_type: 'noten', notation: JSON.stringify({ kind: 'guitar', chords: [] }) }, t)).data.id;
  // Stunde im Gitarrenmodus: freie Aufgabe wird Gitarre; Gitarrenübung ohne Modus wird erkannt
  const n1 = await call('/api/t/assignments/new', { student_id: a, mode: 'guitar', items: [{ free_text: 'Akkordwechsel G C D' }] }, t);
  assert.equal(n1.data.ids.length, 1);
  await call('/api/t/assignments/new', { student_id: a, items: [{ exercise_id: g }] }, t);
  await call('/api/t/lesson/finish', { student_id: a, date: '2026-12-07', mode: 'drums', new_assignments: [{ free_text: 'Rudiments Seite 4' }] }, t);
  // Ohne Modus: alles wie bisher, aber als zwei Instrumente markiert
  const all = (await call('/api/home', {}, ta)).data;
  assert.equal(all.student.dual, true);
  const titles = (d) => d.assignments.filter((x) => x.status === 'offen').map((x) => x.title || x.free_text).sort();
  assert.ok(titles(all).includes('Akkordwechsel G C D') && titles(all).includes('Rudiments Seite 4'));
  const gu = (await call('/api/home', { mode: 'guitar' }, ta)).data;
  assert.equal(gu.student.instrument, 'Gitarre'); assert.equal(gu.student.instrument_real, 'Schlagzeug und Gitarre');
  assert.deepEqual(titles(gu), ['Akkordwechsel G C D', 'Am Riff']);
  const dr = (await call('/api/home', { mode: 'drums' }, ta)).data;
  assert.equal(dr.student.instrument, 'Schlagzeug');
  assert.ok(!titles(dr).includes('Am Riff') && !titles(dr).includes('Akkordwechsel G C D') && titles(dr).includes('Rudiments Seite 4'));
  // Oti stellt eine Hausaufgabe um
  const id = dr.assignments.find((x) => x.free_text === 'Rudiments Seite 4').id;
  assert.equal((await call('/api/t/assignment/instr', { id, instrument: 'guitar' }, ta)).status, 403);
  assert.equal((await call('/api/t/assignment/instr', { id, instrument: 'guitar' }, t)).data.ok, true);
  assert.ok(titles((await call('/api/home', { mode: 'guitar' }, ta)).data).includes('Rudiments Seite 4'));
  // Lehrerakte und Vorschau gleich gefiltert
  const fileG = (await call('/api/t/student', { id: a, mode: 'guitar' }, t)).data;
  assert.equal(fileG.student.instrument, 'Gitarre'); assert.ok(fileG.assignments.every((x) => x.instr === 'guitar'));
  const pv = (await call('/api/t/preview', { id: a, mode: 'drums' }, t)).data;
  assert.ok(pv.assignments.every((x) => x.instr === 'drums'));
  // Kurs ohne Angabe folgt dem Modus
  assert.equal((await call('/api/course', { mode: 'guitar' }, ta)).data.course, 'guitar');
  assert.equal((await call('/api/course', { mode: 'drums' }, ta)).data.course, 'drums');
  // Schüler mit nur einem Instrument: Modus wird ignoriert
  const b = (await call('/api/home', { mode: 'guitar' }, tb)).data;
  assert.equal(b.student.dual, undefined); assert.equal(b.student.instrument, 'Schlagzeug');
});

test('ph-v158: gelöschte Hausaufgabe und kaputte Zeitangaben werden trotzdem gespeichert', async () => {
  const w = await world();
  const ha = (await w.call('/api/home', {}, w.ta)).data.assignments[0];
  const hb = (await w.call('/api/home', {}, w.tb)).data.assignments[0];
  const base = { started_at: '2026-12-20T15:00:00Z', ended_at: '2026-12-20T15:10:00Z', local_date: '2026-12-20', seconds: 600 };
  let r = await w.call('/api/session/add', { ...base, client_id: 'g1', assignment_id: 'gibt-es-nicht-mehr', note: 'lief gut' }, w.ta);
  assert.equal(r.status, 200, 'gelöschte Aufgabe: trotzdem gespeichert');
  r = await w.call('/api/session/add', { client_id: 'g2', seconds: 300, local_date: 'NaN-NaN-NaN', started_at: 'Invalid Date' }, w.ta);
  assert.equal(r.status, 200, 'kaputte Zeitangaben: gerettet');
  assert.equal((await w.call('/api/session/add', { ...base, client_id: 'g3', assignment_id: hb.id }, w.ta)).status, 403, 'fremde Aufgabe bleibt verboten');
  const ss = (await w.call('/api/home', {}, w.ta)).data.sessions;
  const g1 = ss.find((x) => x.seconds === 600);
  assert.ok(g1 && g1.assignment_id === null && /Aufgabe inzwischen gelöscht · lief gut/.test(g1.note), 'Notiz für Oti');
  const g2 = ss.find((x) => x.seconds === 300);
  assert.ok(g2 && /^\d{4}-\d{2}-\d{2}$/.test(g2.local_date), 'Datum aus der Zeit abgeleitet');
  assert.ok(ha);
});

test('Testzugang: nur Songs mit Bausteinen und aufgegebene Songs, andere Schüler sehen alles', async () => {
  const w = await world();
  const mk = async (title) => (await w.call('/api/t/song/create', { title }, w.t)).data.id;
  const mit = await mk('Mit Baustein'), ohne = await mk('Ohne Baustein'), auf = await mk('Aufgegeben');
  await w.call('/api/t/song/part/save', { song_id: mit, title: 'Groove' }, w.t);
  for (const id of [ohne, auf]) await w.call('/api/t/song/links/add', { song_id: id, lines: 'Original | https://youtu.be/abcdefghijk' }, w.t);
  await w.call('/api/t/assignments/new', { student_id: w.a, items: [{ song_id: auf, version: 'Original' }] }, w.t);
  const ids = async (tok) => (await w.call('/api/songs', {}, tok)).data.songs.map((x) => x.id);
  assert.ok((await ids(w.ta)).includes(ohne));
  assert.equal((await w.call('/api/t/student/trial', { id: w.a, on: true }, w.ta)).status, 403);
  assert.equal((await w.call('/api/t/student/trial', { id: w.a, on: true }, w.t)).status, 200);
  const a = await ids(w.ta); assert.ok(a.includes(mit) && a.includes(auf) && !a.includes(ohne));
  assert.equal((await w.call('/api/song', { id: ohne }, w.ta)).status, 404);
  assert.equal((await w.call('/api/song', { id: mit }, w.ta)).status, 200);
  assert.ok((await ids(w.t)).includes(ohne));
  assert.ok((await ids(w.tb)).includes(ohne));
  assert.equal((await w.call('/api/t/student', { id: w.a }, w.t)).data.trial, true);
  assert.ok((await w.call('/api/t/preview', { id: w.a }, w.t)).data.trial_songs.includes(mit));
  await w.call('/api/t/student/trial', { id: w.a, on: false }, w.t);
  assert.ok((await ids(w.ta)).includes(ohne));
});

test('Testzugang: Elternteil stimmt im Schülerlink zu, normale Schüler unter 16 weiter nicht', async () => {
  const w = await world();
  const me = async () => (await w.call('/api/home', {}, w.ta)).data;
  const version = (await me()).consentVersion;
  assert.equal((await me()).parent_consent, false);
  assert.equal((await w.call('/api/consent', { version, parent: true }, w.ta)).status, 403, 'ohne Testzugang nur über Elternlink');
  await w.call('/api/t/student/trial', { id: w.a, on: true }, w.t);
  assert.equal((await me()).parent_consent, true);
  assert.equal((await w.call('/api/consent', { version }, w.ta)).status, 403, 'nur mit Bestätigung als Elternteil');
  assert.equal((await w.call('/api/consent', { version, parent: true }, w.ta)).status, 200);
  const d = await me(); assert.equal(d.parent_consent, false); assert.ok(d.consent);
  assert.match((await w.call('/api/t/student', { id: w.a }, w.t)).data.consents[0].version_text, /Elternteil im Testzugang/);
});

// ---------- Fehlerprüfung v164 ----------
const NOTEN = { bars: 1, sig: '4/4', tracks: { hh: [0, 4, 8, 12], sn: [4, 12], bd: [0, 8] } };

test('Löschen eines Schülers lässt in keiner Tabelle Daten zurück (gilt auch für künftige Tabellen)', async () => {
  const w = await world(); const db = w.env.DB.raw;
  const all = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all();
  const aid = db.prepare('SELECT id FROM assignments WHERE student_id = ?').get(w.a).id;
  db.exec('PRAGMA foreign_keys = OFF');
  // Jede Tabelle mit student_id oder assignment_id bekommt mindestens eine Zeile dieses Schülers
  const want = []; let nr = 0;
  for (const t of all) for (const [col, val] of [['student_id', w.a], ['assignment_id', aid]]) {
    const cs = cols(t); if (!cs.some((c) => c.name === col)) continue;
    want.push([t, col, val]);
    if (db.prepare(`SELECT 1 FROM ${t} WHERE ${col} = ?`).get(val)) continue;
    const use = cs.filter((c) => c.name === col || c.pk || (c.notnull && c.dflt_value === null));
    db.prepare(`INSERT INTO ${t} (${use.map((c) => c.name).join(', ')}) VALUES (${use.map(() => '?').join(', ')})`)
      .run(...use.map((c) => (c.name === col ? val : c.name === 'student_mission_id' ? db.prepare('SELECT id FROM student_missions WHERE student_id = ?').get(w.a).id : c.name === 'student_id' ? w.a : /INT/i.test(c.type) ? 900 + ++nr : 'x-' + ++nr)));
  }
  assert.ok(want.length > 20);
  const song = (await w.call('/api/t/song/create', { title: 'Freigabe Song' }, w.t)).data.id;
  assert.equal((await w.call('/api/t/song/editor', { song_id: song, student_id: w.a, on: true }, w.t)).status, 200);
  assert.equal((await w.call('/api/t/student/delete', { id: w.a }, w.t)).status, 200);
  const left = want.filter(([t, col, val]) => db.prepare(`SELECT 1 FROM ${t} WHERE ${col} = ?`).get(val)).map(([t, col]) => t + '.' + col);
  assert.deepEqual(left, []);
  // Auch der Name darf nirgends stehen bleiben, etwa im Protokoll
  const names = all.filter((t) => JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all()).includes('Anna'));
  assert.deepEqual(names, []);
});

test('Hausaufgabe löschen entfernt auch die Baustein Verknüpfung', async () => {
  const w = await world(); const db = w.env.DB.raw;
  const sid = (await w.call('/api/t/song/create', { title: 'Testsong' }, w.t)).data.id;
  const pid = (await w.call('/api/t/song/part/save', { song_id: sid, title: 'Chorus', notation: NOTEN }, w.t)).data.id;
  const aid = (await w.call('/api/t/assignment/add', { student_id: w.a, part_id: pid }, w.t)).data.id;
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM assignment_parts').get().n, 1);
  assert.equal((await w.call('/api/t/assignment/delete', { id: aid }, w.t)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM assignment_parts').get().n, 0);
});

test('Doppelte Hausaufgabe wird auch mit großem Umlaut erkannt', async () => {
  const w = await world();
  assert.equal((await w.call('/api/t/assignment/add', { student_id: w.a, free_text: 'Übung Ärmel ÖFFNEN' }, w.t)).status, 200);
  assert.equal((await w.call('/api/t/assignment/add', { student_id: w.a, free_text: 'Übung Ärmel ÖFFNEN' }, w.t)).status, 409);
});

test('Bearbeitet Oti einen Schüler Beat, meldet Neu keine Änderung durch den Schüler', async () => {
  const w = await world(); const db = w.env.DB.raw;
  const r = await w.call('/api/my/beat/save', { title: 'Mein Beat', notation: NOTEN }, w.tb);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  db.prepare("UPDATE student_beats SET created_at = '2026-12-20T10:00:00.000Z', updated_at = '2026-12-20T10:00:00.000Z'").run();
  const id = db.prepare('SELECT id FROM student_beats').get().id;
  assert.equal((await w.call('/api/t/student/beat/update', { id, title: 'Mein Beat', notation: NOTEN }, w.t)).status, 200);
  const b = db.prepare('SELECT created_at, updated_at FROM student_beats').get();
  assert.equal(b.updated_at, b.created_at);
});

test('Level entfernen verschiebt die Abschlusslieder mit', async () => {
  const w = await world(); const db = w.env.DB.raw;
  const A = (await w.call('/api/t/song/create', { title: 'Lied A' }, w.t)).data.id, B = (await w.call('/api/t/song/create', { title: 'Lied B' }, w.t)).data.id;
  db.exec("DELETE FROM course_lessons WHERE course = 'funk'; DELETE FROM course_level_songs");
  for (const [level, song_ids] of [[1, [A]], [2, [B]], [3, [A, B]], [4, [A]]]) assert.equal((await w.call('/api/t/course/levelsongs', { course: 'funk', level, song_ids }, w.t)).status, 200);
  assert.equal((await w.call('/api/t/course/level/remove', { course: 'funk', level: 2 }, w.t)).status, 200);
  const rows = db.prepare("SELECT level, song_id FROM course_level_songs WHERE course = 'funk' ORDER BY level, sort").all().map((r) => r.level + (r.song_id === A ? 'A' : 'B'));
  assert.deepEqual(rows, ['1A', '2A', '2B', '3A']);
});

test('Songs zusammenführen nimmt Level und "kann der Schüler" mit', async () => {
  const w = await world(); const db = w.env.DB.raw;
  const f = (await w.call('/api/t/song/create', { title: 'Way Maker' }, w.t)).data.id, i = (await w.call('/api/t/song/create', { title: 'Wegbereiter' }, w.t)).data.id;
  await w.call('/api/t/song/level', { song_id: f, level: '4' }, w.t);
  db.prepare('INSERT INTO student_known_songs (student_id, song_id, version, at) VALUES (?, ?, ?, ?)').run(w.a, f, 'Easy', 'x');
  assert.equal((await w.call('/api/t/song/merge', { from_id: f, into_id: i }, w.t)).status, 200);
  assert.equal((db.prepare('SELECT level FROM song_level WHERE song_id = ?').get(i) || {}).level, '4');
  assert.deepEqual(db.prepare('SELECT song_id, version FROM student_known_songs WHERE student_id = ?').all(w.a).map((r) => ({ ...r })), [{ song_id: i, version: 'Easy' }]);
});

test('Zweite Stunde am selben Tag schneidet keine Notizen ab', async () => {
  const w = await world();
  const lang = (z) => Array.from({ length: 40 }, (_, k) => `${z} Zeile ${k} ` + 'x'.repeat(55)).join('\n').slice(0, 2900);
  const eins = lang('Eins'), zwei = lang('Zwei') + '\nLETZTE ZEILE';
  for (const n of [eins, zwei]) assert.equal((await w.call('/api/t/lesson/finish', { student_id: w.a, date: '2026-12-01', notes_teacher: n, notes_shared: n }, w.t)).status, 200);
  const l = w.env.DB.raw.prepare("SELECT notes_teacher, notes_shared FROM lessons WHERE student_id = ? AND date = '2026-12-01'").all(w.a);
  assert.equal(l.length, 1);
  assert.match(l[0].notes_teacher, /LETZTE ZEILE$/); assert.match(l[0].notes_shared, /LETZTE ZEILE$/);
});

test('Heute Übersicht rechnet nach Mitternacht mit dem Berliner Tag', async (tc) => {
  const w = await world();
  tc.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-10T23:30:00Z') }); // 00:30 Uhr am 11.12. in Berlin
  const t = (await w.call('/api/login', { code: 'LEHRER2345XY' })).data.token;
  assert.equal((await w.call('/api/session/add', { client_id: 'nacht-1', started_at: '2026-12-10T23:10:00Z', ended_at: '2026-12-10T23:20:00Z', local_date: '2026-12-11', seconds: 600 }, w.tb)).status, 200);
  const st = (await w.call('/api/home', {}, t)).data.students.find((x) => x.id === w.b);
  assert.equal(st.week[6], 10, JSON.stringify(st.week));
});

test('Link zu einer Hausaufgabe hinzufügen behält ihre Noten und Hinweise', async () => {
  const w = await world();
  const ex = (await w.call('/api/t/exercise/save', { title: 'Groove mit Noten', category: 'Grooves', source_type: 'noten', notes: 'Hi Hat leise', target_bpm: 90, notation: NOTEN }, w.t)).data.id;
  const aid = (await w.call('/api/t/assignments/new', { student_id: w.b, items: [{ exercise_id: ex }] }, w.t)).data.ids[0];
  const get = async () => (await w.call('/api/home', {}, w.tb)).data.assignments.find((x) => x.id === aid);
  const vorher = await get(); assert.ok(vorher.notation);
  assert.equal((await w.call('/api/t/assignment/link', { id: aid, url: 'https://www.youtube.com/watch?v=abc' }, w.t)).status, 200);
  const nachher = await get();
  assert.match(nachher.url, /youtube/); assert.equal(nachher.notation, vorher.notation); assert.equal(nachher.exercise_notes, vorher.exercise_notes);
});

// ---------- Reste früher gelöschter Schüler (25.12.2026) ----------
test('Reste gelöschter Schüler: zählen ändert nichts, entfernen nur mit Bestätigung, lebende Schüler bleiben unberührt', async () => {
  const { LEFTOVER_RULES } = await import('../src/leftovers.js');
  const w = await world(); const db = w.env.DB.raw;
  const all = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all();
  const dump = () => Object.fromEntries(all.map((t) => [t, db.prepare(`SELECT * FROM ${t}`).all().map((r) => JSON.stringify(r)).sort()]));
  // Jede Tabelle mit Schülerbezug hat eine Regel, auch künftige
  const ruled = new Set(LEFTOVER_RULES.map((r) => r[1]));
  for (const t of all) if (cols(t).some((c) => ['student_id', 'assignment_id', 'student_mission_id', 'access_id', 'beat_id'].includes(c.name))) assert.ok(ruled.has(t), 'Regel fehlt: ' + t);
  assert.deepEqual((await w.call('/api/t/leftovers', {}, w.t)).data, { total: 0, parts: {} }, 'lebende Schüler zählen nie als Rest');
  const before = dump();
  // Alter Löschweg: Schüler weg, Zeilen und Namen bleiben
  db.exec('PRAGMA foreign_keys = OFF');
  let nr = 0;
  for (const t of all) { const cs = cols(t); if (!cs.some((c) => c.name === 'student_id')) continue;
    const use = cs.filter((c) => c.name === 'student_id' || c.pk || (c.notnull && c.dflt_value === null));
    db.prepare(`INSERT INTO ${t} (${use.map((c) => c.name).join(', ')}) VALUES (${use.map(() => '?').join(', ')})`).run(...use.map((c) => (c.name === 'student_id' ? 'weg' : /INT/i.test(c.type) ? 900 + ++nr : 'alt-' + ++nr))); }
  const lost = db.prepare("SELECT id FROM assignments WHERE student_id = 'weg'").get().id;
  db.prepare('INSERT INTO assignment_parts (assignment_id, part_id) VALUES (?, ?)').run(lost, 'p');
  const log = db.prepare('INSERT INTO log (at, by_role, action, entity, entity_id, summary) VALUES (?, ?, ?, ?, ?, ?)');
  log.run('2026-01-01', 'teacher', 'lesson', 'lessons', 'fort', 'Stunde mit Zacharias'); log.run('2026-01-01', 'teacher', 'grant', 'song_editors', 'x', 'Zacharias darf Song'); log.run('2026-01-01', 'teacher', 'delete', 'students', 'weg', 'gelöscht');
  const dirty = dump();
  const c = (await w.call('/api/t/leftovers', {}, w.t)).data;
  assert.ok(c.total > 25); assert.equal(c.parts.student_level, 1); assert.equal(c.parts['log: lessons'], 1); assert.equal(c.parts['log: song_editors'], 1); assert.ok(!JSON.stringify(c).includes('Zacharias'));
  assert.equal((await w.call('/api/t/leftovers/clean', {}, w.t)).status, 409); assert.equal((await w.call('/api/t/leftovers/clean', { confirm: true, total: c.total + 1 }, w.t)).status, 409);
  assert.equal((await w.call('/api/t/leftovers', {}, w.ta)).status, 403); assert.equal((await w.call('/api/t/leftovers/clean', { confirm: true, total: c.total }, w.ta)).status, 403);
  assert.deepEqual(dump(), dirty, 'bis hier nichts verändert');
  const r = await w.call('/api/t/leftovers/clean', { confirm: true, total: c.total }, w.t);
  assert.equal(r.status, 200); assert.deepEqual(r.data.left, { total: 0, parts: {} });
  const after = dump();
  assert.ok(!JSON.stringify(after).includes('Zacharias'));
  for (const t of all) if (!['log', 'song_part_history', 'devices'].includes(t)) assert.deepEqual(after[t], before[t], t);
  for (const row of before.log) assert.ok(after.log.includes(row), 'Protokoll lebender Schüler bleibt');
  for (const row of before.devices) assert.ok(after.devices.includes(row), 'Anmeldungen von Oti und lebenden Schülern bleiben');
  assert.equal((await w.call('/api/home', {}, w.t)).status, 200); assert.equal((await w.call('/api/home', {}, w.ta)).status, 200);
});

test('Tonleiter Generator: in keiner Tonleiter, Lage und Tonart kommt derselbe Ton doppelt vor', async () => {
  const vm = await import('node:vm');
  const src = (await import('node:fs')).readFileSync(new URL('../../public/guitar.js', import.meta.url), 'utf8');
  const ctx = { window: {}, document: { addEventListener() {} }, navigator: {}, console, setTimeout, clearTimeout };
  vm.runInNewContext(src, ctx);
  const G = ctx.window.Guitar, doppelt = [];
  for (let type = 0; type < G.SCALES.length; type++) for (let root = 0; root < 12; root++) {
    const key = G.SCALES[type].k || G.SCALES[type][0] || type;
    if (key === 'chrom') continue; // Fingerübung 1 2 3 4: gleiche Töne auf zwei Saiten gehören dazu
    for (let pos = 1; pos <= G.scalePositions({ type: key, root }); pos++) {
      const m = G.scalePattern({ type: key, root, pos }).map((x) => x.m);
      assert.ok(m.length > 9, `${key} liefert Töne`);
      if (new Set(m).size !== m.length) doppelt.push(`${key} ${root} Lage ${pos}`);
    }
  }
  assert.deepEqual(doppelt, []);
  const a = G.scalePattern({ type: 'blues', root: 9, pos: 1 }).map((x) => x.s + ':' + x.f).join(' ');
  assert.equal(a, '0:5 0:8 1:5 1:6 1:7 2:5 2:7 3:5 3:7 3:8 4:5 4:8 5:5 5:8');
});
