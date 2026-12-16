import { BadRequestException, Body, Controller, Delete, Get, Headers, Param, ParseIntPipe, Patch, Post, Put, Query, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import { randomBytes } from 'crypto';
import { mkdirSync } from 'fs';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { Public } from '../../common/public.decorator';
import { KioskService } from './kiosk.service';
import { MOCK_TYPE_LABEL, MOCK_TYPES } from './mock-grader';
import { MockService } from './mock.service';

mkdirSync('./uploads/mock', { recursive: true });
const mediaUpload = FileInterceptor('file', {
  storage: diskStorage({
    destination: './uploads/mock',
    filename: (_req, file, cb) => cb(null, `x-${randomBytes(12).toString('hex')}${extname(file.originalname || '').toLowerCase().slice(0, 6)}`),
  }),
  fileFilter: (_req, file, cb) => {
    if (!/^(image\/(jpe?g|png|webp|gif)|audio\/[\w.+-]+)$/.test(file.mimetype)) cb(new BadRequestException('Faqat rasm yoki audio yuklang'), false);
    else cb(null, true);
  },
  limits: { fileSize: 150 * 1024 * 1024 },
});

const ip = (req: any) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || '';

/** CD IELTS mock exams: question bank, sessions, bookings, the exam computers, grading and results. */
@ApiTags('IELTS mock (CD)')
@Controller('mock')
export class MockController {
  constructor(
    private readonly svc: MockService,
    private readonly kiosk: KioskService,
  ) {}

  @Get('meta')
  meta() {
    return { types: MOCK_TYPES.map((t) => ({ type: t, label: MOCK_TYPE_LABEL[t] })) };
  }

  @Post('media')
  @UseInterceptors(mediaUpload)
  media(@UploadedFile() file: Express.Multer.File, @Req() req: any) {
    this.svc.bankCenter(req);
    if (!file) throw new BadRequestException('Faylni tanlang');
    return { url: `uploads/mock/${file.filename}`, type: file.mimetype, size: file.size, name: file.originalname };
  }

  @Get('people')
  people(@Query('q') q: string, @Req() req: any) {
    return this.svc.people(req, q);
  }

  /* ---------------------------------------------------------------- bank */
  @Get('tests')
  tests(@Req() req: any) {
    return this.svc.listTests(req);
  }
  @Post('tests')
  createTest(@Body() b: any, @Req() req: any) {
    return this.svc.createTest(req, b);
  }
  @Get('tests/:id')
  test(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.getTest(req, id);
  }
  @Patch('tests/:id')
  updateTest(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.updateTest(req, id, b);
  }
  @Delete('tests/:id')
  deleteTest(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.deleteTest(req, id);
  }
  @Post('tests/:id/copy')
  copyTest(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.copyTest(req, id);
  }
  @Patch('parts/:id')
  updatePart(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.updatePart(req, id, b);
  }
  @Post('parts/:id/groups')
  createGroup(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.saveGroup(req, id, null, b);
  }
  @Patch('groups/:id')
  updateGroup(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.saveGroup(req, null, id, b);
  }
  @Post('groups/:id/move')
  moveGroup(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.moveGroup(req, id, Number(b?.dir) || 1);
  }
  @Delete('groups/:id')
  deleteGroup(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.deleteGroup(req, id);
  }

  /* ---------------------------------------------------------------- sessions */
  @Get('sessions')
  sessions(@Query('from') from: string, @Query('to') to: string, @Req() req: any) {
    return this.svc.listSessions(req, from, to);
  }
  @Post('sessions')
  createSession(@Body() b: any, @Req() req: any) {
    return this.svc.saveSession(req, null, b);
  }
  @Get('sessions/:id')
  session(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.getSession(req, id);
  }
  @Patch('sessions/:id')
  updateSession(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.saveSession(req, id, b);
  }
  @Delete('sessions/:id')
  deleteSession(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.deleteSession(req, id);
  }
  @Post('sessions/:id/start')
  start(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.startSession(req, id, b);
  }
  @Post('sessions/:id/finish')
  finish(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.finishSession(req, id);
  }
  @Post('sessions/:id/admit')
  admit(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.admit(req, id, b);
  }
  @Post('sessions/:id/bookings')
  addBooking(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.addBooking(req, id, b);
  }
  @Post('sessions/:id/checkers')
  checkers(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.assignCheckers(req, id, b);
  }
  @Patch('bookings/:id')
  updateBooking(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.updateBooking(req, id, b);
  }
  @Post('bookings/:id/revoke')
  revoke(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.revoke(req, id);
  }

  /* ---------------------------------------------------------------- students & parents */
  @Get('open')
  open(@Query('student_id') sid: string, @Req() req: any) {
    return this.svc.openSessions(req, sid);
  }
  @Post('sessions/:id/book')
  book(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.bookSelf(req, id, b?.student_id);
  }
  @Post('my/:id/cancel')
  cancelMine(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.cancelSelf(req, id);
  }
  @Get('my')
  my(@Query('student_id') sid: string, @Req() req: any) {
    return this.svc.myExams(req, sid);
  }
  @Get('exam/:id')
  exam(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.examDetail(req, id);
  }

  /* ---------------------------------------------------------------- speaking */
  @Get('speaking/slots')
  slots(@Query('from') from: string, @Query('to') to: string, @Req() req: any) {
    return this.svc.listSlots(req, from, to);
  }
  @Post('speaking/slots')
  createSlots(@Body() b: any, @Req() req: any) {
    return this.svc.createSlots(req, b);
  }
  @Patch('speaking/slots/:id')
  updateSlot(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.updateSlot(req, id, b);
  }
  @Delete('speaking/slots/:id')
  deleteSlot(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.deleteSlot(req, id);
  }
  @Get('speaking/open')
  openSlots(@Query('student_id') sid: string, @Req() req: any) {
    return this.svc.openSlots(req, sid);
  }
  @Post('speaking/slots/:id/book')
  bookSpeaking(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.bookSpeaking(req, id, b);
  }
  @Delete('speaking/:id')
  cancelSpeaking(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.cancelSpeaking(req, id);
  }

  /* ---------------------------------------------------------------- grading & results */
  @Get('review')
  review(@Req() req: any) {
    return this.svc.reviewQueue(req);
  }
  @Post('bookings/:id/writing')
  scoreWriting(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.scoreWriting(req, id, b);
  }
  @Post('speaking/:id/score')
  scoreSpeaking(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.scoreSpeaking(req, id, b);
  }
  @Get('results')
  results(@Query('session_id') sid: string, @Query('min_band') min: string, @Req() req: any) {
    return this.svc.results(req, sid, min);
  }

  /* ---------------------------------------------------------------- public: walk-ins and exam computers */
  @Public()
  @Get('public/:centerId/sessions')
  publicSessions(@Param('centerId', ParseIntPipe) centerId: number) {
    return this.svc.publicSessions(centerId);
  }
  @Public()
  @Post('public/:centerId/book')
  publicBook(@Param('centerId', ParseIntPipe) centerId: number, @Body() b: any, @Req() req: any) {
    this.publicThrottle(req);
    return this.svc.publicBook(centerId, b);
  }

  /* The shared CD site: nothing in the address but the site itself. */
  @Public()
  @Get('kiosk/info')
  kioskInfoAny() {
    return this.kiosk.infoAny();
  }

  @Public()
  @Post('kiosk/join')
  kioskJoinAny(@Body() b: any, @Req() req: any) {
    return this.kiosk.join(null, b, ip(req));
  }

  @Public()
  @Get('kiosk/:centerId/info')
  kioskInfo(@Param('centerId', ParseIntPipe) centerId: number) {
    return this.kiosk.info(centerId);
  }
  @Public()
  @Post('kiosk/:centerId/join')
  kioskJoin(@Param('centerId', ParseIntPipe) centerId: number, @Body() b: any, @Req() req: any) {
    return this.kiosk.join(centerId, b, ip(req));
  }
  @Public()
  @Get('kiosk/state')
  kioskState(@Headers('x-kiosk-token') token: string) {
    return this.kiosk.state(String(token || ''));
  }
  @Public()
  @Get('kiosk/paper')
  kioskPaper(@Headers('x-kiosk-token') token: string) {
    return this.kiosk.paper(String(token || ''));
  }
  @Public()
  @Post('kiosk/next')
  kioskNext(@Headers('x-kiosk-token') token: string, @Body() b: any) {
    return this.kiosk.next(String(token || ''), b);
  }
  @Public()
  @Post('kiosk/submit')
  kioskSubmit(@Headers('x-kiosk-token') token: string, @Body() b: any) {
    return this.kiosk.submit(String(token || ''), b);
  }
  @Public()
  @Put('kiosk/answers')
  kioskSave(@Headers('x-kiosk-token') token: string, @Body() b: any) {
    return this.kiosk.save(String(token || ''), b);
  }

  private hits = new Map<string, number[]>();
  private publicThrottle(req: any) {
    const key = ip(req) || '?';
    const now = Date.now();
    const list = (this.hits.get(key) || []).filter((t) => now - t < 10 * 60_000);
    if (list.length >= 10) throw new BadRequestException('Juda ko‘p urinish. Keyinroq qayta urinib ko‘ring.');
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 5000) this.hits.clear();
  }
}
