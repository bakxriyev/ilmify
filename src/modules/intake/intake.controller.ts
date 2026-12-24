import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IntakeService } from './intake.service';

/** New students: trial lessons booked by the admin and decided by the group's teacher. */
@ApiTags('Yangi o‘quvchilar (sinov darsi)')
@Controller('intake')
export class IntakeController {
  constructor(private readonly svc: IntakeService) {}

  @Get()
  list(@Req() req: any, @Query('status') status?: string, @Query('q') q?: string) {
    return this.svc.list(req, status, q);
  }

  @Get('group/:gid')
  ofGroup(@Req() req: any, @Param('gid', ParseIntPipe) gid: number) {
    return this.svc.ofGroup(req, gid);
  }

  @Post()
  create(@Req() req: any, @Body() body: any) {
    return this.svc.create(req, body);
  }

  /** Into a group without a trial lesson. */
  @Post('enroll')
  enroll(@Req() req: any, @Body() body: any) {
    return this.svc.enroll(req, body);
  }

  @Post(':id/accept')
  accept(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.svc.accept(req, id, body);
  }

  @Post(':id/reject')
  reject(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.svc.reject(req, id, body);
  }

  @Post(':id/redirect')
  redirect(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.svc.redirect(req, id, body);
  }

  @Delete(':id')
  cancel(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.svc.cancel(req, id);
  }
}
