import { BadRequestException, Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, Req, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import { randomBytes } from 'crypto';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { HomeworkService } from './homework.service';

const OK_TYPES =
  /^(image\/(jpe?g|png|webp|gif|heic|heif)|application\/pdf|application\/msword|application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation)|application\/vnd\.ms-(excel|powerpoint)|text\/plain|audio\/(mpeg|mp3|mp4|m4a|x-m4a|aac|wav|x-wav|webm|ogg)|video\/(mp4|quicktime|webm)|application\/zip|application\/x-zip-compressed)$/;

export const homeworkFiles = FilesInterceptor('files', 6, {
  storage: diskStorage({
    destination: './uploads/homework',
    filename: (_req, file, cb) => cb(null, `hw-${randomBytes(12).toString('hex')}${extname(file.originalname || '').toLowerCase().slice(0, 6)}`),
  }),
  fileFilter: (_req, file, cb) => {
    if (!OK_TYPES.test(file.mimetype)) cb(new BadRequestException(`Bu fayl turi qabul qilinmaydi: ${file.originalname}`), false);
    else cb(null, true);
  },
  limits: { fileSize: 25 * 1024 * 1024 },
});

/** Homework mode 1: a task per lesson, answered with text and files. */
@ApiTags('Homework (simple)')
@Controller('homework')
export class HomeworkController {
  constructor(private readonly svc: HomeworkService) {}

  @Get('student')
  student(@Query('student_id') studentId: string, @Req() req: any) {
    return this.svc.forStudent(req, studentId);
  }

  @Get('inbox')
  inbox(@Req() req: any) {
    return this.svc.inbox(req);
  }

  @Get('groups/:gid')
  byGroup(@Param('gid', ParseIntPipe) gid: number, @Req() req: any) {
    return this.svc.byGroup(req, gid);
  }

  @Get(':id')
  detail(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.detail(req, id);
  }

  @Post()
  @UseInterceptors(homeworkFiles)
  create(@Body() body: any, @UploadedFiles() files: Express.Multer.File[], @Req() req: any) {
    return this.svc.create(req, body, files);
  }

  @Patch(':id')
  @UseInterceptors(homeworkFiles)
  update(@Param('id', ParseIntPipe) id: number, @Body() body: any, @UploadedFiles() files: Express.Multer.File[], @Req() req: any) {
    return this.svc.update(req, id, body, files);
  }

  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.remove(req, id);
  }

  @Post(':id/submit')
  @UseInterceptors(homeworkFiles)
  submit(@Param('id', ParseIntPipe) id: number, @Body() body: any, @UploadedFiles() files: Express.Multer.File[], @Req() req: any) {
    return this.svc.submit(req, id, body, files);
  }

  @Post('submissions/:sid/review')
  review(@Param('sid', ParseIntPipe) sid: number, @Body() body: any, @Req() req: any) {
    return this.svc.review(req, sid, body);
  }
}
