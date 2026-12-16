#!/usr/bin/env node
/*
 * Extras for the "Bahriyev Learning Center" demo (run after seed-bahriyev.js):
 *  - unit unlock rule 80% and online payments on (a card transfer + Payme/Click in test mode);
 *  - a lesson video and a film (YouTube, played inside the site) for units 1A-2A;
 *  - pictures for the coin shop gifts and four news posts with pictures;
 *  - a finished CD mock (5 December) with published results for the IELTS group and the demo student;
 *  - the demo student's homework answers (and the coins they earned) cleared, so the flow can be tried from 1A.
 *
 * Run from the backend folder:  node scripts/demo/bahriyev-extras.js
 * Safe to run again: each part replaces what an earlier run added.
 */
require('dotenv/config');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('pg');
const { gradeGroup } = require('../../dist/src/modules/mock/mock-grader');

const CENTER_NAME = 'Bahriyev Learning Center';
const DEMO_STUDENT_PHONE = '+998009200070'; // the student whose login was handed out
const ASSETS = path.join(__dirname, 'assets');
const UPLOADS = path.join(__dirname, '..', '..', 'uploads');

let seed = 5122026;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const between = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const at = (iso, hh, mm = 0) => new Date(Date.UTC(...iso.split('-').map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))), hh - 5, mm));
const half = (x) => Math.round(x * 2) / 2;
/** A believable wrong written answer: left blank or a near miss of the right word. */
const nearMiss = (right) => (rnd() < 0.35 ? '' : right.length > 3 ? right.slice(0, -1) : `${right}s`);

const MEDIA = {
  '1A': { video: ['https://www.youtube.com/watch?v=trz-_nnnSng', 'How to talk about your past and tell your life story'], film: ['https://www.youtube.com/watch?v=dokL6V54If8', 'Past simple through a story: My school life'] },
  '1B': { video: ['https://www.youtube.com/watch?v=7b6s8gT7u2A', 'BBC: Words and phrases about travelling to work'], film: ['https://www.youtube.com/watch?v=NcZMD1t_WXo', 'Talk about your commute to work or school'] },
  '1C': { video: ['https://www.youtube.com/watch?v=gCs4knrlnD4', 'BBC: Talk about your habits'], film: ['https://www.youtube.com/watch?v=3B6kV6vNEHw', 'Weekend activities with adverbs of frequency'] },
  '1D': { video: ['https://www.youtube.com/watch?v=HRjIzEmaKVs', "BBC: What does 'small talk' mean?"], film: ['https://www.youtube.com/watch?v=_C1zOPtNhko', 'How to make small talk in English'] },
  '2A': { video: ['https://www.youtube.com/watch?v=EFpzLPeRS4c', 'Past continuous: easy grammar and examples'], film: ['https://www.youtube.com/watch?v=kHNwVK_IB-0', "The past continuous: Nick's short story"] },
};

const PRODUCT_IMAGES = {
  'Bahriyev LC daftar': 'market-notebook.jpg',
  'Ruchka to‘plami': 'market-pens.jpg',
  'Graded reader kitobi': 'market-book.jpg',
  'Bahriyev LC futbolka': 'market-tshirt.jpg',
  'Mock imtihon uchun chegirma': 'market-voucher.jpg',
};

const NEWS = [
  { file: 'news-mock.jpg', date: '2026-12-11', title: '19-dekabr: CD mock imtihoni', description: 'Shanba kuni soat 10:00 da navbatdagi CD mock bo‘lib o‘tadi: Listening, Reading, Writing va Speaking. Ilovadagi «IELTS mock» bo‘limidan joy band qiling. Natijalar 3 kun ichida e’lon qilinadi.' },
  { file: 'news-top.jpg', date: '2026-12-09', title: 'Dekabrning eng faol o‘quvchilari', description: 'Har bir unit uy vazifasini kamida 80% bajaring: shunda keyingi unit ochiladi va har bir to‘g‘ri javob uchun coin olasiz. Oy oxirida eng ko‘p coin to‘plagan uch o‘quvchi markaz sovg‘asini oladi.' },
  { file: 'news-winter.jpg', date: '2026-12-06', title: 'Qishki ta’til jadvali', description: '31-dekabrdan 4-yanvargacha darslar bo‘lmaydi. 5-yanvardan barcha guruhlar odatdagi jadval bo‘yicha davom etadi. Ta’til uchun har bir guruhga qo‘shimcha topshiriqlar beriladi.' },
  { file: 'news-group.jpg', date: '2026-12-02', title: 'IELTS 2 guruhiga qabul ochildi', description: 'Toq kunlari soat 18:00 da, 5-yanvardan boshlanadi. Maqsad: 7.0 band. Joylar soni cheklangan, ro‘yxatdan o‘tish uchun administratorga murojaat qiling.' },
];

const ESSAY1 =
  'The bar chart compares the number of hours that people in four age groups spent on different leisure activities in one week. Overall, younger people spent more time online, while older people preferred reading and walking.\n\nPeople aged 16 to 24 spent around fourteen hours a week on social media, which was almost three times as much as the oldest group. In contrast, people over 65 spent about nine hours reading, the highest figure for this activity.\n\nThe middle groups showed a more balanced pattern. Those aged 25 to 44 spent similar amounts of time on sport and on watching films, at roughly five hours each, whereas people aged 45 to 64 spent most of their free time walking and gardening.';
const ESSAY2 =
  'Some people believe that students should study at home using online courses, while others think that classrooms are still the best place to learn. In my opinion, online learning is useful, but it cannot fully replace a teacher in a classroom.\n\nOn the one hand, online courses are flexible. Students can watch a lesson again, study at any time and save the money and time they would spend travelling. For adults who work, this is often the only way to continue their education.\n\nOn the other hand, a classroom gives students things that a screen cannot. A good teacher notices when a student is confused and explains the idea again in a different way. Students also learn from each other, practise speaking and stay motivated because they see their classmates every week.\n\nIn conclusion, online learning is a valuable addition to education, especially for working adults, but for most young learners regular lessons with a teacher remain more effective.';

async function main() {
  const db = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
  await db.connect();
  const q = (sql, params) => db.query(sql, params).then((r) => r.rows);
  const one = async (sql, params) => (await q(sql, params))[0];

  const center = await one(`SELECT id, features FROM education_centers WHERE name = $1 ORDER BY id DESC LIMIT 1`, [CENTER_NAME]);
  if (!center) throw new Error(`"${CENTER_NAME}" topilmadi: avval seed-bahriyev.js ni ishga tushiring`);
  const c = center.id;
  console.log(`Markaz id=${c}`);

  // Files first (outside the transaction): copying the same file again is harmless.
  fs.mkdirSync(path.join(UPLOADS, 'market'), { recursive: true });
  fs.mkdirSync(path.join(UPLOADS, 'news'), { recursive: true });
  for (const f of Object.values(PRODUCT_IMAGES)) fs.copyFileSync(path.join(ASSETS, f), path.join(UPLOADS, 'market', `bahriyev-${f}`));
  for (const n of NEWS) fs.copyFileSync(path.join(ASSETS, n.file), path.join(UPLOADS, 'news', `bahriyev-${n.file}`));

  await db.query('BEGIN');
  try {
    /* features: 80% unlock, online payments */
    const features = { ...(center.features || {}), unlock_percent: 80, online_payments: true };
    await q(`UPDATE education_centers SET features = $2 WHERE id = $1`, [c, features]);

    /* payment methods: a card transfer (works end to end) and Payme / Click in test mode */
    await q(`DELETE FROM payment_methods WHERE center_id = $1`, [c]);
    const hook = () => crypto.randomBytes(18).toString('base64url');
    await q(
      `INSERT INTO payment_methods (center_id, provider, title, enabled, test_mode, config, hook_key, sort) VALUES
       ($1, 'card', 'Uzcard (Kapitalbank)', true, false, $2, $3, 0),
       ($1, 'payme', 'Payme', true, true, $4, $5, 1),
       ($1, 'click', 'Click', true, true, $6, $7, 2)`,
      [
        c,
        { bank: 'Kapitalbank', card_holder: 'BAHRIYEV LEARNING CENTER', card_number: '8600123456789012', instructions: 'Izohga o‘quvchining ism-familiyasini yozing. Skrinshotni shu yerga yuklang: administrator tekshirgach to‘lov hisobingizga tushadi.' },
        hook(),
        { login: 'Paycom', merchant_id: '65f0c0ffee0000000000demo' },
        hook(),
        { service_id: '00000', merchant_id: '00000' },
        hook(),
      ],
    );

    /* unit videos and films */
    const units = await q(`SELECT id, code FROM lms_units WHERE center_id = $1`, [c]);
    let films = 0;
    for (const u of units) {
      const m = MEDIA[u.code];
      if (!m) continue;
      await q(`UPDATE lms_units SET video_url = $2, video_title = $3, film_url = $4, film_title = $5 WHERE id = $1`, [u.id, m.video[0], m.video[1], m.film[0], m.film[1]]);
      films++;
    }

    /* coin shop pictures */
    for (const [name, f] of Object.entries(PRODUCT_IMAGES)) {
      await q(`UPDATE coin_products SET image = $3 WHERE center_id = $1 AND name = $2`, [c, name, `bahriyev-${f}`]);
    }

    /* news */
    await q(`DELETE FROM news WHERE center_id = $1`, [c]);
    for (const n of NEWS) {
      const when = at(n.date, 10);
      await q(`INSERT INTO news (title, description, media_url, news_date, center_id, "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, $5, $4, $4)`, [
        n.title,
        n.description,
        `bahriyev-${n.file}`,
        when,
        c,
      ]);
    }

    /* the demo student: homework answers and the coins they earned, cleared */
    const demo = await one(`SELECT id, first_name FROM students WHERE phone_number = $1 ORDER BY id DESC LIMIT 1`, [DEMO_STUDENT_PHONE]);
    if (!demo) throw new Error(`O‘quvchi ${DEMO_STUDENT_PHONE} topilmadi`);
    const del = await q(
      `DELETE FROM lms_answers a USING lms_tasks t, lms_exercises e, lms_units u
        WHERE a.student_id = $1 AND t.id = a.task_id AND e.id = t.exercise_id AND u.id = e.unit_id AND u.center_id = $2 RETURNING a.task_id`,
      [demo.id, c],
    );
    await q(`DELETE FROM coin_ledger WHERE student_id = $1 AND ref_type IN ('lms_q', 'lms_review')`, [demo.id]);
    await q(`UPDATE student_coins SET coins = (SELECT FLOOR(COALESCE(SUM(delta), 0)) FROM coin_ledger WHERE student_id = $1), "updatedAt" = NOW() WHERE student_id = $1`, [demo.id]);

    /* a finished CD mock on 5 December with published results */
    const test = await one(`SELECT test_id FROM mock_sessions WHERE center_id = $1 ORDER BY starts_at LIMIT 1`, [c]);
    if (!test) throw new Error('Mock testi topilmadi');
    const testId = test.test_id;
    await q(`DELETE FROM mock_speaking_slots WHERE center_id = $1 AND starts_at < '2026-12-10'`, [c]);
    await q(`DELETE FROM mock_sessions WHERE center_id = $1 AND title = 'CD Mock · 5-dekabr'`, [c]);
    const day = '2026-12-05';
    const session = await one(
      `INSERT INTO mock_sessions (center_id, test_id, title, starts_at, seats, price, outsiders, is_active, status, started_at, l_sec, r_sec, w_sec, results_at)
       VALUES ($1, $2, 'CD Mock · 5-dekabr', $3, 20, 50000, false, true, 'finished', $3, 1800, 3600, 3600, $4) RETURNING id`,
      [c, testId, at(day, 10), at('2026-12-08', 18)],
    );

    // The questions, numbered as the exam numbers them (listening 1-40, reading 1-40).
    const parts = await q(`SELECT id, skill, part FROM mock_parts WHERE test_id = $1 ORDER BY skill, part`, [testId]);
    const groups = [];
    for (const skill of ['listening', 'reading']) {
      let from = 1;
      for (const p of parts.filter((x) => x.skill === skill)) {
        for (const g of await q(`SELECT type, content, q_count FROM mock_groups WHERE part_id = $1 ORDER BY sort, id`, [p.id])) {
          groups.push({ skill, from, type: g.type, content: g.content, count: Number(g.q_count) });
          from += Number(g.q_count);
        }
      }
    }
    const pre = { listening: 'L', reading: 'R' };
    const answerSheet = (pL, pR) => {
      const a = {};
      for (const g of groups) {
        const p = g.skill === 'listening' ? pL : pR;
        const c2 = g.content;
        const key = (i) => `${pre[g.skill]}${g.from + i}`;
        switch (g.type) {
          case 'mcq_single':
            c2.questions.forEach((x, i) => (a[key(i)] = rnd() < p ? x.answer : (x.answer + 1) % Math.max(2, (x.options || []).length)));
            break;
          case 'mcq_multi': {
            const wrong = (c2.options || []).map((_, i) => i).filter((i) => !c2.answers.includes(i));
            a[key(0)] = c2.answers.map((x, i) => (rnd() < p || !wrong[i] ? x : wrong[i]));
            break;
          }
          case 'tfng':
          case 'ynng': {
            const opts = g.type === 'tfng' ? ['TRUE', 'FALSE', 'NOT GIVEN'] : ['YES', 'NO', 'NOT GIVEN'];
            c2.statements.forEach((x, i) => (a[key(i)] = rnd() < p ? x.answer : opts[(opts.indexOf(x.answer) + 1) % 3]));
            break;
          }
          case 'gap':
            c2.blanks.forEach((x, i) => (a[key(i)] = rnd() < p ? x.answer.split('|')[0] : nearMiss(x.answer.split('|')[0])));
            break;
          case 'short':
            c2.questions.forEach((x, i) => (a[key(i)] = rnd() < p ? x.answer.split('|')[0] : nearMiss(x.answer.split('|')[0])));
            break;
          case 'gap_bank':
            c2.blanks.forEach((x, i) => (a[key(i)] = rnd() < p ? x.answer : (x.answer + 1) % Math.max(2, (c2.bank || []).length)));
            break;
          case 'matching':
          case 'map':
            c2.questions.forEach((x, i) => (a[key(i)] = rnd() < p ? x.answer : (x.answer + 1) % Math.max(2, (c2.options || []).length)));
            break;
        }
      }
      return a;
    };
    const rawOf = (answers) => {
      const raw = { listening: 0, reading: 0 };
      for (const g of groups) {
        const local = {};
        if (g.type === 'mcq_multi') local['0'] = answers[`${pre[g.skill]}${g.from}`];
        else for (let i = 0; i < g.count; i++) local[String(i)] = answers[`${pre[g.skill]}${g.from + i}`];
        raw[g.skill] += Object.values(gradeGroup(g.type, g.content, local)).filter(Boolean).length;
      }
      return raw;
    };

    const ielts = await one(`SELECT id, teacher_id FROM groups WHERE center_id = $1 AND name = 'IELTS 1'`, [c]);
    const takers = await q(
      `SELECT s.id, s.first_name, s.phone_number FROM group_students gs JOIN students s ON s.id = gs.student_id WHERE gs.group_id = $1 ORDER BY s.id`,
      [ielts.id],
    );
    if (!takers.some((s) => Number(s.id) === Number(demo.id))) takers.push(demo);
    const examiner = ielts.teacher_id;
    let results = 0;
    for (const [i, s] of takers.entries()) {
      const level = Number(s.id) === Number(demo.id) ? 0.7 : 0.45 + rnd() * 0.45; // share of right answers
      const answers = answerSheet(Math.min(0.97, level + 0.05), level);
      const raw = rawOf(answers);
      const phoneKey = String(s.phone_number || '').replace(/\D/g, '').replace(/^998/, '').slice(0, 9);
      const b = await one(
        `INSERT INTO mock_bookings (session_id, center_id, student_id, phone_key, status, paid, paid_at, seat, admitted_at, answers, writing, saved_at, submitted_at, listening_raw, reading_raw, writing_checker_id, created_at)
         VALUES ($1, $2, $3, $4, 'booked', true, $5, $6, $7, $8, $9, $10, $10, $11, $12, $13, $5) RETURNING id`,
        [session.id, c, s.id, phoneKey, at('2026-11-28', 12), i + 1, at(day, 9, 50), answers, { 1: ESSAY1, 2: ESSAY2 }, at(day, 12, 30), raw.listening, raw.reading, examiner],
      );
      const wBase = 4.5 + level * 3; // about 5.5-7.0
      for (const task of [1, 2]) {
        const cr = [0, 1, 2, 3].map(() => Math.min(9, half(wBase + (rnd() - 0.5))));
        const band = half(cr.reduce((x, y) => x + y, 0) / 4);
        await q(
          `INSERT INTO mock_writing_scores (booking_id, task, ta, cc, lr, gra, band, feedback, teacher_id, kind, scored_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'teacher', $10)`,
          [b.id, task, ...cr, band, task === 1 ? 'Overview is clear. Add more exact figures and compare the groups directly.' : 'Clear position and good paragraphing. Work on a wider range of linking words and complex sentences.', examiner, at('2026-12-07', 15)],
        );
      }
      const slot = await one(`INSERT INTO mock_speaking_slots (center_id, starts_at, minutes, examiner_id, room, is_active) VALUES ($1, $2, 15, $3, 'IELTS zali', true) RETURNING id`, [
        c,
        at(day, 14, i * 15),
        examiner,
      ]);
      const sp = [0, 1, 2, 3].map(() => Math.min(9, half(wBase + 0.3 + (rnd() - 0.5))));
      await q(
        `INSERT INTO mock_speaking (slot_id, booking_id, fc, lr, gra, p, band, feedback, examiner_id, kind, scored_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'teacher', $10)`,
        [slot.id, b.id, ...sp, half(sp.reduce((x, y) => x + y, 0) / 4), 'Fluent answers with good examples. Extend Part 3 answers and vary your vocabulary.', examiner, at(day, 14, i * 15 + 14)],
      );
      results++;
    }

    await db.query('COMMIT');
    console.log(`80% qoidasi va onlayn to‘lov yoqildi; ${films} ta unitga video va film; ${Object.keys(PRODUCT_IMAGES).length} ta sovg‘a rasmi; ${NEWS.length} ta yangilik.`);
    console.log(`${demo.first_name} (${DEMO_STUDENT_PHONE}): ${del.length} ta javob o‘chirildi.`);
    console.log(`CD Mock · 5-dekabr: ${results} ta natija (session id=${session.id}).`);
  } catch (e) {
    await db.query('ROLLBACK');
    throw e;
  } finally {
    await db.end();
  }
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
