import { BadRequestException } from '@nestjs/common';

/**
 * IELTS (Academic, computer-delivered) question groups for the mock exam bank.
 *
 * A test has listening parts 1-4 and reading passages 1-3; each part holds question groups.
 * Questions are numbered in order through each skill (Listening 1-40, Reading 1-40) when the
 * test is read, so a group's content never stores numbers. Every question has a local key
 * ("0", "1", ...); the answer sheet keys answers by question number ("L7", "R23").
 *
 * Group types and their content:
 *  - mcq_single : { questions: [{ text, options: [str], answer: index }] }
 *  - mcq_multi  : { text, options: [str], answers: [index], pick: n }          -> n questions
 *  - tfng / ynng: { statements: [{ text, answer: 'TRUE'|'FALSE'|'NOT GIVEN' }] } (YES/NO for ynng)
 *  - gap        : { layout: 'notes'|'sentences'|'table'|'summary'|'flowchart', text?, table?: string[][],
 *                   blanks: [{ answer: 'a|b' }], word_limit?: string }    text/table cells hold {1},{2}...
 *  - gap_bank   : { text, bank: [str], blanks: [{ answer: index }] }       summary with a word bank
 *  - matching   : { layout: 'features'|'information'|'headings'|'endings', options: [str],
 *                   questions: [{ text, answer: index }], reuse?: boolean }
 *  - map        : { image, options: [str] (A..), questions: [{ text, answer: index }] }
 *  - short      : { questions: [{ text, answer: 'a|b' }], word_limit?: string }
 */
export const MOCK_TYPES = ['mcq_single', 'mcq_multi', 'tfng', 'ynng', 'gap', 'gap_bank', 'matching', 'map', 'short'] as const;
export type MockType = (typeof MOCK_TYPES)[number];

export const MOCK_TYPE_LABEL: Record<MockType, string> = {
  mcq_single: 'Multiple choice (bitta javob)',
  mcq_multi: 'Multiple choice (bir nechta javob)',
  tfng: 'True / False / Not Given',
  ynng: 'Yes / No / Not Given',
  gap: 'Completion (note, form, table, sentence, summary, flow-chart)',
  gap_bank: 'Summary completion (so‘zlar ro‘yxatidan)',
  matching: 'Matching (headings, information, features, sentence endings)',
  map: 'Map / plan / diagram labelling',
  short: 'Short-answer questions',
};

const LAYOUTS_GAP = ['notes', 'sentences', 'table', 'summary', 'flowchart', 'form'];
const LAYOUTS_MATCH = ['features', 'information', 'headings', 'endings'];
const TF = ['TRUE', 'FALSE', 'NOT GIVEN'];
const YN = ['YES', 'NO', 'NOT GIVEN'];

const s = (v: any, max = 4000) => String(v ?? '').trim().slice(0, max);
const arr = (v: any): any[] => (Array.isArray(v) ? v : []);
const idx = (v: any, n: number, what: string) => {
  const i = Number(v);
  if (!Number.isInteger(i) || i < 0 || i >= n) throw new BadRequestException(`${what}: to‘g‘ri javob tanlanmagan`);
  return i;
};
const gapCount = (txt: string) => {
  const nums = [...txt.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));
  return nums.length;
};

/** Validates and normalises a group's content; returns it with the number of questions it holds. */
export function cleanGroup(type: string, raw: any): { content: any; count: number } {
  const c = raw && typeof raw === 'object' ? raw : {};
  switch (type as MockType) {
    case 'mcq_single': {
      const questions = arr(c.questions).map((q, i) => {
        const options = arr(q.options).map((o) => s(o, 500)).filter(Boolean);
        if (options.length < 2) throw new BadRequestException(`${i + 1}-savol: kamida 2 ta variant kerak`);
        return { text: s(q.text, 2000), options, answer: idx(q.answer, options.length, `${i + 1}-savol`) };
      });
      if (!questions.length) throw new BadRequestException('Kamida bitta savol kerak');
      return { content: { questions }, count: questions.length };
    }
    case 'mcq_multi': {
      const options = arr(c.options).map((o) => s(o, 500)).filter(Boolean);
      if (options.length < 3) throw new BadRequestException('Kamida 3 ta variant kerak');
      const answers = [...new Set(arr(c.answers).map((a) => idx(a, options.length, 'Javob')))];
      const pick = Number(c.pick) || answers.length;
      if (pick < 2 || answers.length !== pick) throw new BadRequestException(`Aynan ${pick} ta to‘g‘ri javob belgilang`);
      return { content: { text: s(c.text, 2000), options, answers, pick }, count: pick };
    }
    case 'tfng':
    case 'ynng': {
      const allowed = type === 'tfng' ? TF : YN;
      const statements = arr(c.statements).map((q, i) => {
        const answer = s(q.answer, 20).toUpperCase();
        if (!allowed.includes(answer)) throw new BadRequestException(`${i + 1}-gap: javob ${allowed.join(' / ')} bo‘lishi kerak`);
        return { text: s(q.text, 2000), answer };
      });
      if (!statements.length) throw new BadRequestException('Kamida bitta gap kerak');
      return { content: { statements }, count: statements.length };
    }
    case 'gap': {
      const layout = LAYOUTS_GAP.includes(c.layout) ? c.layout : 'notes';
      const text = s(c.text, 12000);
      const table = layout === 'table' ? arr(c.table).map((row) => arr(row).map((cell) => s(cell, 500))) : null;
      const n = layout === 'table' ? (table || []).flat().reduce((a, cell) => a + gapCount(cell), 0) : gapCount(text);
      const blanks = arr(c.blanks).slice(0, n).map((b, i) => {
        const answer = s(b?.answer, 300);
        if (!answer) throw new BadRequestException(`${i + 1}-bo‘sh joy uchun javob yozing`);
        return { answer };
      });
      if (!n) throw new BadRequestException('Matnda {1}, {2} ... ko‘rinishida bo‘sh joy belgilang');
      if (blanks.length !== n) throw new BadRequestException(`${n} ta bo‘sh joy bor, ${blanks.length} ta javob yozilgan`);
      return { content: { layout, text, table, blanks, word_limit: s(c.word_limit, 80) }, count: n };
    }
    case 'gap_bank': {
      const text = s(c.text, 12000);
      const bank = arr(c.bank).map((o) => s(o, 200)).filter(Boolean);
      const n = gapCount(text);
      if (!n) throw new BadRequestException('Matnda {1}, {2} ... ko‘rinishida bo‘sh joy belgilang');
      if (bank.length < n) throw new BadRequestException('So‘zlar ro‘yxati bo‘sh joylardan kam bo‘lmasin');
      const blanks = arr(c.blanks).slice(0, n).map((b, i) => ({ answer: idx(b?.answer, bank.length, `${i + 1}-bo‘sh joy`) }));
      if (blanks.length !== n) throw new BadRequestException(`${n} ta bo‘sh joy uchun javob belgilang`);
      return { content: { text, bank, blanks }, count: n };
    }
    case 'matching':
    case 'map': {
      const options = arr(c.options).map((o) => s(o, 500)).filter(Boolean);
      if (options.length < 2) throw new BadRequestException('Kamida 2 ta variant kerak');
      const questions = arr(c.questions).map((q, i) => ({ text: s(q.text, 2000), answer: idx(q.answer, options.length, `${i + 1}-savol`) }));
      if (!questions.length) throw new BadRequestException('Kamida bitta savol kerak');
      const content: any = { options, questions };
      if (type === 'matching') {
        content.layout = LAYOUTS_MATCH.includes(c.layout) ? c.layout : 'information';
        content.reuse = !!c.reuse;
      } else {
        content.image = s(c.image, 400);
        if (!content.image) throw new BadRequestException('Xarita yoki rasmni yuklang');
      }
      return { content, count: questions.length };
    }
    case 'short': {
      const questions = arr(c.questions).map((q, i) => {
        const answer = s(q.answer, 300);
        if (!answer) throw new BadRequestException(`${i + 1}-savol uchun javob yozing`);
        return { text: s(q.text, 2000), answer };
      });
      if (!questions.length) throw new BadRequestException('Kamida bitta savol kerak');
      return { content: { questions, word_limit: s(c.word_limit, 80) }, count: questions.length };
    }
    default:
      throw new BadRequestException('Savol turi noto‘g‘ri');
  }
}

/** The content a candidate may see: every answer removed. */
export function publicGroup(type: string, c: any) {
  switch (type as MockType) {
    case 'mcq_single':
      return { questions: c.questions.map((q: any) => ({ text: q.text, options: q.options })) };
    case 'mcq_multi':
      return { text: c.text, options: c.options, pick: c.pick };
    case 'tfng':
    case 'ynng':
      return { statements: c.statements.map((q: any) => ({ text: q.text })), choices: type === 'tfng' ? TF : YN };
    case 'gap':
      return { layout: c.layout, text: c.text, table: c.table, blanks: c.blanks.length, word_limit: c.word_limit };
    case 'gap_bank':
      return { text: c.text, bank: c.bank, blanks: c.blanks.length };
    case 'matching':
      return { layout: c.layout, options: c.options, reuse: c.reuse, questions: c.questions.map((q: any) => ({ text: q.text })) };
    case 'map':
      return { image: c.image, options: c.options, questions: c.questions.map((q: any) => ({ text: q.text })) };
    case 'short':
      return { questions: c.questions.map((q: any) => ({ text: q.text })), word_limit: c.word_limit };
    default:
      return {};
  }
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const ROMAN = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii', 'xiii', 'xiv', 'xv'];

/** Normalises a typed answer: case, spaces, punctuation at the ends, curly quotes. */
export function norm(v: any): string {
  return String(v ?? '')
    .toLowerCase()
    .replace(/[‘’`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,;:!?"']+|[\s.,;:!?"']+$/g, '')
    .trim();
}

/** "(the) river|riverside" -> every accepted spelling. Optional words in parentheses. */
function accepted(key: string): string[] {
  const out = new Set<string>();
  for (const alt of key.split('|')) {
    const full = norm(alt.replace(/[()]/g, ''));
    const bare = norm(alt.replace(/\([^)]*\)/g, ' '));
    if (full) out.add(full);
    if (bare) out.add(bare);
  }
  return [...out];
}

export interface QKey {
  n: number; // question number within the skill
  group: number; // group id
  type: MockType;
  local: string; // key inside the group
  correct: string; // human-readable correct answer
}

/** Number of questions per group, in order, and the readable key for review screens. */
export function keysOf(type: MockType, c: any): Array<{ local: string; correct: string }> {
  switch (type) {
    case 'mcq_single':
      return c.questions.map((q: any, i: number) => ({ local: String(i), correct: `${LETTERS[q.answer]}` }));
    case 'mcq_multi':
      return Array.from({ length: c.pick }, (_, i) => ({ local: String(i), correct: c.answers.map((a: number) => LETTERS[a]).join(', ') }));
    case 'tfng':
    case 'ynng':
      return c.statements.map((q: any, i: number) => ({ local: String(i), correct: q.answer }));
    case 'gap':
      return c.blanks.map((b: any, i: number) => ({ local: String(i), correct: b.answer.split('|')[0] }));
    case 'gap_bank':
      return c.blanks.map((b: any, i: number) => ({ local: String(i), correct: `${LETTERS[b.answer]}` }));
    case 'matching':
      return c.questions.map((q: any, i: number) => ({
        local: String(i),
        correct: c.layout === 'headings' ? ROMAN[q.answer] || String(q.answer + 1) : LETTERS[q.answer],
      }));
    case 'map':
      return c.questions.map((q: any, i: number) => ({ local: String(i), correct: LETTERS[q.answer] }));
    case 'short':
      return c.questions.map((q: any, i: number) => ({ local: String(i), correct: q.answer.split('|')[0] }));
  }
}

/** The line of a completion text that holds blank {k}: that blank shown as ______, the others as …. */
function blankLine(txt: string, k: number): string {
  const mark = `{${k}}`;
  let line = String(txt || '').split(/\n+/).find((l) => l.includes(mark)) ?? '';
  if (line.length > 240) line = line.split(/(?<=[.!?])\s+/).find((x) => x.includes(mark)) ?? line;
  return line.replace(mark, '______').replace(/\{\d+\}/g, '…').replace(/^[\s•*#>-]+/, '').trim();
}

function tableLine(table: string[][] | null, k: number): string {
  const mark = `{${k}}`;
  for (const row of table || []) {
    const ci = row.findIndex((cell) => String(cell).includes(mark));
    if (ci < 0) continue;
    const clean = (v: string) => String(v).replace(mark, '______').replace(/\{\d+\}/g, '…').trim();
    return ci > 0 && row[0] ? `${clean(row[0])} — ${clean(row[ci])}` : clean(row[ci]);
  }
  return '';
}

export interface ReviewOption { key: string; text: string }
/** A group's shared option list for review screens (matching, map, word bank, multi-answer). */
export function groupOptions(type: MockType, c: any): ReviewOption[] {
  const lab = (i: number) => (type === 'matching' && c.layout === 'headings' ? ROMAN[i] || String(i + 1) : LETTERS[i]);
  if (type === 'matching' || type === 'map' || type === 'mcq_multi') return (c.options || []).map((t: string, i: number) => ({ key: lab(i), text: t }));
  if (type === 'gap_bank') return (c.bank || []).map((t: string, i: number) => ({ key: LETTERS[i], text: t }));
  return [];
}

/** What question i of a group asked, for review screens: its text and, for single choice, its options. */
export function questionOf(type: MockType, c: any, i: number): { text: string; options?: ReviewOption[] } {
  switch (type) {
    case 'mcq_single': {
      const q = c.questions[i] || {};
      return { text: q.text || '', options: (q.options || []).map((t: string, j: number) => ({ key: LETTERS[j], text: t })) };
    }
    case 'mcq_multi':
      return { text: c.text || '' };
    case 'tfng':
    case 'ynng':
      return { text: c.statements[i]?.text || '' };
    case 'gap':
      return { text: c.layout === 'table' ? tableLine(c.table, i + 1) : blankLine(c.text, i + 1) };
    case 'gap_bank':
      return { text: blankLine(c.text, i + 1) };
    case 'matching':
    case 'map':
    case 'short':
      return { text: c.questions[i]?.text || '' };
  }
}

/** How a stored answer reads on the review screen (letters, words). */
export function showAnswer(type: MockType, c: any, given: any): string {
  if (given === undefined || given === null || given === '') return '';
  const letter = (i: any) => (Number.isInteger(Number(i)) ? LETTERS[Number(i)] || '' : '');
  switch (type) {
    case 'mcq_single':
    case 'gap_bank':
    case 'map':
      return letter(given);
    case 'matching':
      return c.layout === 'headings' ? ROMAN[Number(given)] || '' : letter(given);
    case 'mcq_multi':
      return Array.isArray(given) ? given.map(letter).filter(Boolean).join(', ') : '';
    default:
      return String(given).slice(0, 200);
  }
}

/**
 * Marks one group. `answers` holds the candidate's answers by local key (a multi-answer group
 * keeps its letters under "0"). Returns a result per local key.
 */
export function gradeGroup(type: MockType, c: any, answers: Record<string, any>): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const eqIdx = (given: any, want: number) => given !== undefined && given !== null && given !== '' && Number(given) === want;
  switch (type) {
    case 'mcq_single':
      c.questions.forEach((q: any, i: number) => (out[String(i)] = eqIdx(answers[String(i)], q.answer)));
      break;
    case 'mcq_multi': {
      // One mark per correct letter, in any order; choosing more letters than asked scores nothing.
      const chosen = Array.isArray(answers['0']) ? [...new Set(answers['0'].map(Number))] : [];
      const right = chosen.length <= c.pick ? chosen.filter((x) => c.answers.includes(x)).length : 0;
      for (let i = 0; i < c.pick; i++) out[String(i)] = i < right;
      break;
    }
    case 'tfng':
    case 'ynng':
      c.statements.forEach((q: any, i: number) => (out[String(i)] = norm(answers[String(i)]).toUpperCase() === q.answer));
      break;
    case 'gap':
      c.blanks.forEach((b: any, i: number) => (out[String(i)] = accepted(b.answer).includes(norm(answers[String(i)]))));
      break;
    case 'short':
      c.questions.forEach((q: any, i: number) => (out[String(i)] = accepted(q.answer).includes(norm(answers[String(i)]))));
      break;
    case 'gap_bank':
      c.blanks.forEach((b: any, i: number) => (out[String(i)] = eqIdx(answers[String(i)], b.answer)));
      break;
    case 'matching':
    case 'map':
      c.questions.forEach((q: any, i: number) => (out[String(i)] = eqIdx(answers[String(i)], q.answer)));
      break;
  }
  return out;
}

/* ------------------------------------------------------------------ bands */

/** Listening raw score (of 40) -> band. Same table for Academic and General Training. */
export function listeningBand(raw: number): number {
  const t: Array<[number, number]> = [
    [39, 9], [37, 8.5], [35, 8], [32, 7.5], [30, 7], [26, 6.5], [23, 6], [18, 5.5], [16, 5], [13, 4.5], [10, 4], [8, 3.5], [6, 3], [4, 2.5], [2, 2], [1, 1],
  ];
  for (const [min, band] of t) if (raw >= min) return band;
  return 0;
}

/** Academic Reading raw score (of 40) -> band. */
export function readingBand(raw: number): number {
  const t: Array<[number, number]> = [
    [39, 9], [37, 8.5], [35, 8], [33, 7.5], [30, 7], [27, 6.5], [23, 6], [19, 5.5], [15, 5], [13, 4.5], [10, 4], [8, 3.5], [6, 3], [4, 2.5], [2, 2], [1, 1],
  ];
  for (const [min, band] of t) if (raw >= min) return band;
  return 0;
}

/** IELTS rounding of an average: .25 goes up to .5, .75 up to the next whole band. */
export function roundBand(x: number): number {
  const f = Math.floor(x);
  const d = Math.round((x - f) * 1000) / 1000;
  if (d < 0.25) return f;
  if (d < 0.75) return f + 0.5;
  return f + 1;
}

/** One task or test from four criterion bands (0-9 in halves). */
export function criteriaBand(a: number, b: number, c: number, d: number): number {
  return roundBand((a + b + c + d) / 4);
}

/** Writing band: Task 2 counts twice as much as Task 1. */
export function writingBand(task1: number | null, task2: number | null): number | null {
  if (task1 === null || task2 === null) return null;
  return roundBand((task1 + 2 * task2) / 3);
}

export function overallBand(l: number, r: number, w: number, sp: number): number {
  return roundBand((l + r + w + sp) / 4);
}

/** A criterion band: 0-9 in steps of 0.5. */
export function bandValue(v: any, what: string): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 9 || Math.round(n * 2) !== n * 2) throw new BadRequestException(`${what}: 0–9 oralig‘ida, 0.5 qadam bilan`);
  return n;
}
