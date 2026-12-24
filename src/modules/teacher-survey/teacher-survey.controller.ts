import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { TeacherSurveyService } from './teacher-survey.service';

@ApiTags('Teacher survey')
@Controller('teacher-survey')
export class TeacherSurveyController {
  constructor(private readonly svc: TeacherSurveyService) {}

  /* Student */

  @Get('me')
  me(@Req() req: any) {
    return this.svc.me(req);
  }

  /** Kept out of the audit log (see AuditInterceptor): what a student says here is anonymous. */
  @Post('me')
  @HttpCode(200)
  submit(@Req() req: any, @Body() body: any) {
    return this.svc.submitMine(req, body);
  }

  /* Teacher */

  @Get('teacher')
  teacher(@Req() req: any, @Query('round') round?: string) {
    return this.svc.forTeacher(req, round);
  }

  /* Center admin */

  @Get('admin')
  overview(@Req() req: any) {
    return this.svc.overview(req);
  }

  @Patch('admin')
  save(@Req() req: any, @Body() body: any) {
    return this.svc.save(req, body);
  }

  @Post('admin/start')
  @HttpCode(200)
  start(@Req() req: any) {
    return this.svc.startNow(req);
  }

  @Post('admin/finish')
  @HttpCode(200)
  finish(@Req() req: any) {
    return this.svc.finishNow(req);
  }

  @Get('admin/rounds/:id')
  results(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.svc.adminResults(req, id);
  }

  @Patch('admin/comments/:id')
  hide(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.svc.hideComment(req, id, body);
  }
}
