import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ReferralService } from './referral.service';

@ApiTags('Referrals')
@Controller('referrals')
export class ReferralController {
  constructor(private readonly svc: ReferralService) {}

  /** A student's own code, link, friends and rewards. */
  @Get('me')
  me(@Req() req: any) {
    return this.svc.me(req);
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

  @Get('admin/student/:studentId')
  student(@Req() req: any, @Param('studentId', ParseIntPipe) id: number) {
    return this.svc.adminStudent(req, id);
  }

  @Post('admin/attach')
  @HttpCode(200)
  attach(@Req() req: any, @Body() body: any) {
    return this.svc.attach(req, body);
  }

  @Delete('admin/:id')
  detach(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.svc.detach(req, id);
  }

  @Post('admin/:id/reward')
  @HttpCode(200)
  reward(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.svc.setReward(req, id, body);
  }

  @Post('admin/:id/hand-over')
  @HttpCode(200)
  handOver(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.svc.handOver(req, id);
  }

  @Delete('admin/:id/reward')
  cancel(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.svc.cancelReward(req, id);
  }
}
