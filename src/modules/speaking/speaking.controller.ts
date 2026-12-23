import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SpeakingService } from './speaking.service';

@ApiTags('Speaking rooms')
@Controller('speaking')
export class SpeakingController {
  constructor(private readonly svc: SpeakingService) {}

  /* Student */

  @Get('me')
  me(@Req() req: any) {
    return this.svc.me(req);
  }

  @Put('me')
  save(@Req() req: any, @Body() body: any) {
    return this.svc.saveMe(req, body);
  }

  /** A short pass for the socket, so the page never holds the student's session. */
  @Post('ticket')
  @HttpCode(200)
  ticket(@Req() req: any) {
    return this.svc.ticket(req);
  }

  /* Center admin */

  @Get('admin')
  overview(@Req() req: any) {
    return this.svc.overview(req);
  }

  @Patch('admin')
  toggle(@Req() req: any, @Body() body: any) {
    return this.svc.toggle(req, body);
  }

  @Delete('admin/rooms/:id')
  closeRoom(@Req() req: any, @Param('id') id: string) {
    return this.svc.closeRoom(req, id);
  }

  @Get('admin/sessions')
  sessions(@Req() req: any, @Query() q: any) {
    return this.svc.sessions(req, q);
  }

  @Get('admin/reports')
  reports(@Req() req: any, @Query() q: any) {
    return this.svc.reports(req, q);
  }

  @Patch('admin/reports/:id')
  report(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.svc.closeReport(req, id);
  }

  @Get('admin/people')
  people(@Req() req: any, @Query() q: any) {
    return this.svc.people(req, q);
  }

  @Patch('admin/people/:id')
  person(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.svc.editPerson(req, id, body);
  }
}
