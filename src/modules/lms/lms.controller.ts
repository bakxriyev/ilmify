import { BadRequestException, Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import { randomBytes } from 'crypto';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { TASK_TYPES, TYPE_LABEL } from './grader';
import { LmsService, SKILLS, THEMES } from './lms.service';
import { ScheduleService } from './schedule.service';

const mediaUpload = FileInterceptor('file', {
  storage: diskStorage({
    destination: './uploads/lms',
    filename: (_req, file, cb) => cb(null, `m-${randomBytes(12).toString('hex')}${extname(file.originalname || '').toLowerCase().slice(0, 6)}`),
  }),
  fileFilter: (_req, file, cb) => {
    if (!/^(image\/(jpe?g|png|webp|gif)|audio\/[\w.+-]+|video\/(mp4|webm|quicktime))$/.test(file.mimetype)) {
      cb(new BadRequestException('Faqat rasm, audio yoki video yuklang'), false);
    } else cb(null, true);
  },
  limits: { fileSize: 60 * 1024 * 1024 },
});

const force = (v: any) => v === '1' || v === 'true';

/** Homework mode 2: levels → units → words, video, exercises → tasks; schedule and marks. */
@ApiTags('Units homework (LMS)')
@Controller('lms')
export class LmsController {
  constructor(
    private readonly svc: LmsService,
    private readonly schedule: ScheduleService,
  ) {}

  @Get('meta')
  meta() {
    return {
      types: TASK_TYPES.map((t) => ({ type: t, label: TYPE_LABEL[t] })),
      skills: SKILLS,
      themes: THEMES,
      day_types: ['lesson', 'holiday', 'exam', 'revision'],
    };
  }

  /** Uploads an image, audio or video for a unit, exercise or task; returns its path. */
  @Post('media')
  @UseInterceptors(mediaUpload)
  media(@UploadedFile() file: Express.Multer.File, @Req() req: any) {
    const kind = this.svc.who(req).kind;
    if (!['admin', 'super_admin', 'student', 'teacher'].includes(kind)) throw new BadRequestException('Ruxsat yo‘q');
    if (!file) throw new BadRequestException('Faylni tanlang');
    return { url: `uploads/lms/${file.filename}`, type: file.mimetype, size: file.size, name: file.originalname };
  }

  /* ------------------------------------------------------------ content */
  @Get('levels')
  levels(@Req() req: any) {
    return this.svc.levels(req);
  }
  @Post('levels')
  createLevel(@Body() b: any, @Req() req: any) {
    return this.svc.saveLevel(req, null, b);
  }
  @Patch('levels/:id')
  updateLevel(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.saveLevel(req, id, b);
  }
  @Delete('levels/:id')
  deleteLevel(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.deleteLevel(req, id);
  }

  @Get('units')
  units(@Query('level_id') levelId: string, @Req() req: any) {
    return this.svc.units(req, levelId);
  }
  @Post('units')
  createUnit(@Body() b: any, @Req() req: any) {
    return this.svc.createUnit(req, b);
  }
  @Get('units/:id/full')
  unitFull(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.unitFull(req, id);
  }
  @Patch('units/:id')
  updateUnit(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.updateUnit(req, id, b);
  }
  @Delete('units/:id')
  deleteUnit(@Param('id', ParseIntPipe) id: number, @Query('force') f: string, @Req() req: any) {
    return this.svc.deleteUnit(req, id, force(f));
  }
  @Post('units/:id/duplicate')
  duplicate(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.duplicateUnit(req, id);
  }
  @Post('reorder/:kind')
  reorder(@Param('kind') kind: string, @Body() b: any, @Req() req: any) {
    if (!['units', 'words', 'exercises', 'tasks'].includes(kind)) throw new BadRequestException('Noto‘g‘ri tur');
    return this.svc.reorder(req, kind as any, b?.ids);
  }

  @Post('units/:id/words')
  addWords(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.addWords(req, id, b);
  }
  @Patch('words/:id')
  updateWord(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.updateWord(req, id, b);
  }
  @Delete('words/:id')
  deleteWord(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.deleteWord(req, id);
  }

  @Post('units/:id/exercises')
  createExercise(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.createExercise(req, id, b);
  }
  @Patch('exercises/:id')
  updateExercise(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.updateExercise(req, id, b);
  }
  @Delete('exercises/:id')
  deleteExercise(@Param('id', ParseIntPipe) id: number, @Query('force') f: string, @Req() req: any) {
    return this.svc.deleteExercise(req, id, force(f));
  }

  @Post('exercises/:id/tasks')
  createTask(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.createTask(req, id, b);
  }
  @Patch('tasks/:id')
  updateTask(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.updateTask(req, id, b);
  }
  @Delete('tasks/:id')
  deleteTask(@Param('id', ParseIntPipe) id: number, @Query('force') f: string, @Req() req: any) {
    return this.svc.deleteTask(req, id, force(f));
  }
  @Post('tasks/:id/preview')
  preview(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.previewTask(req, id, b?.answers);
  }

  /* ------------------------------------------------------------ student */
  @Get('student/overview')
  overview(@Query('student_id') sid: string, @Req() req: any) {
    return this.svc.overview(req, sid);
  }
  @Get('student/units/:id')
  unit(@Param('id', ParseIntPipe) id: number, @Query('student_id') sid: string, @Req() req: any) {
    return this.svc.unitForStudent(req, id, sid);
  }
  @Get('student/exercises/:id')
  exercise(@Param('id', ParseIntPipe) id: number, @Query('student_id') sid: string, @Req() req: any) {
    return this.svc.exerciseForStudent(req, id, sid);
  }
  @Post('student/tasks/:id/answer')
  answer(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.answer(req, id, b);
  }
  @Post('student/tasks/:id/submit')
  @UseInterceptors(mediaUpload)
  submit(@Param('id', ParseIntPipe) id: number, @Body() b: any, @UploadedFile() file: Express.Multer.File, @Req() req: any) {
    return this.svc.submitManual(req, id, b, file);
  }
  @Post('student/words/:id')
  word(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.svc.markWord(req, id, b);
  }
  @Post('student/units/:id/watched')
  watched(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.watched(req, id);
  }
  @Get('student/marks')
  studentMarks(@Query('student_id') sid: string, @Query('month') month: string, @Req() req: any) {
    return this.schedule.studentMarks(req, sid, month);
  }

  /* ------------------------------------------------------------ teacher */
  @Get('reviews')
  reviews(@Query('group_id') gid: string, @Req() req: any) {
    return this.svc.pendingReviews(req, gid);
  }
  @Post('reviews')
  review(@Body() b: any, @Req() req: any) {
    return this.svc.review(req, b);
  }

  /* ------------------------------------------------- schedule and marks */
  @Get('schedule/groups/:gid')
  month(@Param('gid', ParseIntPipe) gid: number, @Query('month') month: string, @Req() req: any) {
    return this.schedule.month(req, gid, month);
  }
  @Post('schedule/groups/:gid/lessons')
  addLesson(@Param('gid', ParseIntPipe) gid: number, @Body() b: any, @Req() req: any) {
    return this.schedule.addLesson(req, gid, b);
  }
  @Post('schedule/groups/:gid/auto-units')
  autoUnits(@Param('gid', ParseIntPipe) gid: number, @Body() b: any, @Req() req: any) {
    return this.schedule.autoUnits(req, gid, b);
  }
  @Post('schedule/bulk')
  bulk(@Body() b: any, @Req() req: any) {
    return this.schedule.bulk(req, b);
  }
  @Post('schedule/day-off')
  centerDayOff(@Body() b: any, @Req() req: any) {
    return this.schedule.centerDayOff(req, b);
  }
  @Post('schedule/lessons/:id/day-off')
  dayOffWithMakeup(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.schedule.dayOffWithMakeup(req, id, b);
  }
  @Patch('schedule/lessons/:id')
  updateLesson(@Param('id', ParseIntPipe) id: number, @Body() b: any, @Req() req: any) {
    return this.schedule.updateLesson(req, id, b);
  }
  @Delete('schedule/lessons/:id')
  removeLesson(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.schedule.removeLesson(req, id);
  }
  @Get('marks/groups/:gid')
  marks(@Param('gid', ParseIntPipe) gid: number, @Query('month') month: string, @Req() req: any) {
    return this.schedule.marks(req, gid, month);
  }
}
