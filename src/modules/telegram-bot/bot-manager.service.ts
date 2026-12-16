import { Injectable, Logger } from '@nestjs/common';
import { setDefaultResultOrder } from 'dns';

// The server has no IPv6 route: Node's fetch would try api.telegram.org's IPv6 address first and
// time out ("fetch failed"). IPv4 first makes every Telegram call (fetch and axios) go through.
setDefaultResultOrder('ipv4first');
import { InjectModel } from '@nestjs/sequelize';
import { TelegramBotModel } from './entities/telegram-bot.entity';
import { TelegramMessageModel } from './entities/telegram-message.entity';

@Injectable()
export class BotManagerService {
  private readonly logger = new Logger(BotManagerService.name);
  private botTokens: Map<number, string> = new Map();

  constructor(
    @InjectModel(TelegramBotModel)
    private botModel: typeof TelegramBotModel,
    @InjectModel(TelegramMessageModel)
    private messageModel: typeof TelegramMessageModel,
  ) {
    this.loadTokens();
  }

  private async loadTokens() {
    const bots = await this.botModel.findAll({ where: { is_active: true } });
    for (const bot of bots) {
      this.botTokens.set(bot.center_id, bot.bot_token);
    }
    if (bots.length > 0) {
      this.logger.log(`Loaded ${bots.length} bot tokens for sending`);
    }
  }

  async startBot(centerId: number, token: string): Promise<void> {
    this.botTokens.set(centerId, token);
    this.logger.log(`Bot token saved for center ${centerId}`);
  }

  async stopBot(centerId: number): Promise<void> {
    this.botTokens.delete(centerId);
    this.logger.log(`Bot stopped for center ${centerId}`);
  }

  async isRunning(centerId: number): Promise<boolean> {
    return this.botTokens.has(centerId);
  }

  async sendToChat(centerId: number, chatId: number, text: string, markup?: any, sender?: string): Promise<boolean> {
    return !!(await this.send(centerId, chatId, text, markup, sender));
  }

  /**
   * Sends an HTML message and keeps it in the chat history (so the admin's chat view shows the
   * bot's side too). Returns Telegram's message, or null when it could not be delivered.
   */
  async send(centerId: number, chatId: number, text: string, markup?: any, sender?: string): Promise<any | null> {
    try {
      const r = await this.callTelegramApi(centerId, 'sendMessage', {
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...(markup ? { reply_markup: markup } : {}),
      });
      await this.record(centerId, chatId, { text, tg_message_id: r?.result?.message_id, sender });
      return r?.result ?? {};
    } catch (err: any) {
      this.logger.error(`Send error to ${chatId} for center ${centerId}: ${err.message}`);
      return null;
    }
  }

  /** A file (e.g. a PDF result card) with a caption. */
  async sendDocument(centerId: number, chatId: number, file: Buffer, filename: string, caption?: string, sender?: string): Promise<boolean> {
    try {
      const token = await this.tokenOf(centerId);
      const form = new FormData();
      form.append('chat_id', String(chatId));
      if (caption) {
        form.append('caption', caption);
        form.append('parse_mode', 'HTML');
      }
      form.append('document', new Blob([new Uint8Array(file)], { type: 'application/pdf' }), filename);
      const res = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: 'POST', body: form, signal: AbortSignal.timeout(30000) });
      const data: any = await res.json();
      if (!res.ok || !data?.ok) throw new Error(data?.description || res.statusText);
      await this.record(centerId, chatId, {
        text: caption || '',
        type: 'document',
        file_id: data.result?.document?.file_id,
        file_name: filename,
        tg_message_id: data.result?.message_id,
        sender,
      });
      return true;
    } catch (err: any) {
      this.logger.error(`sendDocument to ${chatId} for center ${centerId}: ${err.message}`);
      return false;
    }
  }

  /** Writes one outgoing message to the history. */
  private async record(centerId: number, chatId: number, m: { text?: string; type?: string; file_id?: string; file_name?: string; tg_message_id?: number; sender?: string }) {
    try {
      const row: any = await this.messageModel.create({
        center_id: centerId,
        chat_id: chatId,
        from_bot: true,
        text: m.text ?? '',
        message_type: m.type || 'text',
      });
      if (m.file_id || m.file_name || m.tg_message_id || m.sender) {
        await this.messageModel.sequelize!.query(
          `UPDATE telegram_messages SET file_id = :f, file_name = :n, tg_message_id = :t, sender_name = :s WHERE id = :id`,
          { replacements: { f: m.file_id ?? null, n: m.file_name ?? null, t: m.tg_message_id ?? null, s: m.sender ?? null, id: row.id } },
        );
      }
      await this.messageModel.sequelize!.query(
        `UPDATE telegram_chats SET last_message_at = NOW() WHERE center_id = :c AND chat_id = :chat`,
        { replacements: { c: centerId, chat: chatId } },
      );
    } catch (e: any) {
      this.logger.warn(`record ${chatId}: ${e?.message || e}`);
    }
  }

  private async tokenOf(centerId: number): Promise<string> {
    if (!this.botTokens.get(centerId)) {
      const bot = await this.botModel.findOne({ where: { center_id: centerId, is_active: true } });
      if (!bot || !bot.bot_token) throw new Error(`Bot not configured for center ${centerId}`);
      this.botTokens.set(centerId, bot.bot_token);
    }
    return this.botTokens.get(centerId)!;
  }

  /** Raw bytes of a file a user sent (photos, documents), for the admin's chat view. */
  async downloadFile(centerId: number, fileId: string): Promise<{ data: Buffer; type: string; name: string }> {
    const f = await this.callTelegramApi(centerId, 'getFile', { file_id: fileId });
    const path = f?.result?.file_path;
    if (!path) throw new Error('Fayl topilmadi');
    const token = await this.tokenOf(centerId);
    const res = await fetch(`https://api.telegram.org/file/bot${token}/${path}`, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error('Faylni yuklab boʻlmadi');
    const ext = (path.split('.').pop() || '').toLowerCase();
    const type =
      { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf', mp4: 'video/mp4', oga: 'audio/ogg', ogg: 'audio/ogg', mp3: 'audio/mpeg' }[ext] ||
      'application/octet-stream';
    return { data: Buffer.from(await res.arrayBuffer()), type, name: path.split('/').pop() || 'file' };
  }

  async callTelegramApi(centerId: number, method: string, params: any): Promise<any> {
    const t = await this.tokenOf(centerId);
    const url = `https://api.telegram.org/bot${t}/${method}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`Telegram API error: ${data.description || res.statusText}`);
    return data;
  }

  /** A call with a token that is not saved yet (checking a token before connecting it). */
  static async call(token: string, method: string, params: any = {}): Promise<any> {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(10000),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) throw new Error(data?.description || `Telegram ${res.status}`);
    return data.result;
  }
}
