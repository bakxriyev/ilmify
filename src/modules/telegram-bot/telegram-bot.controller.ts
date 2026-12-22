import { AllowService, Public } from '../../common/public.decorator';
import { Controller, Get, Put, Post, Delete, Param, Body, Query, Req, Res, Headers, HttpCode, ForbiddenException } from '@nestjs/common';
import { BotRuntimeService } from './bot-runtime.service';
import { TelegramAdminService } from './telegram-admin.service';
import { TelegramBotService } from './telegram-bot.service';
import { BotManagerService } from './bot-manager.service';
import { FamilyService } from './family.service';

@Controller('telegram-bot')
export class TelegramBotController {
  constructor(
    private readonly service: TelegramBotService,
    private readonly botManager: BotManagerService,
    private readonly family: FamilyService,
    private readonly runtime: BotRuntimeService,
    private readonly admin: TelegramAdminService,
  ) {}

  /** The admin's own center must be the one in the address (no reading another center's bot). */
  private own(req: any, centerId: string | number) {
    const c = this.family.assertAdmin(req);
    if (Number(centerId) !== Number(c)) throw new ForbiddenException('Boshqa markazning boti');
    return c;
  }

  /* ----- Telegram's webhook: every update of a center's bot comes here ----- */

  @Public()
  @HttpCode(200)
  @Post('hook/:centerId')
  async hook(@Param('centerId') centerId: string, @Headers('x-telegram-bot-api-secret-token') secret: string, @Body() body: any) {
    const ok = await this.runtime.onWebhook(Number(centerId), String(secret || ''), body);
    return { ok };
  }

  /* ----- The admin panel (center from the admin's token) ----- */

  @Get('me/bot')
  myBot(@Req() req: any) {
    return this.admin.status(this.family.assertAdmin(req));
  }

  @Put('me/bot')
  saveBot(@Req() req: any, @Body() body: any) {
    return this.admin.save(this.family.assertAdmin(req), body);
  }

  @Get('me/chats')
  myChats(@Req() req: any, @Query('search') search?: string, @Query('type') type?: string) {
    return this.admin.chats(this.family.assertAdmin(req), search, type);
  }

  @Get('me/students/:id/chats')
  studentChats(@Req() req: any, @Param('id') id: string) {
    return this.admin.studentChats(this.family.assertAdmin(req), Number(id) || 0);
  }

  @Post('me/usernames')
  usernames(@Req() req: any) {
    return this.admin.refreshUsernames(this.family.assertAdmin(req));
  }

  @Get('me/chats/:chatId/messages')
  chatMessages(@Req() req: any, @Param('chatId') chatId: string, @Query('before') before?: string) {
    return this.admin.messages(this.family.assertAdmin(req), chatId, before);
  }

  @Post('me/chats/:chatId/messages')
  chatSend(@Req() req: any, @Param('chatId') chatId: string, @Body() body: any) {
    return this.admin.send(this.family.assertAdmin(req), chatId, body, req);
  }

  @Post('me/chats/:chatId/read')
  chatRead(@Req() req: any, @Param('chatId') chatId: string) {
    return this.admin.read(this.family.assertAdmin(req), chatId);
  }

  @Get('me/messages/:id/file')
  async messageFile(@Req() req: any, @Param('id') id: string, @Res() res: any) {
    const f = await this.admin.file(this.family.assertAdmin(req), Number(id));
    res.setHeader('Content-Type', f.type);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(f.name)}"`);
    res.end(f.data);
  }

  @Get('me/unread')
  unread(@Req() req: any, @Query('after') after?: string) {
    return this.admin.unread(this.family.assertAdmin(req), after);
  }

  @Get('me/audience')
  audience(@Req() req: any) {
    return this.admin.audience(this.family.assertAdmin(req));
  }

  @Post('me/broadcasts')
  broadcast(@Req() req: any, @Body() body: any) {
    return this.admin.broadcast(this.family.assertAdmin(req), body);
  }

  @Get('me/broadcasts')
  broadcasts(@Req() req: any) {
    return this.admin.broadcasts(this.family.assertAdmin(req));
  }

  @Get('me/templates')
  myTemplates(@Req() req: any) {
    return this.admin.templates(this.family.assertAdmin(req));
  }

  @Post('me/templates')
  addTemplate(@Req() req: any, @Body() body: any) {
    return this.admin.saveTemplate(this.family.assertAdmin(req), null, body);
  }

  @Put('me/templates/:id')
  editTemplate(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.admin.saveTemplate(this.family.assertAdmin(req), Number(id), body);
  }

  @Delete('me/templates/:id')
  dropTemplate(@Req() req: any, @Param('id') id: string) {
    return this.admin.deleteTemplate(this.family.assertAdmin(req), Number(id));
  }

  @Get('me/classes')
  classes(@Req() req: any) {
    return this.admin.classes(this.family.assertAdmin(req));
  }

  @Put('me/classes/:chatId')
  linkClass(@Req() req: any, @Param('chatId') chatId: string, @Body() body: any) {
    return this.admin.linkClass(this.family.assertAdmin(req), chatId, body);
  }

  /** The result card PDF (the same file the bot sends). */
  @Get('me/mock/:bookingId/pdf')
  async mockPdf(@Req() req: any, @Param('bookingId') bookingId: string, @Res() res: any) {
    const p = await this.admin.mockPdf(this.family.assertAdmin(req), Number(bookingId));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(p.name)}"`);
    res.end(p.file);
  }

  /** A payment's receipt PDF (the same file the bot sends). */
  @Get('me/receipt/:paymentId/pdf')
  async receiptPdf(@Req() req: any, @Param('paymentId') paymentId: string, @Res() res: any) {
    const p = await this.admin.receiptPdf(this.family.assertAdmin(req), Number(paymentId));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${p.name}"`);
    res.end(p.file);
  }

  @Post('me/mock/:bookingId/send')
  sendMock(@Req() req: any, @Param('bookingId') bookingId: string) {
    return this.admin.sendMock(this.family.assertAdmin(req), Number(bookingId));
  }

  /* ----- Parents' family group (the bot calls these with the service key) ----- */

  @AllowService()
  @Post(':centerId/family/lookup')
  familyLookup(@Param('centerId') centerId: string, @Body() body: any) {
    return this.family.lookup(Number(centerId), body);
  }

  @AllowService()
  @Post(':centerId/family/link-child')
  familyLinkChild(@Param('centerId') centerId: string, @Body() body: any) {
    return this.family.linkChild(Number(centerId), body);
  }

  @AllowService()
  @Post(':centerId/family/attach-parent')
  familyAttachParent(@Param('centerId') centerId: string, @Body() body: any) {
    return this.family.attachParent(Number(centerId), body);
  }

  @AllowService()
  @Post(':centerId/family/unlink')
  familyUnlink(@Param('centerId') centerId: string, @Body() body: any) {
    return this.family.unlink(Number(centerId), body);
  }

  @AllowService()
  @Post(':centerId/family/forget')
  familyForget(@Param('centerId') centerId: string, @Body() body: any) {
    return this.family.forgetChat(Number(centerId), Number(body?.chat_id));
  }

  @AllowService()
  @Get(':centerId/family/children/:chatId')
  familyChildren(@Param('centerId') centerId: string, @Param('chatId') chatId: string) {
    return this.family.children(Number(centerId), Number(chatId));
  }

  /** Admin: families linked to the center's bot. */
  @Get('family/list')
  familyList(@Req() req: any) {
    return this.family.adminList(req);
  }

  /** Admin: send this month's fee reminder now (normally the bot does it on the 1st). */
  @Post('family/send-monthly')
  familySendMonthly(@Req() req: any) {
    return this.family.sendMonthly(this.family.assertAdmin(req));
  }

  @AllowService()
  @Get('active-configs')
  async getActiveConfigs() {
    return this.service.getActiveConfigs();
  }

  @AllowService()
  @Post(':centerId/incoming')
  async incomingMessage(@Param('centerId') centerId: string, @Body() body: any) {
    return this.service.handleIncomingMessage(Number(centerId), body);
  }

  @AllowService()
  @Post(':centerId/contact-admin')
  async contactAdmin(@Param('centerId') centerId: string, @Body() body: any) {
    return this.service.contactAdmin(Number(centerId), body.chat_id, body.text);
  }

  // ─── Auth ────────────────────────────────────────────────
  @AllowService()
  @Get(':centerId/chat-status/:chatId')
  async getChatStatus(@Param('centerId') centerId: string, @Param('chatId') chatId: string) {
    return this.service.getChatStatus(Number(centerId), Number(chatId));
  }

  @AllowService()
  @Post(':centerId/check-phone')
  async checkPhone(@Param('centerId') centerId: string, @Body() body: any) {
    return this.service.checkPhone(Number(centerId), body.phone);
  }

  @AllowService()
  @Post(':centerId/verify-password')
  async verifyPassword(@Param('centerId') centerId: string, @Body() body: any) {
    return this.service.verifyPassword(Number(centerId), body.phone, body.password);
  }

  @AllowService()
  @Post(':centerId/link-student')
  async linkStudent(@Param('centerId') centerId: string, @Body() body: any) {
    return this.service.linkStudent(Number(centerId), body);
  }

  // ─── Bot Student Info ────────────────────────────────────
  @AllowService()
  @Get(':centerId/student-profile/:studentId')
  async getStudentProfile(@Param('centerId') centerId: string, @Param('studentId') studentId: string) {
    return this.service.getStudentProfile(Number(centerId), Number(studentId));
  }

  @AllowService()
  @Get(':centerId/student-attendance/:studentId')
  async getStudentAttendance(@Param('centerId') centerId: string, @Param('studentId') studentId: string) {
    return this.service.getStudentAttendance(Number(centerId), Number(studentId));
  }

  @AllowService()
  @Get(':centerId/student-payments/:studentId')
  async getStudentPayments(@Param('centerId') centerId: string, @Param('studentId') studentId: string) {
    return this.service.getStudentPayments(Number(centerId), Number(studentId));
  }

  @AllowService()
  @Get(':centerId/student-groups/:studentId')
  async getStudentGroups(@Param('centerId') centerId: string, @Param('studentId') studentId: string) {
    return this.service.getStudentGroups(Number(centerId), Number(studentId));
  }

  @AllowService()
  @Get(':centerId/student-grades/:studentId')
  async getStudentGrades(@Param('centerId') centerId: string, @Param('studentId') studentId: string) {
    return this.service.getStudentGrades(Number(centerId), Number(studentId));
  }

  @AllowService()
  @Get(':centerId/group-schedule/:groupId')
  async getGroupSchedule(@Param('centerId') centerId: string, @Param('groupId') groupId: string) {
    return this.service.getGroupSchedule(Number(centerId), Number(groupId));
  }

  // ─── Config ──────────────────────────────────────────────
  @Get(':centerId/config')
  async getConfig(@Param('centerId') centerId: string, @Req() req: any) {
    this.own(req, centerId);
    return this.service.getBotConfig(Number(centerId));
  }

  @Put(':centerId/config')
  async updateConfig(@Param('centerId') centerId: string, @Body() body: any, @Req() req: any) {
    this.own(req, centerId);
    return this.admin.save(Number(centerId), body);
  }

  // ─── Chats ───────────────────────────────────────────────
  @Get(':centerId/chats')
  async getChats(@Param('centerId') centerId: string, @Req() req: any, @Query('search') search?: string) {
    this.own(req, centerId);
    return this.service.getChats(Number(centerId), search);
  }

  @Delete(':centerId/chats/:chatId')
  async deleteChat(@Param('centerId') centerId: string, @Param('chatId') chatId: string, @Req() req: any) {
    this.own(req, centerId);
    return this.service.deleteChat(Number(centerId), Number(chatId));
  }

  @Delete(':centerId/chats')
  async deleteAllChats(@Param('centerId') centerId: string, @Req() req: any) {
    this.own(req, centerId);
    return this.service.deleteAllChats(Number(centerId));
  }

  // ─── Inbox ───────────────────────────────────────────────
  @Get(':centerId/inbox')
  async getInbox(@Param('centerId') centerId: string, @Req() req: any, @Query('search') search?: string) {
    this.own(req, centerId);
    return this.service.getInbox(Number(centerId), search);
  }

  @Post(':centerId/reply')
  async sendReply(@Param('centerId') centerId: string, @Body() body: any, @Req() req: any) {
    this.own(req, centerId);
    return this.service.sendReply(Number(centerId), body.chat_id, body.text);
  }

  // ─── Templates ───────────────────────────────────────────
  @Get(':centerId/templates')
  async getTemplates(@Param('centerId') centerId: string, @Req() req: any) {
    this.own(req, centerId);
    return this.service.getTemplates(Number(centerId));
  }

  @Post(':centerId/templates')
  async createTemplate(@Param('centerId') centerId: string, @Body() body: any, @Req() req: any) {
    this.own(req, centerId);
    return this.service.createTemplate(Number(centerId), body);
  }

  @Put('templates/:id')
  async updateTemplate(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    await this.admin.ownTemplate(this.family.assertAdmin(req), Number(id));
    return this.service.updateTemplate(Number(id), body);
  }

  @Delete('templates/:id')
  async deleteTemplate(@Param('id') id: string, @Req() req: any) {
    await this.admin.ownTemplate(this.family.assertAdmin(req), Number(id));
    return this.service.deleteTemplate(Number(id));
  }

  // ─── Broadcasts ──────────────────────────────────────────
  @Get(':centerId/broadcasts')
  async getBroadcasts(@Param('centerId') centerId: string, @Req() req: any) {
    this.own(req, centerId);
    return this.service.getBroadcasts(Number(centerId));
  }

  @Post(':centerId/send')
  async sendMessage(@Param('centerId') centerId: string, @Body() body: any, @Req() req: any) {
    this.own(req, centerId);
    return this.service.sendMessage(Number(centerId), body);
  }
}
