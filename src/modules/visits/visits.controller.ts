import { Controller, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { clientOf } from './visits.interceptor';
import { VisitRole, VisitsService } from './visits.service';

@ApiTags('Visits')
@Controller('visits')
export class VisitsController {
  constructor(private readonly visits: VisitsService) {}

  /** The site, while its page is visible: "this person is here now". */
  @Post('ping')
  @HttpCode(204)
  async ping(@Req() req: any) {
    const kind = req.user?.principal as VisitRole;
    if (['student', 'teacher', 'parent'].includes(kind)) await this.visits.touch(kind, Number(req.user.sub ?? req.user.id), clientOf(req));
  }

  @Get('summary')
  summary(@Req() req: any, @Query() q: any) {
    return this.visits.summary(req, q);
  }

  @Get('groups')
  groups(@Req() req: any, @Query() q: any) {
    return this.visits.groups(req, q);
  }

  @Get('people')
  people(@Req() req: any, @Query() q: any) {
    return this.visits.list(req, q);
  }
}
