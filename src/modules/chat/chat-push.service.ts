import { Injectable, Logger } from "@nestjs/common";
import { PushService } from "../push/push.service";
import { ChatRoomModel, ChatRoomType } from "./entities/chat-room.entity";
import { InjectModel } from "@nestjs/sequelize";
import { GroupModel } from "../groups/model/group.entity";

interface Person { userId: number; userType: string }
interface Burst { role: string; id: number; room: number; title: string; text: string; count: number; timer: NodeJS.Timeout }

/** After one notification, further messages of a chat are gathered this long into the next. */
const GATHER = 15_000;

/**
 * Phone notifications for chat messages. The first message of a burst comes at once; the rest of a
 * lively conversation arrives as one "5 ta yangi xabar", not as five sounds.
 */
@Injectable()
export class ChatPushService {
  private readonly log = new Logger("ChatPush");
  private readonly bursts = new Map<string, Burst>();

  constructor(
    private readonly push: PushService,
    @InjectModel(ChatRoomModel) private readonly rooms: typeof ChatRoomModel,
    @InjectModel(GroupModel) private readonly groups: typeof GroupModel,
  ) {}

  /** `reading` tells who has this chat open right now: they see the message anyway. */
  async message(roomId: number, m: any, members: Person[], reading: (p: Person) => boolean) {
    try {
      const from = `${m?.sender_type}-${m?.sender_id}`;
      // The parents' app has no chats, so there is nothing for them to open.
      const to = members.filter((p) => (p.userType === "student" || p.userType === "teacher") && `${p.userType}-${p.userId}` !== from && !reading(p));
      if (!to.length) return;
      const room = await this.rooms.findByPk(roomId, { attributes: ["id", "type", "group_id"] });
      if (!room) return;
      const direct = room.type === ChatRoomType.DIRECT;
      const group = direct ? null : await this.groups.findByPk(room.group_id, { attributes: ["id", "name"] });
      const sender = String(m?.sender_name || "").trim() || "Ilmify";
      const body = this.body(m);
      const title = direct ? sender : `${group?.name || "Guruh"}${room.type === ChatRoomType.PARENT ? " (ota-onalar)" : ""}`;
      const text = direct ? body : `${sender}: ${body}`;
      const now: Person[] = [];
      for (const p of to) {
        const key = `${p.userType}-${p.userId}-${roomId}`;
        const b = this.bursts.get(key);
        if (b) {
          b.count++;
          b.text = text;
          continue;
        }
        now.push(p);
        this.open(key, { role: p.userType, id: Number(p.userId), room: Number(roomId), title, text, count: 0 }, reading);
      }
      this.send(now.map((p) => ({ role: p.userType, id: Number(p.userId), room: Number(roomId), title, text })));
    } catch (e: any) {
      this.log.warn(`room ${roomId}: ${e?.message || e}`);
    }
  }

  /** They opened the chat: what was gathered for them is no longer news. */
  seen(roomId: number, userId: number, userType: string) {
    const b = this.bursts.get(`${userType}-${userId}-${roomId}`);
    if (b) b.count = 0;
  }

  private open(key: string, b: Omit<Burst, "timer">, reading: (p: Person) => boolean) {
    const timer = setTimeout(() => {
      const cur = this.bursts.get(key);
      this.bursts.delete(key);
      if (!cur?.count || reading({ userId: cur.id, userType: cur.role })) return;
      this.send([{ ...cur, text: cur.count > 1 ? `${cur.count} ta yangi xabar. ${cur.text}` : cur.text }]);
      this.open(key, { ...cur, count: 0 }, reading);
    }, GATHER);
    timer.unref?.();
    this.bursts.set(key, { ...b, timer });
  }

  private send(list: { role: string; id: number; room: number; title: string; text: string }[]) {
    this.push.direct(list.map((x) => ({ role: x.role, user_id: x.id, title: x.title, description: x.text, link: `/chat/${x.room}` })));
  }

  private body(m: any): string {
    const text = String(m?.text || "").replace(/\s+/g, " ").trim();
    if (m?.message_type === "image") return text ? `📷 ${text}` : "📷 Rasm";
    if (m?.message_type && m.message_type !== "text") return `📎 ${text || m?.file_name || "Fayl"}`;
    return (text || "Yangi xabar").slice(0, 200);
  }
}
