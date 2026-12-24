import { jwtSecret } from '../../config/secrets';
import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  ConnectedSocket,
  MessageBody,
} from "@nestjs/websockets";
import { Server, Socket } from "socket.io";
import * as jwt from "jsonwebtoken";
import { ChatPushService } from "./chat-push.service";
import { ChatService } from "./chat.service";
import { CreateMessageDto } from "./dto/create-message.dto";
import { Logger } from "@nestjs/common";

interface OnlineUser {
  userId: number;
  userType: "teacher" | "student" | "admin";
  userName: string;
  userPhoto: string;
  socketIds: Set<string>;
}

@WebSocketGateway({
  cors: { origin: "*", credentials: true },
  namespace: "/chat",
})
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  private onlineUsers = new Map<string, OnlineUser>();
  private logger = new Logger("ChatGateway");

  constructor(
    private chatService: ChatService,
    private chatPush: ChatPushService,
  ) {}

  private getUserKey(userType: string, userId: number): string {
    return `${userType}-${userId}`;
  }

  private verifyToken(token: string): any {
    const secrets = [
      jwtSecret(),
    ].filter(Boolean);

    for (const secret of secrets) {
      try {
        return jwt.verify(token, secret);
      } catch {}
    }
    return null;
  }

  async handleConnection(client: Socket) {
    try {
      const token =
        client.handshake.auth?.token ||
        (client.handshake.query?.token as string);

      if (!token) {
        client.emit("error", { message: "Token topilmadi" });
        client.disconnect();
        return;
      }

      const payload = this.verifyToken(token);
      if (!payload) {
        client.emit("error", { message: "Token yaroqsiz" });
        client.disconnect();
        return;
      }

      const userId = payload.sub || payload.id;
      const userType = payload.type || "student";
      const userKey = this.getUserKey(userType, userId);

      (client as any).user = {
        userId,
        userType,
        userName: payload.name || "",
        userPhoto: payload.photo || "",
      };

      let existing = this.onlineUsers.get(userKey);
      if (!existing) {
        existing = {
          userId,
          userType,
          userName: payload.name || "",
          userPhoto: payload.photo || "",
          socketIds: new Set(),
        };
        this.onlineUsers.set(userKey, existing);
      }
      existing.socketIds.add(client.id);

      client.join(`user-${userKey}`);

      // Tokens carry no names: look the person up once, for typing and presence events.
      if (!existing.userName) {
        const p = await this.chatService.person(userId, userType).catch(() => null);
        if (p) {
          existing.userName = p.name;
          existing.userPhoto = p.photo || "";
        }
      }
      (client as any).user.userName = existing.userName;
      (client as any).user.userPhoto = existing.userPhoto;
      this.chatService.touchPresence(userId, userType);

      this.server.emit("user_online", {
        userId,
        userType,
        userName: existing.userName,
        userPhoto: existing.userPhoto,
        onlineAt: new Date(),
      });

      this.logger.log(`Connected: ${userType}/${userId} (${client.id})`);
    } catch {
      client.emit("error", { message: "Token yaroqsiz" });
      client.disconnect();
    }
  }

  handleDisconnect(client: Socket) {
    const user = (client as any).user;
    if (!user) return;

    const userKey = this.getUserKey(user.userType, user.userId);
    const existing = this.onlineUsers.get(userKey);

    if (existing) {
      existing.socketIds.delete(client.id);
      if (existing.socketIds.size === 0) {
        this.onlineUsers.delete(userKey);
        this.chatService.touchPresence(user.userId, user.userType);
        this.server.emit("user_offline", {
          userId: user.userId,
          userType: user.userType,
          offlineAt: new Date(),
        });
        this.logger.log(`Disconnected: ${user.userType}/${user.userId}`);
      }
    }
  }

  @SubscribeMessage("join_room")
  async handleJoinRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { roomId: number },
  ) {
    const user = (client as any).user;
    if (!user) return;

    const canAccess = await this.chatService.canAccessRoom(
      data.roomId,
      user.userId,
      user.userType,
    );

    if (!canAccess) {
      client.emit("error", { message: "Bu chatga kirish ruxsati yoq" });
      return;
    }

    client.join(`room-${data.roomId}`);
    client.emit("room_joined", { roomId: data.roomId });

    const members = await this.chatService.getRoomMembers(data.roomId);
    client.emit("room_users", { roomId: data.roomId, members });

    const onlineMembers = members.map((m: any) => {
      const key = this.getUserKey(m.userType, m.userId);
      const online = this.onlineUsers.get(key);
      return {
        userId: m.userId,
        userType: m.userType,
        userName: m.userName,
        userPhoto: m.userPhoto,
        role: m.role,
        isOnline: !!online,
        lastSeen: online ? null : m.lastSeen ?? null,
      };
    });

    client.emit("room_users_online", {
      roomId: data.roomId,
      members: onlineMembers,
    });
  }

  @SubscribeMessage("leave_room")
  handleLeaveRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { roomId: number },
  ) {
    client.leave(`room-${data.roomId}`);
  }

  @SubscribeMessage("send_message")
  async handleSendMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { roomId: number; reply_to_id?: number } & CreateMessageDto,
  ) {
    const user = (client as any).user;
    if (!user) return;

    const canAccess = await this.chatService.canAccessRoom(
      data.roomId,
      user.userId,
      user.userType,
    );
    if (!canAccess) {
      client.emit("error", { message: "Ruxsat yoq" });
      return;
    }

    const message = await this.chatService.createMessage({
      roomId: data.roomId,
      senderId: user.userId,
      senderType: user.userType,
      text: data.text,
      messageType: data.message_type || "text",
      replyToId: data.reply_to_id ? Number(data.reply_to_id) : undefined,
    });

    this.emitMessage(data.roomId, message);
    return message;
  }

  @SubscribeMessage("typing")
  handleTyping(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { roomId: number; isTyping: boolean },
  ) {
    const user = (client as any).user;
    if (!user) return;

    client.to(`room-${data.roomId}`).emit("typing", {
      roomId: data.roomId,
      userId: user.userId,
      userType: user.userType,
      userName: user.userName,
      isTyping: data.isTyping,
    });
  }

  @SubscribeMessage("mark_read")
  async handleMarkRead(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { roomId: number; lastMessageId: number },
  ) {
    const user = (client as any).user;
    if (!user) return;

    if (!(await this.chatService.canAccessRoom(data.roomId, user.userId, user.userType))) return;
    const added = await this.chatService.markAsRead(
      data.roomId,
      user.userId,
      user.userType,
      data.lastMessageId,
    );
    this.emitRead(data.roomId, user.userId, user.userType, data.lastMessageId, added);
  }

  /* ---------- broadcasts shared with the REST controller ---------- */

  /** A new message reaches the open room and the unread badges of everyone in it. */
  emitMessage(roomId: number, message: any) {
    this.server?.to(`room-${roomId}`).emit("new_message", message);
    void this.notifyMembers(roomId).then((members) => this.chatPush.message(Number(roomId), message, members, (p) => this.isReading(roomId, p.userType, p.userId)));
  }

  /** Whether one of this person's screens has the room open. */
  private isReading(roomId: number, userType: string, userId: number): boolean {
    const mine = this.onlineUsers.get(this.getUserKey(userType, userId))?.socketIds;
    const open: Set<string> | undefined = (this.server as any)?.adapter?.rooms?.get(`room-${roomId}`);
    return !!mine && !!open && [...mine].some((id) => open.has(id));
  }

  /** Every member's chat list and badge refresh, wherever they are in the app. */
  async notifyMembers(roomId: number): Promise<any[]> {
    try {
      const members = await this.chatService.getRoomMembers(roomId);
      for (const m of members) {
        this.server?.to(`user-${this.getUserKey(m.userType, m.userId)}`).emit("inbox_changed", { roomId });
      }
      return members;
    } catch {
      return [];
    }
  }

  emitUpdated(roomId: number, message: any) {
    this.server?.to(`room-${roomId}`).emit("message_updated", message);
    this.notifyMembers(roomId);
  }

  emitDeleted(payload: { roomId: number; messageId: number; deleted_at: any; deleted_by_name: string; unpinned?: boolean }) {
    this.server?.to(`room-${payload.roomId}`).emit("message_deleted", payload);
    if (payload.unpinned) this.server?.to(`room-${payload.roomId}`).emit("room_updated", { roomId: payload.roomId, pinned: null });
    this.notifyMembers(payload.roomId);
  }

  emitRoom(roomId: number, patch: Record<string, unknown>) {
    this.server?.to(`room-${roomId}`).emit("room_updated", { roomId, ...patch });
    this.notifyMembers(roomId);
  }

  emitRead(roomId: number, userId: number, userType: string, lastMessageId: number, added = 1) {
    this.chatPush.seen(Number(roomId), Number(userId), userType);
    if (added > 0) {
      const online = this.onlineUsers.get(this.getUserKey(userType, userId));
      this.server?.to(`room-${roomId}`).emit("message_read", {
        roomId,
        userId,
        userType,
        userName: online?.userName ?? "",
        lastMessageId,
        readAt: new Date(),
      });
    }
    this.server?.to(`user-${this.getUserKey(userType, userId)}`).emit("inbox_changed", { roomId });
  }

  emitReaction(payload: { roomId: number; messageId: number; reactions: any[] }) {
    this.server?.to(`room-${payload.roomId}`).emit("reaction_updated", payload);
  }

  isOnline(userType: string, userId: number): boolean {
    return this.onlineUsers.has(this.getUserKey(userType, userId));
  }

  @SubscribeMessage("get_online_users")
  handleGetOnlineUsers(@ConnectedSocket() client: Socket) {
    const users = Array.from(this.onlineUsers.values()).map((u) => ({
      userId: u.userId,
      userType: u.userType,
      userName: u.userName,
      userPhoto: u.userPhoto,
    }));

    client.emit("online_users", users);
  }

  getOnlineUserIds(): Map<string, OnlineUser> {
    return this.onlineUsers;
  }
}
