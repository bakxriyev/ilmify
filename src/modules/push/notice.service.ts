import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';

export type NoticeRole = 'student' | 'teacher' | 'parent';
export interface NoticeIn { id: number; title: string; text: string }

/** Notices to people of a center: saved in the app and on the site, and pushed to their phones (PushService). */
@Injectable()
export class NoticeService {
  private readonly log = new Logger('Notice');

  constructor(@InjectConnection() private readonly db: Sequelize) {}

  private model(): any {
    return Object.values(this.db.models).find((m: any) => String(m.getTableName?.()) === 'notifications');
  }

  /** Never throws: a notice that fails must not undo what it is about. */
  async send(role: NoticeRole, center: number, list: NoticeIn[], link: string) {
    const model = this.model();
    if (!model || !list.length) return;
    try {
      await model.bulkCreate(
        list.map((n) => ({
          user_id: n.id, role, ...(role === 'parent' ? {} : { [`${role}_id`]: n.id }), center_id: center,
          title: n.title.slice(0, 250), description: n.text, link, is_read: false, sender_type: 'system',
        })),
      );
    } catch (e: any) {
      this.log.warn(`${role} ${link}: ${e?.message || e}`);
    }
  }

  async admins(center: number, title: string, text: string, link: string) {
    try {
      await this.model()?.create({ role: 'admin', title: title.slice(0, 250), description: text, link, center_id: center, sender_type: 'system', is_read: false });
    } catch (e: any) {
      this.log.warn(`admins ${link}: ${e?.message || e}`);
    }
  }
}
