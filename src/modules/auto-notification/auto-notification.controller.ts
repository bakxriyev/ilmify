import { Controller, ForbiddenException, Get, Put, Post, Param, Body, Query, Req } from '@nestjs/common';
import { AutoNotificationService } from './auto-notification.service';

/** A center's own administrator only: the id in the path has to be their center. */
@Controller('auto-notification')
export class AutoNotificationController {
  constructor(private readonly service: AutoNotificationService) {}

  private own(req: any, centerId: string): number {
    const c = this.service.assertAdmin(req);
    if (c !== Number(centerId)) throw new ForbiddenException('Bu markazga ruxsat yoʻq');
    return c;
  }

  @Get(':centerId/config')
  async getConfig(@Req() req: any, @Param('centerId') centerId: string) {
    return this.service.getConfig(this.own(req, centerId));
  }

  @Put(':centerId/config')
  async updateConfig(@Req() req: any, @Param('centerId') centerId: string, @Body() body: any) {
    return this.service.updateConfig(this.own(req, centerId), body);
  }

  @Get(':centerId/preview')
  async preview(@Req() req: any, @Param('centerId') centerId: string) {
    return this.service.preview(this.own(req, centerId));
  }

  @Post(':centerId/trigger')
  async triggerManual(@Req() req: any, @Param('centerId') centerId: string) {
    return this.service.triggerManual(this.own(req, centerId));
  }

  @Get(':centerId/logs')
  async getLogs(@Req() req: any, @Param('centerId') centerId: string, @Query('page') page: string, @Query('limit') limit: string) {
    return this.service.getLogs(this.own(req, centerId), Number(page) || 1, Number(limit) || 50);
  }

  @Get(':centerId/stats')
  async getStats(@Req() req: any, @Param('centerId') centerId: string) {
    return this.service.getStats(this.own(req, centerId));
  }
}
