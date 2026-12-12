// Start with:  npm run build && node store/make-screenshots.mjs   (needs Playwright with Chromium: npx playwright install chromium)
//
// Makes the BrochStore screenshots store/screenshots/01.png … from the real app: it starts the server with an
// empty, temporary database, fills it with made-up example data (user "Lena", four courses, a few months of
// study history) and photographs the most important screens in phone format (Pixel 7, portrait).
// Images over 1 MB are saved as WebP instead. Nothing here touches real data or a real server.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.TZ = process.env.TZ || 'Europe/Berlin';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const Database = require('better-sqlite3');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'store', 'screenshots');
const PORT = 18300 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'card-shots-'));
const MAX_BYTES = 1024 * 1024;
const HOUR = 3600_000, DAY = 24 * HOUR;

if (!fs.existsSync(path.join(ROOT, 'dist', 'server.js'))) {
  console.error('Build first: npm run build');
  process.exit(1);
}

// A fixed random sequence, so the pictures look the same every time.
let seed = 20261212;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = (list) => list[Math.floor(rnd() * list.length)];
/** Start of the study day (04:00 local), like the server's dayStart(). */
const dayStart = (t) => { const d = new Date(t - 4 * HOUR); d.setHours(4, 0, 0, 0); return d.getTime(); };

// ---- Server -------------------------------------------------------------------------------
const server = spawn(process.execPath, ['dist/server.js'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, APP_URL: BASE, FEEDBACK_URL: '', LOG_LEVEL: 'warn', NODE_ENV: 'development', AUTH_DEV_BYPASS: '' },
  stdio: ['ignore', 'inherit', 'inherit'],
});
const stop = () => { server.kill(); fs.rmSync(DATA, { recursive: true, force: true }); };
process.on('exit', stop);
for (let i = 0; ; i++) {
  try { if ((await fetch(BASE + '/auth/config')).ok) break; } catch {}
  if (i > 100) throw new Error('Server did not start');
  await new Promise((r) => setTimeout(r, 100));
}

let cookie = '';
async function api(p, body, method) {
  const res = await fetch(BASE + p, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: { Origin: BASE, Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.getSetCookie();
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${p}: ${res.status} ${JSON.stringify(data)}`);
  return data;
}

// ---- Example data ---------------------------------------------------------------------------
await api('/auth/register', { username: 'Lena', password: 'example password 123', language: 'de' });
const settings = (await api('/api/settings')).settings;
await api('/api/settings', { ...settings, dailyGoal: 30 }, 'PUT');

const decks = await api('/api/decks');
const danish = (await api(`/api/decks/${decks[0].id}/import`, {})).courseId;

const inDays = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const course = async (name, color, extra = {}) => (await api('/api/courses', { name, color, newPerDay: 10, ...extra })).id;
const firstAid = await course('Erste Hilfe', '#e66767');
const capitals = await course('Hauptstädte Europas', '#c98500');
const mechanics = await course('Technische Mechanik', '#3987e5', { examDate: inDays(18) });

const note = (courseId, type, data, tags = '') => api('/api/notes', { courseId, type, data, tags });
for (const [front, back] of [
  ['Wie oft drückt man bei der Herzdruckmassage pro Minute?', '**100 bis 120 Mal**, etwa 5–6 cm tief'],
  ['Welche Nummer wählt man in ganz Europa im Notfall?', '**112**'],
  ['Wann bringt man jemanden in die stabile Seitenlage?', 'Wenn die Person **bewusstlos ist, aber normal atmet**.'],
  ['Wie viele Beatmungen kommen auf 30 Herzdruckmassagen?', '**2** Beatmungen'],
  ['Was tun bei einer Verbrennung?', 'Etwa **10 Minuten** mit handwarmem Wasser kühlen, nicht mit Eis.'],
  ['Woran erkennt man einen Schlaganfall schnell?', '**FAST**: Gesicht, Arme, Sprache, Zeit – sofort 112 rufen.'],
]) await note(firstAid, 'basic', { front, back });
await note(firstAid, 'cloze', { text: 'Bei einem Notfall gilt: {{c1::Prüfen}}, {{c2::Rufen}}, {{c3::Drücken}}.' });

for (const [country, city] of [
  ['Frankreich', 'Paris'], ['Spanien', 'Madrid'], ['Italien', 'Rom'], ['Dänemark', 'Kopenhagen'], ['Norwegen', 'Oslo'],
  ['Schweden', 'Stockholm'], ['Polen', 'Warschau'], ['Österreich', 'Wien'], ['Portugal', 'Lissabon'], ['Griechenland', 'Athen'],
  ['Finnland', 'Helsinki'], ['Irland', 'Dublin'], ['Ungarn', 'Budapest'], ['Tschechien', 'Prag'], ['Belgien', 'Brüssel'],
]) await note(capitals, 'basic', { front: `Hauptstadt von **${country}**?`, back: city, reverse: true });

const showcase = await note(mechanics, 'cloze', {
  text: 'Kreisfläche aus dem Durchmesser:\n\n$$A = {{c1::\\frac{\\pi d^2}{4}::Formel}}$$',
  extra: 'Bei $d = 10\\,\\text{mm}$ sind das etwa $78{,}5\\,\\text{mm}^2$.',
});
await note(mechanics, 'formula', {
  name: 'Biegespannung', latex: '\\sigma_b = \\frac{M_b}{W_b}',
  symbols: [{ sym: '\\sigma_b', meaning: 'Biegespannung', unit: 'N/mm²' }, { sym: 'M_b', meaning: 'Biegemoment', unit: 'Nmm' }, { sym: 'W_b', meaning: 'Widerstandsmoment', unit: 'mm³' }],
  rearrangements: [{ solveFor: 'M_b', latex: 'M_b = \\sigma_b W_b' }],
});
await note(mechanics, 'numeric', { question: 'Eine Kraft von 200 N wirkt an einem Hebel von 0,5 m. Wie groß ist das Moment?', value: 100, unit: 'N*m', tolerance: 1 });
await note(mechanics, 'basic', { front: 'Was besagt das 3. newtonsche Gesetz?', back: 'Actio = Reactio: Jede Kraft hat eine **gleich große Gegenkraft**.' });
await note(mechanics, 'cloze', { text: 'Hookesches Gesetz: $\\sigma = {{c1::E}} \\cdot {{c2::\\varepsilon}}$' });

// ---- Study history (written straight into the temporary database) ------------------------------
const db = new Database(path.join(DATA, 'card.db'));
const user = db.prepare('SELECT id FROM users').get().id;
const now = Date.now();
const today = dayStart(now);
const cards = db.prepare('SELECT id, course_id, note_id, ord FROM cards ORDER BY id').all();
const setCard = db.prepare(`UPDATE cards SET state = 2, due = ?, stability = ?, difficulty = ?, scheduled_days = ?,
  elapsed_days = ?, reps = ?, lapses = ?, last_review = ? WHERE id = ?`);
const learned = [];
db.transaction(() => {
  for (const c of cards) {
    // Most cards are known already; in the big Danish deck the first part, the rest is still new.
    const share = c.course_id === danish ? 0.42 : 0.85;
    if (rnd() > share) continue;
    const ivl = 1 + Math.floor(rnd() ** 2 * 60);
    const dueIn = rnd() < (c.course_id === danish ? 0.06 : 0.25) ? -Math.floor(rnd() * 2) : 1 + Math.floor(rnd() * 35);
    const due = dueIn <= 0 ? now - (1 + rnd() * 30) * HOUR : today + dueIn * DAY + 6 * HOUR;
    setCard.run(due, ivl * 1.3, 3 + rnd() * 4, ivl, ivl, 2 + Math.floor(rnd() * 8), rnd() < 0.15 ? 1 : 0, due - ivl * DAY, c.id);
    learned.push(c);
  }
  // The cards shown in the "review" pictures: due cards that are being relearned come first, in order.
  const overdue = db.prepare(`UPDATE cards SET state = 3, due = ?, stability = 9, difficulty = 5, scheduled_days = 0,
    learning_steps = 0, reps = 6, lapses = 1, last_review = ? WHERE id = ?`);
  for (const c of cards.filter((c) => c.note_id === showcase.id)) overdue.run(now - 2 * HOUR, now - 3 * HOUR, c.id);
  const dog = db.prepare("SELECT c.id FROM cards c JOIN notes n ON n.id = c.note_id WHERE n.course_id = ? AND json_extract(n.data, '$.word') = 'en hund' ORDER BY c.ord LIMIT 1")
    .get(danish);
  overdue.run(now - 2 * HOUR, now - 3 * HOUR, dog.id);

  const log = db.prepare(`INSERT INTO revlog (card_id, user_id, course_id, rating, state, review, duration_ms, prev)
    VALUES (?, ?, ?, ?, 2, ?, ?, '{}')`);
  for (let d = 300; d >= 0; d--) {
    const studied = d === 0 || d <= 16 || rnd() < (d > 120 ? 0.45 : 0.82);
    if (!studied) continue;
    const n = d === 0 ? 18 : 6 + Math.floor(rnd() * 42);
    const start = today - d * DAY;
    for (let i = 0; i < n; i++) {
      const c = pick(learned);
      const t = d === 0 ? Math.max(start + 60_000, now - (n - i) * 4 * 60_000) : start + (3 + rnd() * 14) * HOUR;
      const r = rnd();
      log.run(c.id, user, c.course_id, r < 0.09 ? 1 : r < 0.2 ? 2 : r < 0.9 ? 3 : 4, t, 4000 + Math.floor(rnd() * 9000));
    }
  }
})();
db.close();

// ---- Screenshots ---------------------------------------------------------------------------
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (/^\d+\.(png|webp)$/.test(f)) fs.rmSync(path.join(OUT, f));

const browser = await chromium.launch();
const context = await browser.newContext({ ...devices['Pixel 7'], locale: 'de-DE', timezoneId: process.env.TZ, colorScheme: 'dark' });
await context.addCookies(cookie.split('; ').map((c) => {
  const [name, ...v] = c.split('=');
  return { name, value: v.join('='), url: BASE };
}));
const page = await context.newPage();
// A friendly time of day for the greeting; the date stays today.
const morning = new Date(); morning.setHours(9, 20, 0, 0);
await page.clock.setFixedTime(morning);

async function shot(name, url, prepare) {
  await page.goto(BASE + url);
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  if (prepare) await prepare();
  await page.waitForTimeout(600);
  const png = await page.screenshot({ animations: 'disabled' });
  let file = path.join(OUT, `${name}.png`);
  if (png.length > MAX_BYTES) {
    // Too big as PNG: let the browser encode it as WebP.
    const webp = await page.evaluate(async (b64) => {
      const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      c.getContext('2d').drawImage(img, 0, 0);
      return c.toDataURL('image/webp', 0.9).split(',')[1];
    }, png.toString('base64'));
    file = path.join(OUT, `${name}.webp`);
    fs.writeFileSync(file, Buffer.from(webp, 'base64'));
  } else fs.writeFileSync(file, png);
  console.log(`${path.relative(ROOT, file)}  ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
}

// 1. Home: what is due today, daily goal, streak and the study calendar.
await shot('01', '/');
// 2. Learning: a Danish word with its picture, answer shown, with the four rating buttons.
await shot('02', `/review/${danish}`, async () => {
  await page.keyboard.press('Space');
});
// 3. A detail: a gap in a formula, answer shown.
await shot('03', `/review/${mechanics}`, async () => {
  await page.keyboard.press('Space');
});
// The page scrolls inside .main (the top bar and bottom navigation stay in place). Extra room at the
// bottom lets a heading near the end of a page reach the top, so nothing half-cut shows above it.
const scrollTo = (heading) => page.getByRole('heading', { name: heading }).first().evaluate((e) => {
  const main = document.querySelector('.main');
  if (main) main.style.paddingBottom = '60vh';
  e.scrollIntoView({ block: 'start' });
  main?.scrollBy(0, -14);
});

// 4. Progress: learned today, streak, how much sticks, and the cards by stage.
await shot('04', '/stats');
// 5. Adding a card: simple card types, filled in, with a preview.
await shot('05', '/new', async () => {
  await page.getByRole('button', { name: /Vokabel/ }).first().click();
  const fields = page.locator('.editor input[type="text"], .editor input:not([type]), .editor textarea');
  await fields.nth(0).fill('en kat');
  await fields.nth(1).fill('die Katze');
});
// 6. Ready-made decks.
await shot('06', '/import', () => scrollTo(/Fertige Decks/));

await browser.close();
stop();
process.exit(0);
