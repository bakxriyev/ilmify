import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { Public } from '../../common/public.decorator';
import { HrBotService } from './hr-bot.service';
import { HrService } from './hr.service';

/** Shown by the browser itself; anything else a stranger uploaded is only ever downloaded. */
const INLINE = /^(image\/(jpeg|png|webp)|application\/pdf|audio\/[\w.+-]+|video\/mp4)$/;

@Controller('hr')
export class HrController {
  constructor(private readonly hr: HrService, private readonly bots: HrBotService) {}

  /** Telegram's webhook of a center's HR bot. */
  @Public()
  @HttpCode(200)
  @Post('hook/:center')
  async hook(@Param('center') center: string, @Headers('x-telegram-bot-api-secret-token') secret: string, @Body() body: any) {
    return { ok: await this.bots.onWebhook(Number(center), String(secret || ''), body) };
  }

  @Get('bot')
  async bot(@Req() req: any) {
    return this.hr.status((await this.hr.staff(req)).center);
  }

  @Put('bot')
  async saveBot(@Req() req: any, @Body() body: any) {
    return this.hr.save((await this.hr.staff(req)).center, body);
  }

  @Get('waiting')
  async waiting(@Req() req: any) {
    return this.hr.waiting((await this.hr.staff(req)).center);
  }

  @Get('candidates')
  async list(@Req() req: any, @Query() query: any) {
    return this.hr.list((await this.hr.staff(req)).center, query);
  }

  @Get('candidates/:id')
  async one(@Req() req: any, @Param('id') id: string) {
    return this.hr.details((await this.hr.staff(req)).center, Number(id));
  }

  @Patch('candidates/:id')
  async note(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.hr.note((await this.hr.staff(req)).center, Number(id), body?.note);
  }

  @Delete('candidates/:id')
  async remove(@Req() req: any, @Param('id') id: string) {
    return this.hr.remove((await this.hr.staff(req)).center, Number(id));
  }

  @Post('candidates/:id/status')
  async status(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const s = await this.hr.staff(req);
    return this.hr.setStatus(s.center, s.name, Number(id), body);
  }

  @Post('candidates/:id/read')
  async read(@Req() req: any, @Param('id') id: string) {
    return this.hr.seen((await this.hr.staff(req)).center, Number(id));
  }

  @Get('candidates/:id/messages')
  async messages(@Req() req: any, @Param('id') id: string, @Query('before') before?: string) {
    return this.hr.messages((await this.hr.staff(req)).center, Number(id), before);
  }

  @Post('candidates/:id/messages')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } }))
  async send(@Req() req: any, @Param('id') id: string, @Body() body: any, @UploadedFile() file?: any) {
    const s = await this.hr.staff(req);
    return this.hr.send(s.center, s.name, Number(id), body, file);
  }

  @Get('files/:id')
  async file(@Req() req: any, @Param('id') id: string, @Res() res: any) {
    this.reply(res, await this.hr.file((await this.hr.staff(req)).center, Number(id)));
  }

  @Get('messages/:id/file')
  async messageFile(@Req() req: any, @Param('id') id: string, @Res() res: any) {
    this.reply(res, await this.hr.messageFile((await this.hr.staff(req)).center, Number(id)));
  }

  private reply(res: any, f: { data: Buffer; name: string; mime: string }) {
    const inline = INLINE.test(f.mime);
    res.setHeader('Content-Type', inline ? f.mime : 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    res.end(f.data);
  }
}
