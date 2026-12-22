import { Body, Controller, Delete, Get, Param, Post, Put, Req } from '@nestjs/common';
import { AutoCallService } from './auto-call.service';

/** The center is always the caller's own (from the admin's token). */
@Controller('auto-call')
export class AutoCallController {
  constructor(private readonly service: AutoCallService) {}

  @Get('account')
  account(@Req() req: any) {
    return this.service.account(this.service.assertAdmin(req));
  }

  @Post('account/code')
  sendCode(@Req() req: any, @Body() body: any) {
    return this.service.sendCode(this.service.assertAdmin(req), body);
  }

  @Post('account/sign-in')
  signIn(@Req() req: any, @Body() body: any) {
    return this.service.signIn(this.service.assertAdmin(req), body);
  }

  @Delete('account')
  disconnect(@Req() req: any) {
    return this.service.disconnect(this.service.assertAdmin(req));
  }

  @Get('settings')
  settings(@Req() req: any) {
    return this.service.settings(this.service.assertAdmin(req));
  }

  @Put('settings')
  save(@Req() req: any, @Body() body: any) {
    return this.service.saveSettings(this.service.assertAdmin(req), body);
  }

  @Get('preview')
  preview(@Req() req: any) {
    return this.service.preview(this.service.assertAdmin(req));
  }

  @Post('start')
  start(@Req() req: any) {
    return this.service.start(this.service.assertAdmin(req));
  }

  @Post('stop')
  stop(@Req() req: any) {
    return this.service.stop(this.service.assertAdmin(req));
  }

  /** Who can be rung for one student, with the text each of them would hear. */
  @Get('person/:studentId')
  person(@Req() req: any, @Param('studentId') studentId: string) {
    return this.service.person(this.service.assertAdmin(req), Number(studentId) || 0);
  }

  @Post('call')
  callOne(@Req() req: any, @Body() body: any) {
    return this.service.callOne(this.service.assertAdmin(req), body);
  }

  @Get('jobs')
  jobs(@Req() req: any) {
    return this.service.jobs(this.service.assertAdmin(req));
  }

  @Get('jobs/:id')
  items(@Req() req: any, @Param('id') id: string) {
    return this.service.items(this.service.assertAdmin(req), Number(id) || 0);
  }
}
