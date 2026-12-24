import { Injectable, Logger } from '@nestjs/common';
import { BotManagerService } from '../telegram-bot/bot-manager.service';
import { COMMENT_MAX, MONTHS, SurveyTeacher, TeacherSurveyService, cleanComment, dayText } from './teacher-survey.service';

const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ROLE = { main: 'Asosiy ustoz', support: 'Support ustoz' } as const;
const WORDS = ['', 'Yomon', 'Qoniqarsiz', 'O‘rtacha', 'Yaxshi', 'A’lo'];
const stars = (n: number) => '⭐️'.repeat(n);
const TTL = 60 * 60_000;

interface Talk {
  student: number;
  round: number;
  month: number;
  coins: number;
  teachers: SurveyTeacher[];
  picks: Map<number, { stars: number; comment: string | null }>;
  /** The teacher on the card. */
  i: number;
  /** A comment about teacher `i` may be typed now. */
  asking: boolean;
  card?: number;
  busy?: boolean;
  at: number;
}

/**
 * The questionnaire in the bot's private chat: one card that changes in place. The bot's usual messages
 * are copied to the admins' chat view; these are not. They go straight to Telegram, and a comment is
 * deleted from the chat as soon as it is read, so it cannot come back as an edited message either.
 */
@Injectable()
export class SurveyBotService {
  private readonly log = new Logger('SurveyBot');
  private readonly talks = new Map<string, Talk>();

  constructor(private readonly survey: TeacherSurveyService, private readonly bots: BotManagerService) {}

  private key(center: number, chat: number | string) {
    return `${center}:${chat}`;
  }

  private talk(center: number, chat: number | string) {
    const k = this.key(center, chat);
    const t = this.talks.get(k);
    if (t && Date.now() - t.at > TTL) {
      this.talks.delete(k);
      return undefined;
    }
    return t;
  }

  /** True when what the student types next is a comment about a teacher, not a message to the admins. */
  asking(center: number, chat: number | string) {
    return !!this.talk(center, chat)?.asking;
  }

  /** The student went elsewhere in the menu: what they type now is not a comment. */
  pause(center: number, chat: number | string) {
    const t = this.talk(center, chat);
    if (t) t.asking = false;
  }

  private say(center: number, chat: number, text: string, buttons: { text: string; callback_data: string }[][] = []) {
    return this.bots.callTelegramApi(center, 'sendMessage', { chat_id: chat, text, parse_mode: 'HTML', reply_markup: buttons.length ? { inline_keyboard: buttons } : undefined });
  }

  private async draw(center: number, chat: number, t: Talk, text: string, buttons: { text: string; callback_data: string }[][] = []) {
    t.at = Date.now();
    if (t.card) {
      try {
        await this.bots.callTelegramApi(center, 'editMessageText', { chat_id: chat, message_id: t.card, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: buttons } });
        return;
      } catch (e: any) {
        if (/not modified/i.test(String(e?.message))) return;
      }
    }
    const r = await this.say(center, chat, text, buttons);
    t.card = r?.result?.message_id;
  }

  async start(center: number, chat: number, student: number) {
    const me = await this.survey.forStudent(center, student);
    this.talks.delete(this.key(center, chat));
    if (!me.enabled || !me.round) return this.say(center, chat, 'Ustozlarni baholash hozircha yoqilmagan.');
    if (!me.open) {
      const soon = new Date(me.round.starts_at).getTime() > Date.now();
      return this.say(center, chat, soon ? `So‘rovnoma hozir yopiq. Keyingisi ${dayText(new Date(me.round.starts_at))} da ochiladi.` : 'So‘rovnoma hozir yopiq.');
    }
    if (me.done) return this.say(center, chat, '✅ Siz bu oy ustozlaringizni baholab bo‘lgansiz. Rahmat!');
    if (!me.teachers.length) return this.say(center, chat, 'Guruhingizga hali ustoz biriktirilmagan.');
    if (this.talks.size > 5000) for (const [k, t] of this.talks) if (Date.now() - t.at > TTL) this.talks.delete(k);
    const t: Talk = {
      student, round: me.round.id, month: me.round.month, coins: me.coins,
      teachers: me.teachers, picks: new Map(), i: 0, asking: false, at: Date.now(),
    };
    this.talks.set(this.key(center, chat), t);
    return this.show(center, chat, t);
  }

  private show(center: number, chat: number, t: Talk) {
    if (t.i >= t.teachers.length) return this.summary(center, chat, t);
    const x = t.teachers[t.i];
    const p = t.picks.get(t.i);
    const last = t.i === t.teachers.length - 1;
    const head = t.teachers.length > 1 ? `${t.i + 1} / ${t.teachers.length}\n` : '';
    const who = `<b>${esc(x.name)}</b>\n${ROLE[x.role]}, ${esc(x.groups)}`;
    const id = `${t.round}:${t.i}`;
    const pick = [1, 2, 3, 4, 5].map((n) => ({ text: p?.stars === n ? `• ${n} ⭐️ •` : `${n} ⭐️`, callback_data: `sv:s:${id}:${n}` }));
    if (!p) {
      t.asking = false;
      return this.draw(center, chat, t, `${head}${who}\n\n${MONTHS[t.month - 1]} oyida darslari qanday bo‘ldi?\n🔒 Anonim: ismingiz hech kimga ko‘rinmaydi.`, [
        pick.slice(0, 3),
        pick.slice(3),
        ...(t.teachers.length > 1 ? [[{ text: 'Bu ustozni baholamayman', callback_data: `sv:x:${id}` }]] : []),
      ]);
    }
    t.asking = true;
    return this.draw(center, chat, t, `${head}${who}\n\n${stars(p.stars)} ${WORDS[p.stars]}\n\n✍️ Xohlasangiz, ustoz haqida fikringizni shu yerga yozing (${COMMENT_MAX} belgigacha, anonim).`, [
      pick.slice(0, 3),
      pick.slice(3),
      [{ text: last ? 'Izohsiz yakunlash' : 'Izohsiz davom etish', callback_data: `sv:n:${id}` }],
    ]);
  }

  private summary(center: number, chat: number, t: Talk) {
    t.asking = false;
    const again = [{ text: '🔄 Qaytadan', callback_data: `sv:re:${t.round}` }];
    if (!t.picks.size) return this.draw(center, chat, t, 'Hech bir ustozga yulduz bermadingiz.', [again]);
    const lines = t.teachers.map((x, i) => {
      const p = t.picks.get(i);
      return `<b>${esc(x.name)}</b>\n${p ? `${stars(p.stars)}${p.comment ? `\n<i>${esc(p.comment)}</i>` : ''}` : 'baholanmadi'}`;
    });
    return this.draw(center, chat, t, `Tekshirib oling. Yuborilgach, o‘zgartirib bo‘lmaydi.\n\n${lines.join('\n\n')}`, [[{ text: '✅ Yuborish', callback_data: `sv:ok:${t.round}` }], again]);
  }

  async onCallback(center: number, chat: number, student: number, data: string, messageId?: number) {
    const [, what, r, i, n] = data.split(':');
    const t = this.talk(center, chat);
    // An old invitation, another account, or the server restarted in the middle: begin again.
    if (what === 'go' || !t || t.student !== student || t.round !== Number(r) || (t.card && messageId && t.card !== messageId)) return this.start(center, chat, student);
    if (what === 're') return this.start(center, chat, student);
    if (what === 'ok') return this.send(center, chat, t);
    const k = Number(i);
    // A second tap on a button of the previous teacher.
    if (k !== t.i || !t.teachers[k]) return;
    if (what === 's') {
      const v = Number(n);
      if (v >= 1 && v <= 5) t.picks.set(k, { stars: v, comment: t.picks.get(k)?.comment ?? null });
      return this.show(center, chat, t);
    }
    if (what === 'x') t.picks.delete(k);
    t.i = k + 1;
    return this.show(center, chat, t);
  }

  async onText(center: number, chat: number, messageId: number, raw: unknown) {
    const t = this.talk(center, chat);
    if (!t) return;
    void this.bots.callTelegramApi(center, 'deleteMessage', { chat_id: chat, message_id: messageId }).catch(() => undefined);
    const p = t.picks.get(t.i);
    const comment = cleanComment(raw);
    if (!p || !comment) return this.say(center, chat, 'Fikringizni matn bilan yozing yoki yuqoridagi tugma bilan izohsiz davom eting.');
    p.comment = comment;
    t.i += 1;
    return this.show(center, chat, t);
  }

  private async send(center: number, chat: number, t: Talk) {
    if (t.busy) return;
    t.busy = true;
    try {
      const votes = [...t.picks].map(([i, p]) => ({ teacher_id: t.teachers[i].teacher_id, role: t.teachers[i].role, ...p }));
      const res = await this.survey.submit(center, t.student, t.round, votes, 'bot');
      this.talks.delete(this.key(center, chat));
      // The card is replaced, so the stars and words do not stay in the chat.
      await this.draw(center, chat, t, `✅ <b>Rahmat, qabul qilindi!</b>${res.coins ? `\n\n🪙 Hisobingizga ${res.coins} coin qo‘shildi.` : ''}`);
    } catch (e: any) {
      const status = e?.getStatus?.();
      if (!status) this.log.warn(`submit: ${e?.message || e}`);
      if (status) this.talks.delete(this.key(center, chat));
      await this.draw(center, chat, t, status ? esc(e.message) : 'Yuborib bo‘lmadi. Birozdan keyin qayta urinib ko‘ring.', status ? [] : [[{ text: '✅ Yuborish', callback_data: `sv:ok:${t.round}` }]]);
    } finally {
      t.busy = false;
    }
  }
}
