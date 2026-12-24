import { Body, Controller, Get, Param, ParseIntPipe, Patch, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SuperAdminOnly } from '../../common/public.decorator';
import { FeaturesService } from './features.service';

@ApiTags('Center features')
@Controller('features')
export class FeaturesController {
  constructor(private readonly svc: FeaturesService) {}

  /** The caller's center: which parts of the apps to show. */
  @Get('me')
  me(@Req() req: any) {
    return this.svc.mine(req);
  }

  /** Center admin: coins per unit and the unlock percent. */
  @Patch('me/tuning')
  tuning(@Body() body: any, @Req() req: any) {
    return this.svc.setTuning(this.svc.assertAdmin(req), body);
  }

  /** Center admin: the center's Instagram name, shown in the stories row. */
  @Patch('me/instagram')
  instagram(@Body() body: any, @Req() req: any) {
    return this.svc.setInstagram(this.svc.assertAdmin(req), body?.username);
  }

  @SuperAdminOnly()
  @Get('centers/:id')
  center(@Param('id', ParseIntPipe) id: number) {
    return this.svc.get(id);
  }

  @SuperAdminOnly()
  @Patch('centers/:id')
  update(@Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.svc.set(id, body);
  }
}
