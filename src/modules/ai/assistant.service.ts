import { HttpException, HttpStatus, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { AssistantTools, ToolCtx } from './assistant.tools';
import { localDateStr } from '../../common/time';

/**
 * Admin assistant on Claude. The model only chooses which of our read-only,
 * center-scoped tools to call; every number in an answer comes from those tools.
 *
 * Token budget:
 *  - tools + the fixed instructions form a cached prefix (cache_control on the
 *    last fixed system block), so repeat questions pay ~10% for that part;
 *  - the conversation is re-cached automatically (top-level cache_control);
 *  - effort "low", short answers, at most 8 prior turns of plain text, at most
 *    6 tool rounds per question, compact tool results.
 */

export interface ChatTurn { role: 'user' | 'assistant'; content: string }
export interface AssistantCtx extends ToolCtx { adminName?: string; centerName?: string }

const MODEL = process.env.AI_MODEL || 'claude-opus-5-5';
const MAX_ROUNDS = 6;
const MAX_HISTORY_TURNS = 8;
const DAILY_LIMIT = Number(process.env.AI_DAILY_LIMIT_PER_CENTER || 300);

const INSTRUCTIONS = `You are the built-in assistant of Ilmify Edu, the management panel of a private education center (o'quv markazi) in Uzbekistan. You help the center's owner and admins understand their center: students, groups, attendance, payments, debts, leads and teachers.

How to work:
- Answer in the user's language; default to Uzbek (Latin script).
- Get every fact and number from the tools. Never estimate or invent figures, names or dates. If no tool covers the question, say so plainly and point to the panel page that does (e.g. "To'lovlar → Bugungi to'lovlar").
- Call several tools at once when the question needs it. If a name matches several students, list them and ask which one.
- You can only read. You cannot create, change, delete or send anything; when asked to, explain where in the panel the admin can do it.
- All data is already limited to the user's own center. Never discuss other centers.
- Be brief and concrete: lead with the answer, then the few figures that matter. Use short bullet lists or a small markdown table for lists of people. Money as "1 250 000 so'm". Dates as "26-noyabr".
- If a tool returns an error about permissions, tell the user this section is closed for their account.`;

@Injectable()
export class AssistantService {
  private readonly log = new Logger('Assistant');
  private client: Anthropic | null = null;
  private usage = new Map<string, { day: string; count: number }>();

  constructor(private readonly tools: AssistantTools) {}

  // The key is read from process.env when the server starts: restart after changing it.
  private api(): Anthropic {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new ServiceUnavailableException(
        "AI yordamchi hali ulanmagan: serverda ANTHROPIC_API_KEY sozlanmagan.",
      );
    }
    return (this.client ??= new Anthropic({ timeout: 60_000, maxRetries: 2 }));
  }

  private checkLimit(ctx: AssistantCtx) {
    const key = String(ctx.centerId ?? 'super');
    const day = localDateStr();
    const u = this.usage.get(key);
    const count = u && u.day === day ? u.count : 0;
    if (count >= DAILY_LIMIT) {
      throw new HttpException(`Bugungi AI limiti tugadi (${DAILY_LIMIT} ta savol). Ertaga qayta urinib ko'ring.`, HttpStatus.TOO_MANY_REQUESTS);
    }
    this.usage.set(key, { day, count: count + 1 });
  }

  async chat(message: string, history: ChatTurn[], ctx: AssistantCtx) {
    const question = String(message || '').trim().slice(0, 2000);
    if (!question) throw new HttpException('Savol bo\'sh', HttpStatus.BAD_REQUEST);
    const client = this.api();
    this.checkLimit(ctx);

    // Fixed part first (cached), then today's context, which changes daily.
    const system: Anthropic.Beta.BetaTextBlockParam[] = [
      { type: 'text', text: INSTRUCTIONS, cache_control: { type: 'ephemeral' } },
      {
        type: 'text',
        text: `Today is ${localDateStr()} (Asia/Tashkent). Center: ${ctx.centerName || (ctx.centerId ? `#${ctx.centerId}` : 'all centers (super admin)')}. User: ${ctx.adminName || 'admin'}, role ${ctx.role || 'admin'}.`,
      },
    ];

    const messages: Anthropic.Beta.BetaMessageParam[] = [
      ...sanitizeHistory(history),
      { role: 'user', content: question },
    ];

    const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, rounds: 0 };
    const t0 = Date.now();

    for (let round = 0; round < MAX_ROUNDS; round++) {
      let res: Anthropic.Beta.BetaMessage;
      try {
        res = await client.beta.messages.create({
          model: MODEL,
          max_tokens: 2048,
          system,
          tools: this.tools.definitions(),
          messages,
          cache_control: { type: 'ephemeral' },
          output_config: { effort: 'low' },
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
        });
      } catch (err) {
        throw this.mapError(err);
      }

      totals.rounds++;
      totals.input += res.usage.input_tokens || 0;
      totals.output += res.usage.output_tokens || 0;
      totals.cacheRead += res.usage.cache_read_input_tokens || 0;
      totals.cacheWrite += res.usage.cache_creation_input_tokens || 0;

      if (res.stop_reason === 'refusal') {
        return this.finish("Kechirasiz, bu so'rovga javob bera olmayman. Savolni boshqacha bering.", totals, t0, ctx);
      }

      // Thinking and other blocks go back unchanged within this question's loop.
      messages.push({ role: 'assistant', content: res.content });

      if (res.stop_reason === 'pause_turn') continue;

      const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
      if (res.stop_reason !== 'tool_use' || calls.length === 0) {
        const text = res.content
          .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
          .map((b) => b.text)
          .join('\n')
          .trim();
        const note = res.stop_reason === 'max_tokens' ? "\n\n_(Javob qisqartirildi: savolni aniqroq bering.)_" : '';
        return this.finish((text || "Javob topilmadi. Savolni boshqacha bering.") + note, totals, t0, ctx);
      }

      // Run every requested tool (in parallel) and answer them all in one user turn.
      const results = await Promise.all(
        calls.map(async (c): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
          try {
            const out = await this.tools.run(c.name, c.input, ctx);
            const json = JSON.stringify(out);
            return {
              type: 'tool_result',
              tool_use_id: c.id,
              content: json.length > 12_000 ? json.slice(0, 12_000) + '…(truncated)' : json,
              is_error: !!(out && typeof out === 'object' && 'error' in (out as any)),
            };
          } catch (e: any) {
            this.log.warn(`tool ${c.name} failed: ${e?.message}`);
            return { type: 'tool_result', tool_use_id: c.id, content: `Tool error: ${e?.message || 'unknown'}`, is_error: true };
          }
        }),
      );
      messages.push({ role: 'user', content: results });
    }

    return this.finish("Savol juda murakkab bo'lib chiqdi. Uni bir nechta qisqaroq savolga bo'lib bering.", totals, t0, ctx);
  }

  private finish(text: string, totals: any, t0: number, ctx: AssistantCtx) {
    this.log.log(
      `center=${ctx.centerId ?? 'all'} model=${MODEL} rounds=${totals.rounds} in=${totals.input} out=${totals.output} cache_read=${totals.cacheRead} cache_write=${totals.cacheWrite} ms=${Date.now() - t0}`,
    );
    return {
      message: text,
      type: 'text',
      usage: { input_tokens: totals.input, output_tokens: totals.output, cache_read_tokens: totals.cacheRead, rounds: totals.rounds },
    };
  }

  private mapError(err: unknown): HttpException {
    if (err instanceof Anthropic.AuthenticationError) {
      return new ServiceUnavailableException("AI kaliti noto'g'ri yoki o'chirilgan (ANTHROPIC_API_KEY).");
    }
    if (err instanceof Anthropic.RateLimitError) {
      return new HttpException("AI hozir band. Bir daqiqadan keyin qayta urinib ko'ring.", HttpStatus.TOO_MANY_REQUESTS);
    }
    if (err instanceof Anthropic.BadRequestError) {
      this.log.error(`Claude 400: ${err.message}`);
      // The API reports an empty prepaid balance as a 400 with only this wording to tell it apart.
      if (/credit balance/i.test(err.message)) {
        return new ServiceUnavailableException(
          "AI yordamchi vaqtincha ishlamayapti: Anthropic hisobida kredit tugagan. Markaz egasi console.anthropic.com → Plans & Billing bo'limida balansni to'ldirishi kerak.",
        );
      }
      return new HttpException("AI so'rovida xatolik. Savolni qisqaroq qilib qayta yuboring.", HttpStatus.BAD_GATEWAY);
    }
    if (err instanceof Anthropic.APIConnectionError) {
      return new HttpException("AI xizmatiga ulanib bo'lmadi. Internetni tekshiring.", HttpStatus.BAD_GATEWAY);
    }
    if (err instanceof Anthropic.APIError) {
      this.log.error(`Claude ${err.status}: ${err.message}`);
      return new HttpException("AI xizmatida vaqtinchalik nosozlik. Keyinroq urinib ko'ring.", HttpStatus.BAD_GATEWAY);
    }
    this.log.error(`Assistant error: ${(err as any)?.message}`);
    return new HttpException('AI yordamchida kutilmagan xatolik', HttpStatus.INTERNAL_SERVER_ERROR);
  }
}

/** Only plain text from the client, alternating roles, newest turns, starting with the user. */
function sanitizeHistory(history: unknown): Anthropic.Beta.BetaMessageParam[] {
  if (!Array.isArray(history)) return [];
  const turns = history
    .filter((t: any) => t && (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string' && t.content.trim())
    .map((t: any) => ({ role: t.role as 'user' | 'assistant', content: String(t.content).slice(0, 2000) }))
    .slice(-MAX_HISTORY_TURNS * 2);
  const out: Anthropic.Beta.BetaMessageParam[] = [];
  for (const t of turns) {
    if (out.length === 0 && t.role !== 'user') continue;
    const last = out[out.length - 1];
    if (last && last.role === t.role) last.content = `${last.content}\n${t.content}`;
    else out.push({ ...t });
  }
  if (out.length && out[out.length - 1].role === 'user') out.pop(); // the new question follows
  return out;
}
