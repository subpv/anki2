import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import zlib from 'node:zlib';
import AdmZip from 'adm-zip';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import { client, startServer, type Server } from './helpers.ts';

let srv: Server;
let api: ReturnType<typeof client>;
before(async () => { srv = await startServer(18081, { AUTH_DEV_BYPASS: '1' }); api = client(srv.url); });
after(() => srv.stop());

let courseId: number;

test('courses and all note types create the right cards', async () => {
  courseId = (await api('/api/courses', { body: { name: 'Ele2', newPerDay: 3 } })).data.id;
  const notes = [
    { type: 'basic', data: { front: 'Ohm', back: '$U = RI$', reverse: true } },
    { type: 'cloze', data: { text: '{{c1::KCL}} and {{c2::KVL}}' } },
    { type: 'numeric', data: { question: 'I?', value: 2.553, unit: 'mA', tolerance: 2 } },
    { type: 'param', data: { question: '{{a}}+1', vars: [{ name: 'a', min: 1, max: 5, step: 1 }], formula: 'a+1', unit: '', tolerance: 1 } },
    { type: 'formula', data: { name: 'Ohm', latex: 'U=RI', symbols: [{ sym: 'U', meaning: 'voltage', unit: 'V' }], rearrangements: [{ id: 'a', solveFor: 'I', latex: 'I=U/R' }] } },
    { type: 'code', data: { prompt: 'p', language: 'c', code: 'int x;' } },
    { type: 'derivation', data: { title: 't', steps: ['a', 'b'] } },
    { type: 'occlusion', data: { image: '/media/x.png', rects: [{ id: 'r1', x: 0, y: 0, w: 0.1, h: 0.1, label: 'L' }] } },
  ];
  for (const n of notes) assert.equal((await api('/api/notes', { body: { courseId, ...n } })).status, 200, n.type);
  const [course] = (await api('/api/courses')).data;
  assert.equal(course.counts.total, 2 + 2 + 1 + 1 + 3 + 1 + 1 + 1);
  assert.equal(course.counts.new, 3, 'new cards are capped by the daily limit');
});

test('rejects invalid notes', async () => {
  assert.equal((await api('/api/notes', { body: { courseId, type: 'cloze', data: { text: 'no cloze' } } })).status, 400);
  assert.equal((await api('/api/notes', { body: { courseId: 9999, type: 'basic', data: { front: 'a', back: 'b' } } })).status, 400);
  assert.equal((await api('/api/notes', { body: { courseId, type: 'basic', data: { front: 'a', back: 'b' }, sourceUrl: 'javascript:alert(1)' } })).status, 400);
});

test('editing a note keeps surviving cards and their schedule', async () => {
  const list = (await api(`/api/notes?course=${courseId}&type=cloze`)).data;
  const note = list[0];
  const first = (await api(`/api/review/next?course=${courseId}`)).data.next;
  await api(`/api/notes/${note.id}`, { method: 'PUT', body: { courseId, type: 'cloze', data: { text: '{{c1::KCL}} only {{c3::new}}' } } });
  const after = (await api(`/api/notes/${note.id}`)).data;
  assert.equal(after.cardCount, 2);
  assert.ok(first);
});

test('review flow: learning steps, daily new limit, undo', async () => {
  const seen = new Set<number>();
  let r = (await api(`/api/review/next?course=${courseId}`)).data;
  assert.equal(r.counts.new, 3);
  assert.match(r.next.intervals[1], /m$/);
  assert.match(r.next.intervals[4], /d$/);
  const firstId = r.next.card.id;

  // Easy graduates immediately; three new cards are allowed today.
  for (let i = 0; i < 3; i++) {
    assert.equal(r.next.card.state, 0);
    seen.add(r.next.card.id);
    await api('/api/review/answer', { body: { cardId: r.next.card.id, rating: 4 } });
    r = (await api(`/api/review/next?course=${courseId}`)).data;
  }
  assert.equal(seen.size, 3);
  assert.equal(r.next, null, 'limit reached, nothing else today');
  assert.equal(r.counts.new, 0);

  // Undo puts the last card back as new and frees a slot.
  const undone = (await api('/api/review/undo', { method: 'POST' })).data.card;
  assert.equal(undone.card.state, 0);
  r = (await api(`/api/review/next?course=${courseId}`)).data;
  assert.equal(r.counts.new, 1);
  assert.equal(r.next.card.id, undone.card.id);

  // Again keeps it in learning and it comes straight back (learn-ahead).
  await api('/api/review/answer', { body: { cardId: r.next.card.id, rating: 1 } });
  r = (await api(`/api/review/next?course=${courseId}`)).data;
  assert.equal(r.next.card.state, 1);
  assert.equal(r.counts.learning, 1);
  assert.notEqual(firstId, undefined);
});

test('exam date caps intervals', async () => {
  const exam = new Date(Date.now() + 5 * 86_400_000);
  const examDate = `${exam.getFullYear()}-${String(exam.getMonth() + 1).padStart(2, '0')}-${String(exam.getDate()).padStart(2, '0')}`;
  const id = (await api('/api/courses', { body: { name: 'Fluids', examDate, newPerDay: 50 } })).data.id;
  await api('/api/notes', { body: { courseId: id, type: 'basic', data: { front: 'a', back: 'b' } } });
  const r = (await api(`/api/review/next?course=${id}`)).data;
  await api('/api/review/answer', { body: { cardId: r.next.card.id, rating: 4 } });
  const note = (await api(`/api/notes?course=${id}`)).data[0];
  assert.ok(note.nextDue < new Date(`${examDate}T00:00:00`).getTime(), 'due before the exam');
});

test('suspend, search, stats, settings, cram', async () => {
  const hit = (await api('/api/notes?q=int%20x')).data;
  assert.equal(hit.length, 1);
  await api(`/api/notes/${hit[0].id}/suspend`, { body: { suspended: true } });
  assert.equal((await api(`/api/notes/${hit[0].id}`)).data.suspended, true);

  const stats = (await api('/api/stats')).data;
  assert.equal(stats.states.suspended, 1);
  assert.equal(stats.reviews.length, 30);
  assert.ok(stats.today >= 3);
  assert.equal(stats.streak, 1);

  assert.equal((await api('/api/settings', { method: 'PUT', body: { retention: 0.5, maxInterval: 100, learningSteps: '1m', relearningSteps: '10m' } })).status, 400);
  assert.equal((await api('/api/settings', { method: 'PUT', body: { retention: 0.85, maxInterval: 100, learningSteps: '1m 10m', relearningSteps: '10m' } })).status, 200);
  assert.equal((await api('/api/settings')).data.settings.retention, 0.85);

  const cram = (await api(`/api/courses/${courseId}/cram`)).data;
  assert.equal(cram.length, 11, 'all cards except the suspended one');
});

function makeApkg(modern: boolean): Buffer {
  const tmp = path.join(os.tmpdir(), `col-${Date.now()}-${modern}.db`);
  const col = new Database(tmp);
  col.exec('CREATE TABLE notes (id integer primary key, flds text, tags text)');
  const ins = col.prepare('INSERT INTO notes (flds, tags) VALUES (?, ?)');
  ins.run('What is \\(\\tau\\)?\x1f<img src="rc.png"> \\[\\tau = RC\\]', ' circuits ');
  ins.run('{{c1::Laplace}} transform\x1fextra', '');
  ins.run('\x1f', '');
  col.close();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const zip = new AdmZip();
  const db = fs.readFileSync(tmp);
  fs.rmSync(tmp);
  if (modern) {
    const name = Buffer.from('rc.png');
    const entry = Buffer.concat([Buffer.from([0x0a, name.length]), name, Buffer.from([0x10, png.length])]);
    zip.addFile('collection.anki21b', zlib.zstdCompressSync(db));
    zip.addFile('media', zlib.zstdCompressSync(Buffer.concat([Buffer.from([0x0a, entry.length]), entry])));
    zip.addFile('0', zlib.zstdCompressSync(png));
  } else {
    zip.addFile('collection.anki2', db);
    zip.addFile('media', Buffer.from(JSON.stringify({ 0: 'rc.png' })));
    zip.addFile('0', png);
  }
  return zip.toBuffer();
}

for (const modern of [false, true]) {
  test(`imports an Anki package (${modern ? 'zstd format' : 'legacy format'})`, async () => {
    const id = (await api('/api/courses', { body: { name: `Import ${modern}` } })).data.id;
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(makeApkg(modern))]), 'deck.apkg');
    const r = await api(`/api/import/apkg?course=${id}`, { form });
    assert.deepEqual(r.data, { notes: 2, cards: 2, media: 1, skipped: 1 });
    const notes = (await api(`/api/notes?course=${id}`)).data;
    const basic = notes.find((n: any) => n.type === 'basic');
    assert.equal(basic.data.front, 'What is $\\tau$?');
    assert.match(basic.data.back, /<img src="\/media\/[0-9a-f]+\.png">/);
    assert.match(basic.data.back, /\$\$\\tau = RC\$\$/);
    assert.equal(basic.tags, 'circuits');
    const img = await fetch(srv.url + basic.data.back.match(/\/media\/[^"]+/)[0]);
    assert.equal(img.status, 200);
    assert.equal(notes.find((n: any) => n.type === 'cloze').data.text, '{{c1::Laplace}} transform');
  });
}

test('image upload accepts images only', async () => {
  const bad = new FormData();
  bad.append('file', new Blob(['<svg onload="alert(1)"/>'], { type: 'image/svg+xml' }), 'x.svg');
  assert.equal((await api('/api/media', { form: bad })).status, 400);
});

test('due reviews are interleaved by card type', async () => {
  const id = (await api('/api/courses', { body: { name: 'Mix', newPerDay: 0 } })).data.id;
  for (let i = 0; i < 10; i++) {
    await api('/api/notes', { body: { courseId: id, type: 'basic', data: { front: `b${i}`, back: 'x' } } });
    await api('/api/notes', { body: { courseId: id, type: 'code', data: { prompt: `c${i}`, language: 'c', code: 'x' } } });
  }
  // Make every card a review that fell due, basics first: without interleaving that is 10 basics, then 10 code cards.
  const db = new Database(path.join(srv.dataDir, 'card.db'));
  db.prepare(
    `UPDATE cards SET state = 2, stability = 5, difficulty = 5, scheduled_days = 5, reps = 2,
       last_review = :now - 5 * 86400000,
       due = :now - 86400000 + (SELECT CASE type WHEN 'basic' THEN 0 ELSE 100000 END FROM notes WHERE notes.id = cards.note_id) + id
     WHERE course_id = :c`,
  ).run({ now: Date.now(), c: id });
  db.close();

  const types: string[] = [];
  for (let i = 0; i < 20; i++) {
    const r = (await api(`/api/review/next?course=${id}`)).data;
    types.push(r.next.note.type);
    await api('/api/review/answer', { body: { cardId: r.next.card.id, rating: 4 } });
  }
  const repeats = types.filter((t, i) => i > 0 && t === types[i - 1]).length;
  assert.ok(repeats <= 2, `types should alternate, got ${types.join(' ')}`);
  assert.equal((await api(`/api/review/next?course=${id}`)).data.next, null);
});

test('summary, daily goal and known share', async () => {
  const s = (await api('/api/summary')).data;
  assert.equal(s.year.length, 371);
  assert.equal(s.year.at(-1).count, s.today);
  assert.ok(s.today >= 20);
  assert.equal(s.streak, 1);
  assert.equal(s.goal, 20);
  assert.equal(s.answerSeconds, 30);

  const courses = (await api('/api/courses')).data;
  const mix = courses.find((c: any) => c.name === 'Mix');
  assert.ok(mix.known > 0.9 && mix.known <= 1, `just-reviewed course should be almost fully known, got ${mix.known}`);
  const untouched = courses.find((c: any) => c.name === 'Import false');
  assert.equal(untouched.known, 0);

  const body = { retention: 0.9, maxInterval: 100, learningSteps: '1m 10m', relearningSteps: '10m' };
  assert.equal((await api('/api/settings', { method: 'PUT', body: { ...body, dailyGoal: 0, answerSeconds: 30 } })).status, 400);
  assert.equal((await api('/api/settings', { method: 'PUT', body: { ...body, dailyGoal: 35, answerSeconds: 0 } })).status, 200);
  const after = (await api('/api/summary')).data;
  assert.equal(after.goal, 35);
  assert.equal(after.answerSeconds, 0);
});

test('ready-made Danish deck imports once, into its own course', async () => {
  const decks = (await api('/api/decks')).data;
  const da = decks.find((d: any) => d.id === 'danish-german-1000');
  assert.equal(da.words, 1000);
  assert.ok(da.pictures > 200);

  const first = (await api('/api/decks/danish-german-1000/import', { body: {} })).data;
  assert.equal(first.added, 1000);
  const course = (await api('/api/courses')).data.find((c: any) => c.id === first.courseId);
  assert.equal(course.name, 'Dänisch', 'German interface: German course name');
  assert.equal(course.counts.total, 2000, 'two cards per word');

  const again = (await api('/api/decks/danish-german-1000/import', { body: {} })).data;
  assert.deepEqual(again, { courseId: first.courseId, added: 0, existing: 1000 });
  assert.equal((await api('/api/decks/../../etc/passwd/import', { body: {} })).status, 404);

  // New words are introduced in list order, and the reverse card of a word waits until another day.
  const seen: string[] = [];
  for (let i = 0; i < 6; i++) {
    const r = (await api(`/api/review/next?course=${first.courseId}`)).data;
    seen.push(`${r.next.note.data.word}/${r.next.card.ord}`);
    await api('/api/review/answer', { body: { cardId: r.next.card.id, rating: 4 } });
  }
  assert.deepEqual(seen, ['i/w', 'at være/w', 'og/w', 'en / et/w', 'den / det/w', 'på/w']);
});

test('word list import: tab, pipe and semicolon files', async () => {
  const id = (await api('/api/courses', { body: { name: 'Words' } })).data.id;
  const send = async (text: string) => {
    const form = new FormData();
    form.append('file', new Blob([text]), 'words.txt');
    return api(`/api/import/words?course=${id}`, { form });
  };
  let r = await send('word\tmeaning\nen hund\tder Hund\t🐕\tPl. hunde\nen kat\tdie Katze\n');
  assert.deepEqual([r.data.added, r.data.skipped], [2, 0]);
  r = await send('# comment\nat spise | essen | 🍽️ | spiste, spist\nen hund | der Hund\nkun ord\n');
  assert.deepEqual([r.data.added, r.data.existing, r.data.skipped], [1, 1, 1]);
  r = await send('god;gut\n');
  assert.equal(r.data.added, 1);
  assert.equal((await send('nothing useful here\n')).status, 400);

  const notes = (await api(`/api/notes?course=${id}`)).data;
  const hund = notes.find((n: any) => n.data.word === 'en hund');
  assert.deepEqual(hund.data, { word: 'en hund', meaning: 'der Hund', picture: '🐕', note: 'Pl. hunde' });
  assert.equal(hund.cardCount, 2);
  assert.equal((await api('/api/notes', { body: { courseId: id, type: 'vocab', data: { word: 'x', meaning: '' } } })).status, 400);
});

test('text import: JSON notes into a new course, all-or-nothing, and word lists', async () => {
  const json = String.raw`{"course":"AI course","notes":[
    {"type":"basic","front":"Bernoulli?","back":"$p + \frac{1}{2}\rho v^2 = C$"},
    {"type":"formula","name":"Ohm","latex":"U = R I","symbols":[{"sym":"U","meaning":"voltage","unit":"V"}]}]}`;
  const r = await api('/api/import/text', { body: { text: json } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.kind, r.data.added, r.data.cards, r.data.repaired], ['json', 2, 1 + 2, 2]);
  const notes = (await api(`/api/notes?course=${r.data.courseId}`)).data;
  assert.ok(notes.some((n: any) => n.data.back === String.raw`$p + \frac{1}{2}\rho v^2 = C$`));

  const bad = await api('/api/import/text', { body: { text: '[{"type":"basic","front":"x","back":"y"},{"type":"basic","front":"only front"}]', courseId: r.data.courseId } });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.data.problems, [{ index: 2, type: 'basic', code: 'missing', field: 'back' }]);
  assert.equal((await api(`/api/notes?course=${r.data.courseId}`)).data.length, 2, 'nothing imported when one note is bad');

  const words = await api('/api/import/text', { body: { text: 'en kat | die Katze | 🐈', newCourse: 'Words 2' } });
  assert.deepEqual([words.data.kind, words.data.added], ['words', 1]);
  assert.equal((await api('/api/import/text', { body: { text: '[{"type":"basic","front":"a","back":"b"}]' } })).status, 400, 'needs a course');
});

test('cannot edit another user\'s note through its id', async () => {
  const notes = (await api('/api/notes?limit=1')).data;
  const id = notes[0].id;
  const db = new Database(path.join(srv.dataDir, 'card.db'));
  db.prepare("INSERT INTO users (sub, name) VALUES ('other', 'Other')").run();
  const other = (db.prepare("SELECT id FROM users WHERE sub = 'other'").get() as any).id;
  db.prepare('UPDATE notes SET user_id = ? WHERE id = ?').run(other, id);
  const before = db.prepare('SELECT COUNT(*) AS n FROM cards WHERE note_id = ?').get(id);
  db.close();
  const courseId = (await api('/api/courses')).data[0].id;
  const r = await api(`/api/notes/${id}`, { method: 'PUT', body: { courseId, type: 'cloze', data: { text: '{{c9::x}}' } } });
  assert.equal(r.status, 404);
  const db2 = new Database(path.join(srv.dataDir, 'card.db'));
  assert.deepEqual(db2.prepare('SELECT COUNT(*) AS n FROM cards WHERE note_id = ?').get(id), before);
  db2.close();
});

test('optimiser fits parameters from review history', async () => {
  assert.equal((await api('/api/fsrs/optimize', { method: 'POST' })).status, 400, 'refuses with too few reviews');
  // Simulate 300 cards reviewed over ~3 months.
  const db = new Database(path.join(srv.dataDir, 'card.db'));
  const card = (db.prepare('SELECT * FROM cards LIMIT 1').get()) as any;
  const insCard = db.prepare('INSERT INTO cards (note_id, user_id, course_id, ord, due) VALUES (?, ?, ?, ?, 0)');
  const insLog = db.prepare("INSERT INTO revlog (card_id, user_id, course_id, rating, state, review, prev) VALUES (?, ?, ?, ?, 2, ?, '{}')");
  let seed = 42;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32;
  db.transaction(() => {
    for (let c = 0; c < 300; c++) {
      const id = Number(insCard.run(card.note_id, card.user_id, card.course_id, `sim${c}`).lastInsertRowid);
      let t = Date.now() - 100 * 86_400_000;
      let interval = 1;
      for (let i = 0; i < 6; i++) {
        const pass = i === 0 || rnd() < 0.88;
        insLog.run(id, card.user_id, card.course_id, pass ? 3 : 1, t);
        interval = pass ? Math.ceil(interval * 2.3) : 1;
        t += interval * 86_400_000;
      }
    }
  })();
  db.close();
  const r = await api('/api/fsrs/optimize', { method: 'POST' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await api('/api/settings')).data.optimized, true);
  // Scheduling still works with the fitted parameters.
  const next = (await api('/api/review/next')).data;
  assert.ok(next.next === null || next.next.intervals[3]);
});

test('bug fixes: empty numbers, list limits, tag wildcards, suspended siblings', async () => {
  const c = (await api('/api/courses', { body: { name: 'Fixes' } })).data.id;
  const num = (value: unknown) => api('/api/notes', { body: { courseId: c, type: 'numeric', data: { question: 'I?', value, unit: 'A', tolerance: 1 } } });
  for (const v of ['', null, true]) assert.equal((await num(v)).status, 400, JSON.stringify(v));
  assert.equal((await num('0')).status, 200);

  await api('/api/notes', { body: { courseId: c, type: 'basic', data: { front: 'a', back: 'b' }, tags: 'motor_drive' } });
  await api('/api/notes', { body: { courseId: c, type: 'basic', data: { front: 'c', back: 'd' }, tags: 'motorXdrive' } });
  assert.equal((await api(`/api/notes?course=${c}&tag=motor_drive`)).data.length, 1, '_ is not a wildcard');
  assert.equal((await api(`/api/notes?course=${c}&tag=%25`)).data.length, 0, '% is not a wildcard');
  const all = await api(`/api/notes?course=${c}&limit=-1`);
  assert.equal(all.status, 200);
  assert.equal(all.data.length, 1, 'a negative limit means one row, not all rows');

  const cloze = (await api('/api/notes', { body: { courseId: c, type: 'cloze', data: { text: '{{c1::KCL}}' } } })).data.id;
  await api(`/api/notes/${cloze}/suspend`, { body: { suspended: true } });
  await api(`/api/notes/${cloze}`, { method: 'PUT', body: { courseId: c, type: 'cloze', data: { text: '{{c1::KCL}} and {{c2::KVL}}' } } });
  assert.equal((await api(`/api/notes/${cloze}`)).data.cardCount, 2);
  const next = (await api(`/api/review/next?course=${c}`)).data;
  assert.equal(next.counts.new, 3, 'the new card of a suspended note is suspended too (only numeric + 2 basic are new)');
});
