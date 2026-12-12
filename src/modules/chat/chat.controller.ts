import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Patch,
  Post,
  Body,
  Param,
  Query,
  UseInterceptors,
  UploadedFile,
  Req,
  UseGuards,
  ParseIntPipe,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { diskStorage } from "multer";
import { extname } from "path";
import {
  ApiTags,
  ApiOperation,
  ApiConsumes,
  ApiBearerAuth,
} from "@nestjs/swagger";
import { ChatService } from "./chat.service";
import {
  CreateMessageDto,
  UploadFileDto,
  MarkReadDto,
  ReactDto,
  DirectDto,
  EditMessageDto,
  PinDto,
} from "./dto/create-message.dto";
import { MessageQueryDto, RoomQueryDto } from "./dto/message-query.dto";
import { ChatAuthGuard } from "./chat-auth.guard";
import { ChatGateway } from "./chat.gateway";
import { v4 as uuid } from "uuid";
import { existsSync, mkdirSync } from "fs";

const chatStorage = diskStorage({
  destination: (req, file, cb) => {
    const folder = "uploads/chat";
    if (!existsSync(folder)) mkdirSync(folder, { recursive: true });
    cb(null, folder);
  },
  filename: (req, file, cb) => {
    const unique = uuid();
    cb(null, `${unique}${extname(file.originalname)}`);
  },
});

const roomPhotoStorage = diskStorage({
  destination: (req, file, cb) => {
    const folder = "uploads/chat/rooms";
    if (!existsSync(folder)) mkdirSync(folder, { recursive: true });
    cb(null, folder);
  },
  filename: (req, file, cb) => cb(null, `${uuid()}${extname(file.originalname) || ".jpg"}`),
});

const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const MAX_FILE_SIZE = 20 * 1024 * 1024;

const chatFileFilter = (req: any, file: Express.Multer.File, cb: (error: Error | null, accept: boolean) => void) => {
  if (file.mimetype.startsWith("image/")) {
    cb(null, true);
  } else {
    cb(null, true);
  }
};

@ApiTags("Chat")
@ApiBearerAuth()
@UseGuards(ChatAuthGuard)
@Controller("chat")
export class ChatController {
  constructor(
    private chatService: ChatService,
    private gateway: ChatGateway,
  ) {}

  /** Messages sent over HTTP (mobile apps, uploads) reach open chats live too. */
  private broadcast(roomId: number, message: any) {
    try {
      this.gateway.emitMessage(roomId, message);
    } catch {}
    return message;
  }

  private who(req: any): { userId: number; userType: string } {
    return { userId: Number(req.user.id || req.user.sub), userType: req.user.type || "student" };
  }

  @Get("inbox")
  @ApiOperation({ summary: "Mobil: guruh chatlari, keyin shaxsiy chatlar (o'qilmaganlar soni bilan)" })
  async inbox(@Req() req: any) {
    const { userId, userType } = this.who(req);
    return this.chatService.inbox(userId, userType);
  }

  @Post("direct")
  @ApiOperation({ summary: "Shaxsiy chatni ochish (o'quvchi: support o'qituvchi bilan)" })
  async direct(@Req() req: any, @Body() dto: DirectDto) {
    const { userId, userType } = this.who(req);
    const room = await this.chatService.openDirect(userId, userType, dto.peer_id);
    return { id: Number(room.id), group_id: Number(room.group_id) };
  }

  @Patch("messages/:id")
  @ApiOperation({ summary: "Xabarni o'zgartirish (faqat yuborgan odam)" })
  async edit(@Req() req: any, @Param("id", ParseIntPipe) id: number, @Body() dto: EditMessageDto) {
    const { userId, userType } = this.who(req);
    const message = await this.chatService.editMessage(id, userId, userType, dto.text);
    this.gateway.emitUpdated(Number(message.room_id), message);
    return message;
  }

  @Delete("messages/:id")
  @ApiOperation({ summary: "Xabarni o'chirish (yuborgan odam yoki guruh ustozlari)" })
  async remove(@Req() req: any, @Param("id", ParseIntPipe) id: number) {
    const { userId, userType } = this.who(req);
    const result = await this.chatService.deleteMessage(id, userId, userType);
    this.gateway.emitDeleted(result);
    return result;
  }

  @Get("messages/:id/history")
  @ApiOperation({ summary: "Tahrir tarixi (guruh ustozlari)" })
  async history(@Req() req: any, @Param("id", ParseIntPipe) id: number) {
    const { userId, userType } = this.who(req);
    return this.chatService.editHistory(id, userId, userType);
  }

  @Get("rooms/:id/info")
  @ApiOperation({ summary: "Chat haqida: rasm, mahkamlangan xabar, huquqlar" })
  async info(@Req() req: any, @Param("id", ParseIntPipe) id: number) {
    const { userId, userType } = this.who(req);
    return this.chatService.roomInfo(id, userId, userType);
  }

  @Post("rooms/:id/pin")
  @ApiOperation({ summary: "Xabarni mahkamlash yoki olib tashlash" })
  async pin(@Req() req: any, @Param("id", ParseIntPipe) id: number, @Body() dto: PinDto) {
    const { userId, userType } = this.who(req);
    const result = await this.chatService.pin(id, userId, userType, dto.message_id ?? null);
    this.gateway.emitRoom(id, { pinned: result.pinned });
    return result;
  }

  @Post("rooms/:id/photo")
  @ApiOperation({ summary: "Guruh rasmini qo'yish (ustoz)" })
  @ApiConsumes("multipart/form-data")
  @UseInterceptors(
    FileInterceptor("file", {
      storage: roomPhotoStorage,
      limits: { fileSize: 5 * 1024 * 1024 },
      fileFilter: (req: any, file: Express.Multer.File, cb: (e: Error | null, ok: boolean) => void) =>
        file.mimetype.startsWith("image/") ? cb(null, true) : cb(new BadRequestException("Faqat rasm yuklash mumkin"), false),
    }),
  )
  async setPhoto(@Req() req: any, @Param("id", ParseIntPipe) id: number, @UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException("Rasm topilmadi");
    const { userId, userType } = this.who(req);
    const result = await this.chatService.setPhoto(id, userId, userType, `uploads/chat/rooms/${file.filename}`);
    this.gateway.emitRoom(id, { photo: result.photo });
    return result;
  }

  @Delete("rooms/:id/photo")
  @ApiOperation({ summary: "Guruh rasmini olib tashlash (markaz logosiga qaytadi)" })
  async clearPhoto(@Req() req: any, @Param("id", ParseIntPipe) id: number) {
    const { userId, userType } = this.who(req);
    const result = await this.chatService.setPhoto(id, userId, userType, null);
    this.gateway.emitRoom(id, { photo: null });
    return result;
  }

  @Get("rooms/:id/media")
  @ApiOperation({ summary: "Chatdagi rasmlar yoki fayllar" })
  async media(@Req() req: any, @Param("id", ParseIntPipe) id: number, @Query("type") type?: string) {
    const { userId, userType } = this.who(req);
    return this.chatService.media(id, userId, userType, type === "file" ? "file" : "image");
  }

  @Get("messages/:id/reads")
  @ApiOperation({ summary: "Xabarni kim va qachon ko'rgan" })
  async reads(@Req() req: any, @Param("id", ParseIntPipe) id: number) {
    const { userId, userType } = this.who(req);
    return this.chatService.getReads(id, userId, userType);
  }

  @Post("messages/:id/react")
  @ApiOperation({ summary: "Reaksiya qo'yish / olib tashlash" })
  async react(@Req() req: any, @Param("id", ParseIntPipe) id: number, @Body() dto: ReactDto) {
    const { userId, userType } = this.who(req);
    const result = await this.chatService.react(id, userId, userType, dto.emoji);
    this.gateway.emitReaction(result);
    return result;
  }

  @Get("rooms")
  @ApiOperation({ summary: "Foydalanuvchining chat xonalari ro'yxati" })
  async getRooms(@Req() req: any, @Query() query: RoomQueryDto) {
    const userId = req.user.id || req.user.sub;
    const userType = req.user.type || "student";
    return this.chatService.getUserRooms(
      userId,
      userType,
      query.page,
      query.limit,
    );
  }

  @Get("rooms/:id")
  @ApiOperation({ summary: "Chat xonasi haqida malumot" })
  async getRoom(@Req() req: any, @Param("id", ParseIntPipe) id: number) {
    const { userId, userType } = this.who(req);
    await this.chatService.assertAccess(id, userId, userType);
    return this.chatService.getRoomById(id);
  }

  @Get("rooms/:id/messages")
  @ApiOperation({ summary: "Xabarlar tarixini olish (paginated)" })
  async getMessages(
    @Req() req: any,
    @Param("id", ParseIntPipe) id: number,
    @Query() query: MessageQueryDto,
  ) {
    const userId = req.user.id || req.user.sub;
    const userType = req.user.type || "student";
    return this.chatService.getMessages(
      id,
      userId,
      userType,
      query.page,
      query.limit,
      query.before_message_id,
    );
  }

  @Get("rooms/:id/members")
  @ApiOperation({ summary: "Chat xonasi a'zolari" })
  async getMembers(@Req() req: any, @Param("id", ParseIntPipe) id: number) {
    const { userId, userType } = this.who(req);
    await this.chatService.assertAccess(id, userId, userType);
    const members = await this.chatService.getRoomMembers(id);
    return members.map((m: any) => {
      const isOnline = this.gateway.isOnline(m.userType, m.userId);
      return { ...m, isOnline, lastSeen: isOnline ? null : m.lastSeen ?? null };
    });
  }

  @Get("rooms/:id/unread")
  @ApiOperation({ summary: "O'qilmagan xabarlar soni" })
  async getUnread(@Req() req: any, @Param("id", ParseIntPipe) id: number) {
    const userId = req.user.id || req.user.sub;
    const userType = req.user.type || "student";
    const count = await this.chatService.getUnreadCount(id, userId, userType);
    return { unread_count: count };
  }

  @Post("rooms/:id/messages")
  @ApiOperation({ summary: "Xabar yuborish" })
  async sendMessage(
    @Req() req: any,
    @Param("id", ParseIntPipe) id: number,
    @Body() dto: CreateMessageDto,
  ) {
    const { userId, userType } = this.who(req);
    await this.chatService.assertAccess(id, userId, userType);

    const message = await this.chatService.createMessage({
      roomId: id,
      senderId: userId,
      senderType: userType,
      text: dto.text,
      messageType: dto.message_type || "text",
      replyToId: dto.reply_to_id,
    });

    return this.broadcast(id, message);
  }

  @Post("rooms/:id/upload")
  @ApiOperation({ summary: "Fayl yoki rasm yuklash" })
  @ApiConsumes("multipart/form-data")
  @UseInterceptors(
    FileInterceptor("file", {
      storage: chatStorage,
      limits: { fileSize: 20 * 1024 * 1024 },
      fileFilter: chatFileFilter,
    }),
  )
  async uploadFile(
    @Req() req: any,
    @Param("id", ParseIntPipe) id: number,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadFileDto,
  ) {
    const userId = req.user.id || req.user.sub;
    const userType = req.user.type || "student";
    const message = await this.chatService.uploadFile(id, Number(userId), userType, file, dto.text, dto.reply_to_id);
    return this.broadcast(id, message);
  }

  @Post("rooms/:id/read")
  @ApiOperation({ summary: "Xabarlarni o'qilgan deb belgilash" })
  async markRead(
    @Req() req: any,
    @Param("id", ParseIntPipe) id: number,
    @Body() dto: MarkReadDto,
  ) {
    const { userId, userType } = this.who(req);
    await this.chatService.assertAccess(id, userId, userType);
    const added = await this.chatService.markAsRead(id, userId, userType, dto.last_message_id);
    this.gateway.emitRead(id, userId, userType, dto.last_message_id, added);
    return { success: true };
  }
}
