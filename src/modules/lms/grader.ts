import { BadRequestException } from '@nestjs/common';

/**
 * English exercise question types. Each task holds several questions; a question is
 * "correct" once it has been answered right (it stays correct even if later answered wrong).
 *
 * Teachers write blanks inline: "The lake is {near} Area A" or alternatives "{near|close to}".
 */
export const TASK_TYPES = [
  'mcq_single', // Multiple choice, one answer
  'mcq_multi', // Choose TWO/THREE answers
  'tfng', // True / False / Not Given (or Yes / No / Not Given)
  'gap_fill', // Sentence, note, table, form, summary completion (typed)
  'short_answer', // Questions answered with a few words
  'drag_words', // Summary completion from a word bank
  'matching', // Headings, information, features, sentence endings
  'ordering', // Put words or sentences in the right order
  'image_label', // Map, plan or diagram labelling
  'writing', // Essay or letter, graded by the teacher
  'speaking', // Recorded answer, graded by the teacher
] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export const TYPE_LABEL: Record<TaskType, string> = {
  mcq_single: 'Bitta javobli test',
  mcq_multi: 'Bir nechta javobli test',
  tfng: 'True / False / Not Given',
  gap_fill: 'Bo‘sh joyni to‘ldirish',
  short_answer: 'Qisqa javob',
  drag_words: 'So‘zlarni joylashtirish',
  matching: 'Moslashtirish',
  ordering: 'Tartibga keltirish',
  image_label: 'Xarita / diagramma',
  writing: 'Writing',
  speaking: 'Speaking',
};

/** Graded by the teacher, not automatically. */
export const MANUAL: TaskType[] = ['writing', 'speaking'];

const BRACE = /\{([^{}]+)\}/g;

export function norm(v: any): string {
  return String(v ?? '')
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s.,!?;:"']+|[\s.,!?;:"']+$/g, '');
}

const alts = (s: string) =>
  String(s)
    .split('|')
    .map((x) => x.trim())
    .filter(Boolean);

const str = (v: any, max = 2000) => String(v ?? '').trim().slice(0, max);
const bad = (m: string) => new BadRequestException(m);

function list(v: any, name: string, min = 1, max = 60): any[] {
  if (!Array.isArray(v) || v.length < min) throw bad(`${name}: kamida ${min} ta kerak`);
  if (v.length > max) throw bad(`${name}: ko‘pi bilan ${max} ta`);
  return v;
}

/** Common media on any task. */
function media(c: any) {
  return {
    passage: str(c?.passage, 30000) || undefined,
    audio: str(c?.audio, 300) || undefined,
    image: str(c?.image, 300) || undefined,
  };
}

/** Blanks of a "{answer|alt}" text, numbered from 1. */
export function parseBlanks(textRaw: string) {
  const blanks: Record<string, string[]> = {};
  let n = 0;
  const shown = textRaw.replace(BRACE, (_m, inner) => {
    n += 1;
    blanks[String(n)] = alts(inner);
    return `[[${n}]]`;
  });
  return { shown, blanks, count: n };
}

/**
 * Validates and normalises what the admin sends for a task. Returns the stored content and how
 * many questions it has.
 */
export function cleanContent(type: TaskType, c: any): { content: any; count: number } {
  if (!TASK_TYPES.includes(type)) throw bad('Savol turi noto‘g‘ri');
  const m = media(c);
  switch (type) {
    case 'mcq_single':
    case 'mcq_multi': {
      const qs = list(c?.questions, 'Savollar').map((q: any, i: number) => {
        const options = list(q?.options, `${i + 1}-savol variantlari`, 2, 10).map((o: any) => str(o, 500));
        if (options.some((o: string) => !o)) throw bad(`${i + 1}-savol: bo‘sh variant bor`);
        const text = str(q?.text, 2000);
        if (type === 'mcq_single') {
          const answer = Number(q?.answer);
          if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) throw bad(`${i + 1}-savol: to‘g‘ri javobni belgilang`);
          return { text, options, answer };
        }
        const answers = [...new Set((Array.isArray(q?.answers) ? q.answers : []).map(Number))].filter(
          (a: any) => Number.isInteger(a) && a >= 0 && a < options.length,
        ) as number[];
        if (answers.length < 1) throw bad(`${i + 1}-savol: to‘g‘ri javoblarni belgilang`);
        return { text, options, answers: answers.sort((a, b) => a - b) };
      });
      return { content: { ...m, questions: qs }, count: qs.length };
    }
    case 'tfng': {
      const variant = c?.variant === 'ynng' ? 'ynng' : 'tfng';
      const qs = list(c?.questions, 'Savollar').map((q: any, i: number) => {
        const text = str(q?.text, 2000);
        if (!text) throw bad(`${i + 1}-gap bo‘sh`);
        const answer = String(q?.answer || '').toUpperCase();
        if (!['T', 'F', 'NG'].includes(answer)) throw bad(`${i + 1}-gap: javobni tanlang`);
        return { text, answer };
      });
      return { content: { ...m, variant, questions: qs }, count: qs.length };
    }
    case 'gap_fill':
    case 'drag_words': {
      const text = str(c?.text, 30000);
      const { count } = parseBlanks(text);
      if (!count) throw bad('Matnda kamida bitta {javob} bo‘lishi kerak');
      if (count > 80) throw bad('Bo‘sh joylar juda ko‘p (80 tadan oshmasin)');
      const word_limit = Number(c?.word_limit) > 0 ? Math.min(10, Math.round(Number(c.word_limit))) : undefined;
      const distractors =
        type === 'drag_words'
          ? (Array.isArray(c?.distractors) ? c.distractors : String(c?.distractors || '').split(/[,\n]/))
              .map((x: any) => str(x, 120))
              .filter(Boolean)
              .slice(0, 30)
          : undefined;
      return { content: { ...m, text, word_limit, distractors }, count };
    }
    case 'short_answer': {
      const qs = list(c?.questions, 'Savollar').map((q: any, i: number) => {
        const answers = (Array.isArray(q?.answers) ? q.answers : [q?.answers])
          .flatMap((a: any) => alts(String(a ?? '')))
          .map((a: string) => str(a, 200))
          .filter(Boolean);
        if (!answers.length) throw bad(`${i + 1}-savol: to‘g‘ri javobni yozing`);
        return { text: str(q?.text, 2000), answers };
      });
      const word_limit = Number(c?.word_limit) > 0 ? Math.min(10, Math.round(Number(c.word_limit))) : undefined;
      return { content: { ...m, questions: qs, word_limit }, count: qs.length };
    }
    case 'matching': {
      const options = list(c?.options, 'Variantlar', 2, 30).map((o: any) => str(typeof o === 'string' ? o : o?.text, 500));
      if (options.some((o: string) => !o)) throw bad('Bo‘sh variant bor');
      const items = list(c?.items, 'Bandlar', 1, 40).map((it: any, i: number) => {
        const answer = Number(it?.answer);
        if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) throw bad(`${i + 1}-band: mos variantni tanlang`);
        return { text: str(it?.text, 2000), answer };
      });
      return { content: { ...m, items, options, reuse: c?.reuse !== false, options_title: str(c?.options_title, 120) || undefined }, count: items.length };
    }
    case 'ordering': {
      const qs = list(c?.questions, 'Savollar').map((q: any, i: number) => {
        const parts = (Array.isArray(q?.parts) ? q.parts : String(q?.parts || '').split(/\s*\/\s*|\n/)).map((p: any) => str(p, 300)).filter(Boolean);
        if (parts.length < 2) throw bad(`${i + 1}-savol: kamida 2 ta bo‘lak kerak ("/" bilan ajrating)`);
        return { parts };
      });
      return { content: { ...m, questions: qs }, count: qs.length };
    }
    case 'image_label': {
      if (!m.image) throw bad('Xarita yoki diagramma rasmini yuklang');
      const options = (Array.isArray(c?.options) ? c.options : String(c?.options || '').split(/[,\n]/)).map((o: any) => str(o, 200)).filter(Boolean).slice(0, 26);
      const labels = list(c?.labels, 'Belgilar', 1, 30).map((l: any, i: number) => {
        const answer = str(l?.answer, 200);
        if (!answer) throw bad(`${i + 1}-belgi: javobni yozing`);
        if (options.length && !options.some((o: string) => norm(o) === norm(answer))) throw bad(`${i + 1}-belgi: javob variantlar ichida bo‘lishi kerak`);
        return { text: str(l?.text, 300), answer };
      });
      return { content: { ...m, labels, options: options.length ? options : undefined }, count: labels.length };
    }
    case 'writing': {
      const prompt = str(c?.prompt, 10000);
      if (!prompt) throw bad('Writing topshirig‘ini yozing');
      return { content: { ...m, prompt, min_words: Math.max(0, Math.min(1000, Math.round(Number(c?.min_words) || 0))) }, count: 1 };
    }
    case 'speaking': {
      const prompt = str(c?.prompt, 10000);
      if (!prompt) throw bad('Speaking savolini yozing');
      return { content: { ...m, prompt, seconds: Math.max(15, Math.min(600, Math.round(Number(c?.seconds) || 120))) }, count: 1 };
    }
  }
}

/** Deterministic shuffle, so a student sees the same order every time. */
function shuffle<T>(arr: T[], seed: number): T[] {
  const a = [...arr];
  let s = seed || 1;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 9301 + 49297) % 233280;
    const j = Math.floor((s / 233280) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** What a student is shown: everything except the answers. */
export function publicContent(type: TaskType, c: any, taskId: number) {
  const base = { passage: c.passage, audio: c.audio, image: c.image };
  switch (type) {
    case 'mcq_single':
    case 'mcq_multi':
      return {
        ...base,
        questions: c.questions.map((q: any) => ({ text: q.text, options: q.options, ...(type === 'mcq_multi' ? { pick: q.answers.length } : {}) })),
      };
    case 'tfng':
      return { ...base, variant: c.variant, questions: c.questions.map((q: any) => ({ text: q.text })) };
    case 'gap_fill': {
      const { shown, blanks } = parseBlanks(c.text);
      return { ...base, text: shown, blanks: Object.keys(blanks), word_limit: c.word_limit };
    }
    case 'drag_words': {
      const { shown, blanks } = parseBlanks(c.text);
      const bank = shuffle([...Object.values(blanks).map((a) => a[0]), ...(c.distractors || [])], taskId * 31 + 7);
      return { ...base, text: shown, blanks: Object.keys(blanks), bank };
    }
    case 'short_answer':
      return { ...base, questions: c.questions.map((q: any) => ({ text: q.text })), word_limit: c.word_limit };
    case 'matching':
      return { ...base, items: c.items.map((it: any) => ({ text: it.text })), options: c.options, reuse: c.reuse, options_title: c.options_title };
    case 'ordering':
      return { ...base, questions: c.questions.map((q: any, i: number) => ({ parts: shuffle(q.parts, taskId * 17 + i * 13 + 3) })) };
    case 'image_label':
      return { ...base, labels: c.labels.map((l: any) => ({ text: l.text })), options: c.options };
    case 'writing':
      return { ...base, prompt: c.prompt, min_words: c.min_words };
    case 'speaking':
      return { ...base, prompt: c.prompt, seconds: c.seconds };
  }
}

/** Question keys of a task, in order. */
export function questionKeys(type: TaskType, c: any): string[] {
  switch (type) {
    case 'gap_fill':
    case 'drag_words':
      return Object.keys(parseBlanks(c.text).blanks);
    case 'matching':
      return c.items.map((_: any, i: number) => String(i));
    case 'image_label':
      return c.labels.map((_: any, i: number) => String(i));
    case 'writing':
      return ['text'];
    case 'speaking':
      return ['audio'];
    default:
      return c.questions.map((_: any, i: number) => String(i));
  }
}

const words = (s: string) => norm(s).split(' ').filter(Boolean).length;

/** Checks the answers sent for the given keys. Unknown or empty answers are wrong. */
export function grade(type: TaskType, c: any, answers: Record<string, any>): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const keys = questionKeys(type, c);
  for (const k of keys) {
    if (!(k in answers)) continue;
    const a = answers[k];
    let ok = false;
    switch (type) {
      case 'mcq_single':
        ok = Number(a) === c.questions[Number(k)].answer;
        break;
      case 'mcq_multi': {
        const want: number[] = c.questions[Number(k)].answers;
        const got = [...new Set((Array.isArray(a) ? a : []).map(Number))].sort((x, y) => x - y);
        ok = got.length === want.length && got.every((v, i) => v === want[i]);
        break;
      }
      case 'tfng':
        ok = String(a || '').toUpperCase() === c.questions[Number(k)].answer;
        break;
      case 'gap_fill':
      case 'drag_words': {
        const want = parseBlanks(c.text).blanks[k] || [];
        ok = !!norm(a) && want.some((w) => norm(w) === norm(a)) && (!c.word_limit || words(a) <= c.word_limit);
        break;
      }
      case 'short_answer': {
        const q = c.questions[Number(k)];
        ok = !!norm(a) && q.answers.some((w: string) => norm(w) === norm(a)) && (!c.word_limit || words(a) <= c.word_limit);
        break;
      }
      case 'matching':
        ok = a !== null && a !== '' && Number(a) === c.items[Number(k)].answer;
        break;
      case 'ordering': {
        const want = c.questions[Number(k)].parts.map(norm).join(' ');
        const got = (Array.isArray(a) ? a : []).map(norm).join(' ');
        ok = !!got && got === want;
        break;
      }
      case 'image_label':
        ok = !!norm(a) && norm(a) === norm(c.labels[Number(k)].answer);
        break;
      default:
        ok = false;
    }
    out[k] = ok;
  }
  return out;
}
