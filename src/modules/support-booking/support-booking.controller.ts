import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SupportBookingService } from './support-booking.service';

@ApiTags('Support booking')
@Controller('support-booking')
export class SupportBookingController {
  constructor(private readonly svc: SupportBookingService) {}

  /* Student */

  @Get('me')
  mine(@Req() req: any) {
    return this.svc.forStudent(req);
  }

  @Post('me')
  @HttpCode(200)
  book(@Req() req: any, @Body() body: any) {
    return this.svc.book(req, body);
  }

  @Delete('me/:id')
  cancelMine(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.svc.cancelMine(req, id);
  }

  /* Support teacher */

  @Get('teacher')
  teacher(@Req() req: any) {
    return this.svc.forTeacher(req);
  }

  @Post('teacher/:id/accept')
  @HttpCode(200)
  accept(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.svc.accept(req, id);
  }

  @Post('teacher/:id/refuse')
  @HttpCode(200)
  refuse(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.svc.refuse(req, id, body);
  }

  @Post('teacher/:id/mark')
  @HttpCode(200)
  mark(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.svc.mark(req, id, body);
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

  @Post('admin/rules')
  @HttpCode(200)
  addRule(@Req() req: any, @Body() body: any) {
    return this.svc.saveRule(req, body);
  }

  @Patch('admin/rules/:id')
  editRule(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.svc.saveRule(req, body, id);
  }

  @Delete('admin/rules/:id')
  removeRule(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.svc.removeRule(req, id);
  }

  @Post('admin/days-off')
  @HttpCode(200)
  closeDay(@Req() req: any, @Body() body: any) {
    return this.svc.closeDay(req, body);
  }

  @Delete('admin/days-off/:id')
  openDay(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.svc.openDay(req, id);
  }

  @Post('admin/bookings/:id/cancel')
  @HttpCode(200)
  cancel(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.svc.adminCancel(req, id, body);
  }
}
