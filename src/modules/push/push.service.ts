import { BadRequestException, Injectable, Logger, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { SqlService, text } from '../../common/sql-service';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS push_tokens (
  token VARCHAR(200) PRIMARY KEY,
  role VARCHAR(10) NOT NULL,
  user_id BIGINT NOT NULL,
  center_id BIGINT NOT NULL,
  platform VARCHAR(10),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS push_tokens_user ON push_tokens (role, user_id);
`;

const TOKEN = /^Expo(nent)?PushToken\[[\w-]{10,150}\]$/;
const EXPO_URL = 'https://exp.host/--/api/v2/push/send';

/**
 * Phone notifications for the store apps, through Expo's push service (it passes them to Google
 * and Apple). Every notice saved in "notifications" for one person is also pushed to their phones.
 */
@Injectable()
export class PushService extends SqlService implements OnModuleInit, OnApplicationBootstrap {
  private readonly log = new Logger('Push');

  constructor(@InjectConnection() db: Sequelize) {
    super(db);
  }

  async onModuleInit() {
    try {
      await this.db.query(SCHEMA);
    } catch (e: any) {
      this.log.error(`Push schema failed: ${e?.message || e}`);
    }
  }

  onApplicationBootstrap() {
    const model: any = Object.values(this.db.models).find((m: any) => String(m.getTableName?.()) === 'notifications');
    model?.addHook('afterCreate', 'phonePush', (n: any) => {
      this.queue([n]);
    });
    model?.addHook('afterBulkCreate', 'phonePush', (list: any[]) => {
      this.queue(list);
    });
  }

  async register(req: any, body: any) {
    const { kind, id, centerId } = this.who(req);
    if (!['student', 'teacher', 'parent'].includes(kind) || !centerId) throw new BadRequestException('Hisob topilmadi');
    const token = text(body?.token, 200);
    if (!TOKEN.test(token)) throw new BadRequestException('Token noto‘g‘ri');
    // A phone belongs to whoever signed in on it last.
    await this.exec(
      `INSERT INTO push_tokens (token, role, user_id, center_id, platform) VALUES (:token, :role, :id, :c, :pf)
       ON CONFLICT (token) DO UPDATE SET role = EXCLUDED.role, user_id = EXCLUDED.user_id, center_id = EXCLUDED.center_id,
         platform = EXCLUDED.platform, updated_at = NOW()`,
      { token, role: kind, id, c: centerId, pf: text(body?.platform, 10) || null },
    );
    return { ok: true };
  }

  async unregister(req: any, body: any) {
    const { kind, id } = this.who(req);
    await this.exec(`DELETE FROM push_tokens WHERE token = :token AND role = :role AND user_id = :id`, {
      token: text(body?.token, 200), role: kind, id,
    });
    return { ok: true };
  }

  /** A phone notification only, with nothing kept in the notices list (chat messages have their own unread badge). */
  direct(items: { role: string; user_id: number; title: string; description: string; link: string }[]) {
    this.queue(items);
  }

  /** Fire and forget: a push that fails must never fail what created the notice. */
  private queue(list: any[]) {
    const items = list
      .map((n) => (n?.get ? n.get({ plain: true }) : n))
      .filter((n) => n?.user_id && ['student', 'teacher', 'parent'].includes(n.role));
    if (items.length) setImmediate(() => this.deliver(items).catch((e) => this.log.warn(`push: ${e?.message || e}`)));
  }

  private async deliver(items: any[]) {
    const messages: any[] = [];
    for (const role of ['student', 'teacher', 'parent']) {
      const mine = items.filter((n) => n.role === role);
      if (!mine.length) continue;
      const tokens = await this.q<{ token: string; user_id: string }>(
        `SELECT token, user_id FROM push_tokens WHERE role = :role AND user_id IN (:ids)`,
        { role, ids: [...new Set(mine.map((n) => Number(n.user_id)))] },
      );
      for (const n of mine) {
        for (const t of tokens) {
          if (Number(t.user_id) !== Number(n.user_id)) continue;
          messages.push({
            to: t.token,
            title: String(n.title || 'Ilmify').slice(0, 120),
            body: String(n.description || '').slice(0, 300),
            sound: 'ilmify_notify.wav',
            channelId: 'ilmify',
            priority: 'high',
            data: { id: n.id, link: n.link || null },
          });
        }
      }
    }
    for (let i = 0; i < messages.length; i += 100) {
      const batch = messages.slice(i, i + 100);
      const res = await fetch(EXPO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(15_000),
      });
      const data: any = await res.json().catch(() => null);
      if (!res.ok) {
        this.log.warn(`push: Expo ${res.status}`);
        continue;
      }
      // The app was removed from that phone: forget the token.
      const dead = (data?.data || []).map((r: any, k: number) => (r?.details?.error === 'DeviceNotRegistered' ? batch[k]?.to : null)).filter(Boolean);
      if (dead.length) await this.exec(`DELETE FROM push_tokens WHERE token IN (:dead)`, { dead });
    }
  }
}
