import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  OnModuleInit,
  Logger,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/sequelize";
import { Op, QueryTypes } from "sequelize";
import { ChatRoomModel, ChatRoomType } from "./entities/chat-room.entity";
import {
  ChatMessageModel,
  MessageType,
} from "./entities/chat-message.entity";
import { MessageStatusModel } from "./entities/message-status.entity";
import { GroupModel } from "../groups/model/group.entity";
import { GroupStudentModel } from "../group_student_model";
import { StudentModel } from "../students/model/student.entity";
import { TeacherModel } from "../teachers/model/teacher.model";
import { ParentStudentModel } from "../parents/entities/parent-student.entity";
import { ParentModel } from "../parents/entities/parent.entity";
import { REACTIONS } from "./dto/create-message.dto";

export interface Reaction {
  emoji: string;
  user_id: number;
  user_type: string;
  user_name: string;
  created_at?: string;
}

export interface Person {
  id: number;
  type: string;
  name: string;
  photo: string | null;
}

@Injectable()
export class ChatService implements OnModuleInit {
  private readonly logger = new Logger('ChatService');

  /**
   * Schema the chat needs beyond what `sync` creates. Every statement is idempotent,
   * so it is safe on each boot, in production (no sync) as well as in development.
   */
  async onModuleInit() {
    const sequelize = this.chatRoomModel.sequelize;
    if (!sequelize) return;
    const run = async (sql: string) => {
      try {
        await sequelize.query(sql);
      } catch (err: any) {
        this.logger.warn(`Chat schema: ${err.message}`);
      }
    };
    await run(`ALTER TABLE chat_rooms DROP CONSTRAINT IF EXISTS "chat_rooms_group_id_key" CASCADE`);
    await run(`ALTER TABLE chat_rooms DROP CONSTRAINT IF EXISTS "chat_rooms_group_id_type_key" CASCADE`);
    await run(`DROP INDEX IF EXISTS "chat_rooms_group_id_type"`);
    await run(`ALTER TYPE "enum_chat_rooms_type" ADD VALUE IF NOT EXISTS 'direct'`);
    await run(`ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS student_id BIGINT`);
    await run(`ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS teacher_id BIGINT`);
    await run(`CREATE UNIQUE INDEX IF NOT EXISTS chat_rooms_group_room_uniq ON chat_rooms (group_id, type) WHERE type <> 'direct'`);
    await run(`CREATE UNIQUE INDEX IF NOT EXISTS chat_rooms_direct_uniq ON chat_rooms (teacher_id, student_id) WHERE type = 'direct'`);
    await run(`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS reply_to_id BIGINT`);
    await run(`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ`);
    await run(`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS edit_history JSONB`);
    await run(`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`);
    await run(`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS deleted_by_id BIGINT`);
    await run(`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS deleted_by_type VARCHAR(16)`);
    await run(`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS deleted_by_name VARCHAR(255)`);
    await run(`ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS photo VARCHAR(255)`);
    await run(`ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS pinned_message_id BIGINT`);
    await run(`CREATE INDEX IF NOT EXISTS chat_messages_room_id_idx ON chat_messages (room_id, id)`);
    await run(`CREATE INDEX IF NOT EXISTS message_statuses_user_msg_idx ON message_statuses (message_id, user_id, user_type)`);
    await run(`CREATE TABLE IF NOT EXISTS chat_reactions (
      id BIGSERIAL PRIMARY KEY,
      message_id BIGINT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      room_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      user_type VARCHAR(16) NOT NULL,
      user_name VARCHAR(255) NOT NULL DEFAULT '',
      emoji VARCHAR(16) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (message_id, user_id, user_type)
    )`);
    await run(`CREATE TABLE IF NOT EXISTS chat_presence (
      user_id BIGINT NOT NULL,
      user_type VARCHAR(16) NOT NULL,
      last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, user_type)
    )`);
  }

  constructor(
    @InjectModel(ChatRoomModel)
    private chatRoomModel: typeof ChatRoomModel,

    @InjectModel(ChatMessageModel)
    private chatMessageModel: typeof ChatMessageModel,

    @InjectModel(MessageStatusModel)
    private messageStatusModel: typeof MessageStatusModel,

    @InjectModel(GroupModel)
    private groupModel: typeof GroupModel,

    @InjectModel(GroupStudentModel)
    private groupStudentModel: typeof GroupStudentModel,

    @InjectModel(StudentModel)
    private studentModel: typeof StudentModel,

    @InjectModel(TeacherModel)
    private teacherModel: typeof TeacherModel,

    @InjectModel(ParentStudentModel)
    private parentStudentModel: typeof ParentStudentModel,

    @InjectModel(ParentModel)
    private parentModel: typeof ParentModel,
  ) {}

  private sql<T = any>(query: string, replacements: Record<string, unknown>): Promise<T[]> {
    return this.chatRoomModel.sequelize!.query(query, { replacements, type: QueryTypes.SELECT }) as Promise<T[]>;
  }

  /* ------------------------------------------------------------ people */

  async person(userId: number, userType: string): Promise<Person> {
    const attributes = ["id", "first_name", "last_name", "photo"];
    let row: any = null;
    if (userType === "student") row = await this.studentModel.findByPk(userId, { attributes });
    else if (userType === "teacher") row = await this.teacherModel.findByPk(userId, { attributes });
    else if (userType === "parent") row = await this.parentModel.findByPk(userId, { attributes });
    if (!row) return { id: Number(userId), type: userType, name: userType === "admin" ? "Admin" : "", photo: null };
    return {
      id: Number(userId),
      type: userType,
      name: `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim(),
      photo: row.photo || null,
    };
  }

  async touchPresence(userId: number, userType: string) {
    try {
      await this.chatRoomModel.sequelize!.query(
        `INSERT INTO chat_presence (user_id, user_type, last_seen) VALUES (:id, :type, now())
         ON CONFLICT (user_id, user_type) DO UPDATE SET last_seen = EXCLUDED.last_seen`,
        { replacements: { id: userId, type: userType } },
      );
    } catch {}
  }

  /* ------------------------------------------------------------- rooms */

  async getOrCreateRoom(groupId: number, type: ChatRoomType = ChatRoomType.STUDENT): Promise<ChatRoomModel> {
    let room = await this.chatRoomModel.findOne({ where: { group_id: groupId, type } });
    if (!room) {
      try {
        room = await this.chatRoomModel.create({ group_id: groupId, type });
      } catch (err: any) {
        room = await this.chatRoomModel.findOne({ where: { group_id: groupId, type } });
        if (!room) throw err;
      }
    }
    return room;
  }

  async getOrCreateDirect(teacherId: number, studentId: number, groupId: number): Promise<ChatRoomModel> {
    const where = { type: ChatRoomType.DIRECT, teacher_id: teacherId, student_id: studentId };
    let room = await this.chatRoomModel.findOne({ where });
    if (!room) {
      try {
        room = await this.chatRoomModel.create({ ...where, group_id: groupId });
      } catch (err: any) {
        room = await this.chatRoomModel.findOne({ where });
        if (!room) throw err;
      }
    }
    return room;
  }

  /** Groups a student is in right now (not the ones they left). */
  private async activeGroupIds(studentId: number): Promise<number[]> {
    const rels = await this.groupStudentModel.findAll({
      where: { student_id: studentId, left_date: null },
      attributes: ["group_id"],
    });
    return [...new Set(rels.map((r) => Number(r.group_id)))];
  }

  private async teacherGroupIds(teacherId: number): Promise<number[]> {
    const groups = await this.groupModel.findAll({
      where: { [Op.or]: [{ teacher_id: teacherId }, { support_teacher_id: teacherId }] },
      attributes: ["id"],
    });
    return groups.map((g) => Number(g.id));
  }

  /**
   * The teachers a student can write to privately: each active group's support teacher,
   * or its main teacher when the group has no support teacher.
   */
  private async supportsOf(studentId: number) {
    const groupIds = await this.activeGroupIds(studentId);
    if (!groupIds.length) return [];
    const groups = await this.groupModel.findAll({
      where: { id: { [Op.in]: groupIds } },
      attributes: ["id", "name", "teacher_id", "support_teacher_id"],
    });
    const seen = new Map<number, { teacherId: number; groupId: number; support: boolean }>();
    for (const g of groups) {
      const teacherId = Number(g.support_teacher_id || g.teacher_id);
      if (!teacherId || seen.has(teacherId)) continue;
      seen.set(teacherId, { teacherId, groupId: Number(g.id), support: !!g.support_teacher_id });
    }
    return [...seen.values()];
  }

  async canAccessRoom(
    roomId: number,
    userId: number,
    userType: string,
  ): Promise<boolean> {
    const room = await this.chatRoomModel.findByPk(roomId);
    if (!room) return false;
    return this.canAccess(room, userId, userType);
  }

  private async canAccess(room: ChatRoomModel, userId: number, userType: string): Promise<boolean> {
    if (userType === "admin") return true;

    if (room.type === ChatRoomType.DIRECT) {
      if (userType === "teacher") return Number(room.teacher_id) === Number(userId);
      if (userType === "student") return Number(room.student_id) === Number(userId);
      return false;
    }

    if (userType === "teacher") {
      return (await this.teacherGroupIds(userId)).includes(Number(room.group_id));
    }

    if (userType === "student") {
      if (room.type !== ChatRoomType.STUDENT) return false;
      const rel = await this.groupStudentModel.findOne({
        where: { group_id: room.group_id, student_id: userId, left_date: null },
      });
      return !!rel;
    }

    if (userType === "parent") {
      if (room.type !== ChatRoomType.PARENT) return false;
      const rels = await this.parentStudentModel.findAll({
        where: { parent_id: userId },
      });
      for (const rel of rels) {
        const gs = await this.groupStudentModel.findOne({
          where: { student_id: rel.student_id, group_id: room.group_id },
        });
        if (gs) return true;
      }
      return false;
    }

    return false;
  }

  async assertAccess(roomId: number, userId: number, userType: string): Promise<ChatRoomModel> {
    const room = await this.chatRoomModel.findByPk(roomId);
    if (!room) throw new NotFoundException("Chat topilmadi");
    if (!(await this.canAccess(room, userId, userType))) throw new ForbiddenException("Ruxsat yoq");
    return room;
  }

  /**
   * The room's "staff": its group's main and support teachers (and admins). They moderate
   * (delete anyone's message, pin, set the photo) and still see deleted messages and edit history.
   * In a private chat, the teacher in it.
   */
  async canManage(room: ChatRoomModel, userId: number, userType: string): Promise<boolean> {
    if (userType === "admin") return true;
    if (userType !== "teacher") return false;
    if (room.type === ChatRoomType.DIRECT) return Number(room.teacher_id) === Number(userId);
    return (await this.teacherGroupIds(userId)).includes(Number(room.group_id));
  }

  private async centerLogos(groupIds: number[]): Promise<Map<number, string>> {
    if (!groupIds.length) return new Map();
    const rows = await this.sql<{ id: any; logo: string | null }>(
      `SELECT g.id, ec.logo FROM groups g LEFT JOIN education_centers ec ON ec.id = g.center_id WHERE g.id IN (:groupIds)`,
      { groupIds },
    ).catch(() => []);
    return new Map(rows.filter((r) => r.logo).map((r) => [Number(r.id), `uploads/centers/${r.logo}`]));
  }

  async getUserRooms(userId: number, userType: string, page = 1, limit = 20) {
    let groupIds: number[] = [];
    let roomType: ChatRoomType = ChatRoomType.STUDENT;

    if (userType === "admin") {
      const groups = await this.groupModel.findAll({ attributes: ["id"] });
      groupIds = groups.map((g) => g.id);
    } else if (userType === "teacher") {
      groupIds = await this.teacherGroupIds(userId);
    } else if (userType === "student") {
      groupIds = await this.activeGroupIds(userId);
    } else if (userType === "parent") {
      const rels = await this.parentStudentModel.findAll({
        where: { parent_id: userId },
      });
      for (const rel of rels) {
        const studentGroups = await this.groupStudentModel.findAll({
          where: { student_id: rel.student_id },
        });
        for (const sg of studentGroups) {
          if (!groupIds.includes(sg.group_id)) groupIds.push(sg.group_id);
        }
      }
      roomType = ChatRoomType.PARENT;
    }

    if (groupIds.length === 0)
      return { data: [], pagination: { total: 0, page, limit, totalPages: 0 } };

    for (const gid of groupIds) {
      await this.getOrCreateRoom(gid, roomType);
    }

    const offset = (page - 1) * limit;
    const { count, rows } = await this.chatRoomModel.findAndCountAll({
      where: { group_id: { [Op.in]: groupIds }, type: roomType },
      include: [
        {
          model: GroupModel,
          as: "group",
          include: [
            {
              model: TeacherModel,
              as: "mainTeacher",
              attributes: { exclude: ["password"] },
            },
            {
              model: TeacherModel,
              as: "supportTeacher",
              attributes: { exclude: ["password"] },
            },
          ],
        },
      ],
      limit,
      offset,
      order: [["updated_at", "DESC"]],
      distinct: true,
    });

    const roomsWithLastMessage = await Promise.all(
      rows.map(async (room) => {
        const lastMessage = await this.chatMessageModel.findOne({
          where: { room_id: room.id },
          order: [["created_at", "DESC"]],
        });
        return {
          ...room.toJSON(),
          last_message: lastMessage,
        };
      }),
    );

    return {
      data: roomsWithLastMessage,
      pagination: {
        total: count,
        page,
        limit,
        totalPages: Math.ceil(count / limit),
      },
    };
  }

  /**
   * Everything the mobile chat list shows in one call: the user's group rooms first,
   * then their private chats (a student always has one with their support teacher),
   * each with its last message and unread count.
   */
  async inbox(userId: number, userType: string) {
    let groupRooms: ChatRoomModel[] = [];
    let directRooms: ChatRoomModel[] = [];

    if (userType === "student") {
      const groupIds = await this.activeGroupIds(userId);
      for (const gid of groupIds) groupRooms.push(await this.getOrCreateRoom(gid, ChatRoomType.STUDENT));
      for (const s of await this.supportsOf(userId)) {
        await this.getOrCreateDirect(s.teacherId, userId, s.groupId);
      }
      directRooms = await this.chatRoomModel.findAll({ where: { type: ChatRoomType.DIRECT, student_id: userId } });
    } else if (userType === "teacher") {
      const groupIds = await this.teacherGroupIds(userId);
      for (const gid of groupIds) groupRooms.push(await this.getOrCreateRoom(gid, ChatRoomType.STUDENT));
      directRooms = await this.chatRoomModel.findAll({ where: { type: ChatRoomType.DIRECT, teacher_id: userId } });
    } else {
      throw new ForbiddenException("Ruxsat yoq");
    }

    const all = [...groupRooms, ...directRooms];
    if (!all.length) return { groups: [], directs: [] };
    const ids = all.map((r) => Number(r.id));

    const [lasts, unread, groups, logos] = await Promise.all([
      this.sql(
        `SELECT DISTINCT ON (room_id) * FROM chat_messages WHERE room_id IN (:ids) AND deleted_at IS NULL ORDER BY room_id, id DESC`,
        { ids },
      ),
      this.unreadByRoom(ids, userId, userType),
      this.groupModel.findAll({
        where: { id: { [Op.in]: [...new Set(all.map((r) => Number(r.group_id)))] } },
        attributes: ["id", "name", "teacher_id", "support_teacher_id"],
      }),
      this.centerLogos([...new Set(groupRooms.map((r) => Number(r.group_id)))]),
    ]);
    const lastBy = new Map(lasts.map((m: any) => [Number(m.room_id), m]));
    const groupBy = new Map(groups.map((g) => [Number(g.id), g]));

    const base = (r: ChatRoomModel) => {
      const g = groupBy.get(Number(r.group_id));
      return {
        id: Number(r.id),
        group_id: Number(r.group_id),
        group_name: g?.name ?? "",
        updated_at: r.updated_at,
        last_message: lastBy.get(Number(r.id)) ?? null,
        unread: unread.get(Number(r.id)) ?? 0,
      };
    };

    const groupsOut = groupRooms.map((r) => ({
      ...base(r),
      kind: "group" as const,
      title: groupBy.get(Number(r.group_id))?.name ?? "Guruh",
      photo: r.photo || null,
      center_logo: logos.get(Number(r.group_id)) ?? null,
    }));

    const directsOut: any[] = [];
    for (const r of directRooms) {
      const item = base(r);
      // A teacher sees only the private chats a student actually started (or they did).
      if (userType === "teacher" && !item.last_message) continue;
      const peer = userType === "student"
        ? await this.person(Number(r.teacher_id), "teacher")
        : await this.person(Number(r.student_id), "student");
      const g = groupBy.get(Number(r.group_id));
      const peerRole = userType === "student"
        ? (g && Number(g.support_teacher_id) === Number(r.teacher_id) ? "support_teacher" : "main_teacher")
        : "student";
      directsOut.push({ ...item, kind: "direct" as const, title: peer.name || "Ustoz", peer: { ...peer, role: peerRole } });
    }

    const newest = (a: any, b: any) =>
      String(b.last_message?.created_at ? new Date(b.last_message.created_at).toISOString() : "").localeCompare(
        String(a.last_message?.created_at ? new Date(a.last_message.created_at).toISOString() : ""),
      );
    groupsOut.sort(newest);
    // The support teacher's chat stays first: it is the one a student should find without looking.
    const supportFirst = (x: any) => (x.peer?.role === "support_teacher" ? 0 : 1);
    directsOut.sort((a, b) => supportFirst(a) - supportFirst(b) || newest(a, b));
    return { groups: groupsOut, directs: directsOut };
  }

  /** Student → their support teacher (or a given teacher of theirs); teacher → a student of theirs. */
  async openDirect(userId: number, userType: string, peerId?: number) {
    if (userType === "student") {
      const supports = await this.supportsOf(userId);
      let target = supports[0];
      if (peerId) {
        const groupIds = await this.activeGroupIds(userId);
        const group = await this.groupModel.findOne({
          where: {
            id: { [Op.in]: groupIds.length ? groupIds : [0] },
            [Op.or]: [{ teacher_id: peerId }, { support_teacher_id: peerId }],
          },
        });
        if (!group) throw new ForbiddenException("Bu o'qituvchiga yozib bo'lmaydi");
        target = { teacherId: Number(peerId), groupId: Number(group.id), support: false };
      }
      if (!target) throw new NotFoundException("Guruhingizda o'qituvchi topilmadi");
      return this.getOrCreateDirect(target.teacherId, userId, target.groupId);
    }
    if (userType === "teacher") {
      if (!peerId) throw new BadRequestException("peer_id kerak");
      const groupIds = await this.teacherGroupIds(userId);
      const rel = await this.groupStudentModel.findOne({
        where: { student_id: peerId, group_id: { [Op.in]: groupIds.length ? groupIds : [0] }, left_date: null },
      });
      if (!rel) throw new ForbiddenException("Bu o'quvchi guruhingizda emas");
      return this.getOrCreateDirect(userId, peerId, Number(rel.group_id));
    }
    throw new ForbiddenException("Ruxsat yoq");
  }

  /* ---------------------------------------------------------- messages */

  /** Adds the quoted message, reactions and how many people have read it. */
  async decorate<T extends { id: any; reply_to_id?: any }>(rows: T[], staff = false): Promise<any[]> {
    if (!rows.length) return [];
    const ids = rows.map((m) => Number(m.id));
    const replyIds = [...new Set(rows.map((m) => m.reply_to_id).filter(Boolean).map(Number))];
    const [replies, reactions, reads] = await Promise.all([
      replyIds.length
        ? this.sql(
            `SELECT id, sender_id, sender_type, sender_name, message_type, text, file_url, file_name, deleted_at FROM chat_messages WHERE id IN (:replyIds)`,
            { replyIds },
          )
        : Promise.resolve([]),
      this.sql<Reaction & { message_id: any }>(
        `SELECT message_id, emoji, user_id, user_type, user_name, created_at FROM chat_reactions WHERE message_id IN (:ids) ORDER BY created_at`,
        { ids },
      ),
      this.sql<{ message_id: any; n: number }>(
        `SELECT message_id, count(*)::int AS n FROM message_statuses WHERE message_id IN (:ids) AND is_read = true GROUP BY message_id`,
        { ids },
      ),
    ]);
    const replyBy = new Map(replies.map((r: any) => [Number(r.id), r]));
    const reactBy = new Map<number, Reaction[]>();
    for (const r of reactions) {
      const k = Number(r.message_id);
      const list = reactBy.get(k) ?? [];
      list.push({ emoji: r.emoji, user_id: Number(r.user_id), user_type: r.user_type, user_name: r.user_name, created_at: (r as any).created_at });
      reactBy.set(k, list);
    }
    const readBy = new Map(reads.map((r) => [Number(r.message_id), Number(r.n)]));
    return rows.map((m: any) => {
      const plain = typeof m.toJSON === "function" ? m.toJSON() : { ...m };
      let quote: any = plain.reply_to_id ? replyBy.get(Number(plain.reply_to_id)) ?? null : null;
      // Students never get the text of a deleted message, not even inside a quote.
      if (quote?.deleted_at && !staff) {
        quote = { id: quote.id, sender_id: quote.sender_id, sender_type: quote.sender_type, sender_name: quote.sender_name, message_type: "text", text: null, file_url: null, file_name: null, deleted: true };
      } else if (quote?.deleted_at) quote = { ...quote, deleted: true };
      if (!staff) delete plain.edit_history;
      return {
        ...plain,
        reply_to: quote,
        reactions: reactBy.get(Number(plain.id)) ?? [],
        read_count: readBy.get(Number(plain.id)) ?? 0,
      };
    });
  }

  async getMessages(
    roomId: number,
    userId: number,
    userType: string,
    page = 1,
    limit = 50,
    beforeMessageId?: number,
  ) {
    const room = await this.assertAccess(roomId, userId, userType);
    const staff = await this.canManage(room, userId, userType);

    const where: any = { room_id: roomId };
    if (!staff) where.deleted_at = null;
    if (beforeMessageId) {
      where.id = { [Op.lt]: beforeMessageId };
    }

    const offset = (page - 1) * limit;
    const { count, rows } = await this.chatMessageModel.findAndCountAll({
      where,
      limit,
      offset,
      order: [["created_at", "DESC"], ["id", "DESC"]],
    });

    return {
      data: await this.decorate(rows.reverse(), staff),
      pagination: {
        total: count,
        page,
        limit,
        totalPages: Math.ceil(count / limit),
      },
    };
  }

  async createMessage(data: {
    roomId: number;
    senderId: number;
    senderType: string;
    senderName?: string;
    text?: string;
    messageType?: string;
    fileUrl?: string;
    fileName?: string;
    fileSize?: number;
    replyToId?: number;
  }) {
    let senderName = data.senderName || "";
    let senderPhoto = "";
    if (data.senderType === "admin") {
      senderName = senderName || "Admin";
    } else {
      const p = await this.person(data.senderId, data.senderType);
      if (p.name) senderName = p.name;
      senderPhoto = p.photo || "";
    }

    let replyToId: number | null = null;
    if (data.replyToId) {
      const parent = await this.chatMessageModel.findByPk(data.replyToId, { attributes: ["id", "room_id", "deleted_at"] });
      if (parent && !parent.deleted_at && Number(parent.room_id) === Number(data.roomId)) replyToId = Number(parent.id);
    }

    const message = await this.chatMessageModel.create({
      room_id: data.roomId,
      sender_id: data.senderId,
      sender_type: data.senderType,
      sender_name: senderName,
      sender_photo: senderPhoto,
      message_type: data.messageType || MessageType.TEXT,
      text: data.text || null,
      file_url: data.fileUrl || null,
      file_name: data.fileName || null,
      file_size: data.fileSize || null,
      reply_to_id: replyToId,
    });

    await this.chatRoomModel.update(
      { updated_at: new Date() },
      { where: { id: data.roomId } },
    );

    const [decorated] = await this.decorate([message]);
    return decorated;
  }

  /** Marks everything up to `lastMessageId` as read, in one statement. Returns how many rows it added. */
  async markAsRead(
    roomId: number,
    userId: number,
    userType: string,
    lastMessageId: number,
  ): Promise<number> {
    // message_statuses.user_type only knows teacher/student/admin.
    if (!["teacher", "student", "admin"].includes(userType)) return 0;
    const [, meta]: any = await this.chatRoomModel.sequelize!.query(
      `INSERT INTO message_statuses (message_id, user_id, user_type, is_read, read_at)
       SELECT m.id, :uid, :utype, true, now()
         FROM chat_messages m
        WHERE m.room_id = :room
          AND m.id <= :last
          AND NOT (m.sender_id = :uid AND m.sender_type::text = :utype)
          AND NOT EXISTS (
            SELECT 1 FROM message_statuses s
             WHERE s.message_id = m.id AND s.user_id = :uid AND s.user_type::text = :utype
          )`,
      { replacements: { uid: userId, utype: userType, room: roomId, last: lastMessageId } },
    );
    return Number(meta?.rowCount ?? meta ?? 0) || 0;
  }

  private async unreadByRoom(roomIds: number[], userId: number, userType: string): Promise<Map<number, number>> {
    if (!roomIds.length) return new Map();
    const rows = await this.sql<{ room_id: any; n: number }>(
      `SELECT m.room_id, count(*)::int AS n
         FROM chat_messages m
        WHERE m.room_id IN (:roomIds)
          AND m.deleted_at IS NULL
          AND NOT (m.sender_id = :uid AND m.sender_type::text = :utype)
          AND NOT EXISTS (
            SELECT 1 FROM message_statuses s
             WHERE s.message_id = m.id AND s.user_id = :uid AND s.user_type::text = :utype
          )
        GROUP BY m.room_id`,
      { roomIds, uid: userId, utype: userType },
    );
    return new Map(rows.map((r) => [Number(r.room_id), Number(r.n)]));
  }

  async getUnreadCount(roomId: number, userId: number, userType: string) {
    return (await this.unreadByRoom([roomId], userId, userType)).get(Number(roomId)) ?? 0;
  }

  /** Who has seen a message and when: its sender and the group's teachers may ask. */
  async getReads(messageId: number, userId: number, userType: string) {
    const msg = await this.chatMessageModel.findByPk(messageId);
    if (!msg) throw new NotFoundException("Xabar topilmadi");
    const room = await this.assertAccess(Number(msg.room_id), userId, userType);
    const mine = Number(msg.sender_id) === Number(userId) && msg.sender_type === userType;
    if (!mine && !(await this.canManage(room, userId, userType))) {
      throw new ForbiddenException("Faqat o'z xabaringizni ko'ra olasiz");
    }
    const rows = await this.sql<{ user_id: any; user_type: string; read_at: string }>(
      `SELECT user_id, user_type::text AS user_type, read_at FROM message_statuses
        WHERE message_id = :id AND is_read = true ORDER BY read_at DESC`,
      { id: messageId },
    );
    return Promise.all(
      rows.map(async (r) => {
        const p = await this.person(Number(r.user_id), r.user_type);
        return { user_id: p.id, user_type: p.type, name: p.name, photo: p.photo, read_at: r.read_at };
      }),
    );
  }

  /** One reaction per person per message, like Telegram: the same emoji again takes it back. */
  async react(messageId: number, userId: number, userType: string, emoji: string) {
    if (!REACTIONS.includes(emoji)) throw new BadRequestException("Bunday reaksiya yo'q");
    const msg = await this.chatMessageModel.findByPk(messageId);
    if (!msg) throw new NotFoundException("Xabar topilmadi");
    const roomId = Number(msg.room_id);
    await this.assertAccess(roomId, userId, userType);
    if (msg.deleted_at) throw new BadRequestException("Xabar o'chirilgan");

    const existing = await this.sql<{ emoji: string }>(
      `SELECT emoji FROM chat_reactions WHERE message_id = :m AND user_id = :u AND user_type = :t`,
      { m: messageId, u: userId, t: userType },
    );
    const seq = this.chatRoomModel.sequelize!;
    if (existing[0]?.emoji === emoji) {
      await seq.query(`DELETE FROM chat_reactions WHERE message_id = :m AND user_id = :u AND user_type = :t`, {
        replacements: { m: messageId, u: userId, t: userType },
      });
    } else {
      const me = await this.person(userId, userType);
      await seq.query(
        `INSERT INTO chat_reactions (message_id, room_id, user_id, user_type, user_name, emoji)
         VALUES (:m, :r, :u, :t, :n, :e)
         ON CONFLICT (message_id, user_id, user_type)
         DO UPDATE SET emoji = EXCLUDED.emoji, user_name = EXCLUDED.user_name, created_at = now()`,
        { replacements: { m: messageId, r: roomId, u: userId, t: userType, n: me.name, e: emoji } },
      );
    }
    const [decorated] = await this.decorate([msg]);
    return { roomId, messageId: Number(messageId), reactions: decorated.reactions as Reaction[] };
  }

  /* ------------------------------------------------- edit, delete, pin */

  /** Only the sender edits, and only text (or a photo's caption). Earlier versions are kept for the teachers. */
  async editMessage(messageId: number, userId: number, userType: string, text: string) {
    const msg = await this.chatMessageModel.findByPk(messageId);
    if (!msg || msg.deleted_at) throw new NotFoundException("Xabar topilmadi");
    await this.assertAccess(Number(msg.room_id), userId, userType);
    if (!(Number(msg.sender_id) === Number(userId) && msg.sender_type === userType)) {
      throw new ForbiddenException("Faqat o'z xabaringizni o'zgartira olasiz");
    }
    if (msg.message_type === MessageType.FILE) throw new BadRequestException("Faylni o'zgartirib bo'lmaydi");
    const next = text.trim();
    if (!next) throw new BadRequestException("Matn bo'sh");
    if (next === (msg.text ?? "")) return (await this.decorate([msg]))[0];
    const history = [...(msg.edit_history ?? []), { text: msg.text, at: new Date((msg.edited_at ?? msg.created_at) as any).toISOString() }];
    await msg.update({ text: next, edited_at: new Date(), edit_history: history });
    return (await this.decorate([msg]))[0];
  }

  async editHistory(messageId: number, userId: number, userType: string) {
    const msg = await this.chatMessageModel.findByPk(messageId);
    if (!msg) throw new NotFoundException("Xabar topilmadi");
    const room = await this.assertAccess(Number(msg.room_id), userId, userType);
    if (!(await this.canManage(room, userId, userType))) throw new ForbiddenException("Ruxsat yoq");
    return [...(msg.edit_history ?? []), { text: msg.text, at: new Date((msg.edited_at ?? msg.created_at) as any).toISOString(), current: true }];
  }

  /**
   * Soft delete: the sender, or the group's teachers, may delete. Students stop seeing it;
   * the main and support teachers still see it, marked with who deleted it and when.
   */
  async deleteMessage(messageId: number, userId: number, userType: string) {
    const msg = await this.chatMessageModel.findByPk(messageId);
    if (!msg || msg.deleted_at) throw new NotFoundException("Xabar topilmadi");
    const room = await this.assertAccess(Number(msg.room_id), userId, userType);
    const mine = Number(msg.sender_id) === Number(userId) && msg.sender_type === userType;
    if (!mine && !(await this.canManage(room, userId, userType))) {
      throw new ForbiddenException("Faqat o'z xabaringizni o'chira olasiz");
    }
    const by = await this.person(userId, userType);
    await msg.update({ deleted_at: new Date(), deleted_by_id: userId, deleted_by_type: userType, deleted_by_name: by.name || "Admin" });
    let unpinned = false;
    if (Number(room.pinned_message_id) === Number(msg.id)) {
      await room.update({ pinned_message_id: null });
      unpinned = true;
    }
    return {
      roomId: Number(room.id),
      messageId: Number(msg.id),
      deleted_at: msg.deleted_at,
      deleted_by_name: msg.deleted_by_name,
      deleted_by_type: userType,
      unpinned,
    };
  }

  private async quote(messageId: number | null | undefined) {
    if (!messageId) return null;
    const m = await this.chatMessageModel.findByPk(messageId, {
      attributes: ["id", "sender_id", "sender_type", "sender_name", "message_type", "text", "file_url", "file_name", "deleted_at"],
    });
    return m && !m.deleted_at ? m.toJSON() : null;
  }

  /** Group rooms: the teachers pin. Private chats: either side. */
  async pin(roomId: number, userId: number, userType: string, messageId: number | null) {
    const room = await this.assertAccess(roomId, userId, userType);
    if (room.type !== ChatRoomType.DIRECT && !(await this.canManage(room, userId, userType))) {
      throw new ForbiddenException("Faqat ustoz mahkamlay oladi");
    }
    if (messageId) {
      const m = await this.chatMessageModel.findByPk(messageId, { attributes: ["id", "room_id", "deleted_at"] });
      if (!m || m.deleted_at || Number(m.room_id) !== Number(roomId)) throw new NotFoundException("Xabar topilmadi");
    }
    await room.update({ pinned_message_id: messageId || null });
    return { roomId: Number(roomId), pinned: await this.quote(messageId) };
  }

  /** What the chat screen needs about its room: photo, pinned message, the viewer's rights. */
  async roomInfo(roomId: number, userId: number, userType: string) {
    const room = await this.assertAccess(roomId, userId, userType);
    const staff = await this.canManage(room, userId, userType);
    const group = await this.groupModel.findByPk(room.group_id, { attributes: ["id", "name"] });
    const logos = await this.centerLogos([Number(room.group_id)]);
    const members = room.type === ChatRoomType.DIRECT ? 2 : (await this.getRoomMembers(roomId)).length;
    return {
      id: Number(room.id),
      kind: room.type === ChatRoomType.DIRECT ? "direct" : "group",
      group_id: Number(room.group_id),
      title: group?.name ?? "Guruh",
      photo: room.photo || null,
      center_logo: logos.get(Number(room.group_id)) ?? null,
      pinned: await this.quote(room.pinned_message_id),
      member_count: members,
      can_manage: staff,
      can_pin: staff || room.type === ChatRoomType.DIRECT,
    };
  }

  async setPhoto(roomId: number, userId: number, userType: string, path: string | null) {
    const room = await this.assertAccess(roomId, userId, userType);
    if (room.type === ChatRoomType.DIRECT) throw new BadRequestException("Shaxsiy chatga rasm qo'yilmaydi");
    if (!(await this.canManage(room, userId, userType))) throw new ForbiddenException("Faqat ustoz rasm qo'ya oladi");
    await room.update({ photo: path });
    const logos = await this.centerLogos([Number(room.group_id)]);
    return { roomId: Number(roomId), photo: path, center_logo: logos.get(Number(room.group_id)) ?? null };
  }

  /** Photos or files sent in the room, newest first. */
  async media(roomId: number, userId: number, userType: string, type: "image" | "file") {
    await this.assertAccess(roomId, userId, userType);
    return this.sql(
      `SELECT id, sender_id, sender_type, sender_name, message_type, text, file_url, file_name, file_size, created_at
         FROM chat_messages
        WHERE room_id = :roomId AND message_type = :type AND deleted_at IS NULL
        ORDER BY id DESC LIMIT 300`,
      { roomId, type },
    );
  }

  /* ----------------------------------------------------------- members */

  async getRoomMembers(roomId: number) {
    const room = await this.chatRoomModel.findByPk(roomId);
    if (!room) return [];

    const members: any[] = [];

    if (room.type === ChatRoomType.DIRECT) {
      const t = await this.person(Number(room.teacher_id), "teacher");
      const s = await this.person(Number(room.student_id), "student");
      const group = await this.groupModel.findByPk(room.group_id, { attributes: ["id", "support_teacher_id"] });
      members.push({
        userId: t.id,
        userType: "teacher",
        userName: t.name,
        userPhoto: t.photo,
        role: group && Number(group.support_teacher_id) === t.id ? "support_teacher" : "main_teacher",
      });
      members.push({ userId: s.id, userType: "student", userName: s.name, userPhoto: s.photo, role: "student" });
      return this.withLastSeen(members);
    }

    const groupId = room.group_id;
    const group = await this.groupModel.findByPk(groupId, {
      include: [
        {
          model: TeacherModel,
          as: "mainTeacher",
          attributes: { exclude: ["password"] },
        },
        {
          model: TeacherModel,
          as: "supportTeacher",
          attributes: { exclude: ["password"] },
        },
      ],
    });
    if (!group) return [];

    if (group.mainTeacher) {
      members.push({
        userId: group.mainTeacher.id,
        userType: "teacher",
        userName: `${group.mainTeacher.first_name} ${group.mainTeacher.last_name}`,
        userPhoto: group.mainTeacher.photo,
        role: "main_teacher",
      });
    }

    if (group.supportTeacher && group.supportTeacher.id !== group.teacher_id) {
      members.push({
        userId: group.supportTeacher.id,
        userType: "teacher",
        userName: `${group.supportTeacher.first_name} ${group.supportTeacher.last_name}`,
        userPhoto: group.supportTeacher.photo,
        role: "support_teacher",
      });
    }

    if (room.type === ChatRoomType.PARENT) {
      const parentRels = await this.parentStudentModel.findAll({
        include: [{
          model: StudentModel,
          as: 'student',
          required: true,
          include: [{
            model: GroupStudentModel,
            as: 'group_students',
            where: { group_id: groupId },
          }],
        }],
      });
      for (const rel of parentRels) {
        const parent = await this.parentModel.findByPk(rel.parent_id);
        if (parent) {
          members.push({
            userId: parent.id,
            userType: "parent",
            userName: `${parent.first_name} ${parent.last_name}`,
            userPhoto: parent.photo,
            role: "parent",
          });
        }
      }
    } else {
      // Students who left the group are no longer in its chat.
      const groupStudents = await this.groupStudentModel.findAll({
        where: { group_id: groupId, left_date: null },
        include: [{ model: StudentModel, as: "student", attributes: ["id", "first_name", "last_name", "photo"] }],
      });
      for (const gs of groupStudents) {
        if (gs.student) {
          members.push({
            userId: gs.student.id,
            userType: "student",
            userName: `${gs.student.first_name} ${gs.student.last_name}`,
            userPhoto: gs.student.photo,
            role: "student",
          });
        }
      }
    }

    return this.withLastSeen(members);
  }

  private async withLastSeen(members: any[]) {
    if (!members.length) return members;
    const rows = await this.sql<{ user_id: any; user_type: string; last_seen: string }>(
      `SELECT user_id, user_type, last_seen FROM chat_presence
        WHERE (user_id, user_type) IN (${members.map((_, i) => `(:id${i}, :t${i})`).join(", ")})`,
      Object.fromEntries(members.flatMap((m, i) => [[`id${i}`, m.userId], [`t${i}`, m.userType]])),
    ).catch(() => []);
    const by = new Map<string, string>(rows.map((r: any) => [`${r.user_type}-${Number(r.user_id)}`, r.last_seen] as [string, string]));
    return members.map((m) => ({ ...m, lastSeen: by.get(`${m.userType}-${Number(m.userId)}`) ?? null }));
  }

  /* ------------------------------------------------------------- files */

  async uploadFile(
    roomId: number,
    userId: number,
    userType: string,
    file: Express.Multer.File,
    text?: string,
    replyToId?: number,
  ) {
    await this.assertAccess(roomId, userId, userType);
    if (!file) throw new BadRequestException("Fayl topilmadi");

    const isImage = file.mimetype.startsWith("image/");
    const messageType = isImage ? MessageType.IMAGE : MessageType.FILE;

    return this.createMessage({
      roomId,
      senderId: userId,
      senderType: userType,
      text: text || null,
      messageType,
      fileUrl: file.path || `uploads/chat/${file.filename}`,
      fileName: file.originalname,
      fileSize: file.size,
      replyToId,
    });
  }

  async getRoomById(roomId: number) {
    const room = await this.chatRoomModel.findByPk(roomId, {
      include: [
        {
          model: GroupModel,
          as: "group",
          include: [
            {
              model: TeacherModel,
              as: "mainTeacher",
              attributes: { exclude: ["password"] },
            },
            {
              model: TeacherModel,
              as: "supportTeacher",
              attributes: { exclude: ["password"] },
            },
          ],
        },
      ],
    });
    if (!room) throw new NotFoundException("Chat topilmadi");
    return room;
  }
}
