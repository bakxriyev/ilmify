import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { LiveMapService } from './live-map.service';

@ApiTags('Live map')
@Controller('live-map')
export class LiveMapController {
  constructor(private readonly map: LiveMapService) {}

  @Get()
  open(@Req() req: any) {
    return this.map.open(req);
  }

  @Get('me')
  me(@Req() req: any) {
    return this.map.me(req);
  }

  @Put('me')
  update(@Req() req: any, @Body() body: any) {
    return this.map.update(req, body);
  }

  @Post('position')
  @HttpCode(200)
  position(@Req() req: any, @Body() body: any) {
    return this.map.position(req, body);
  }

  @Get('group/:groupId')
  group(@Req() req: any, @Param('groupId', ParseIntPipe) groupId: number) {
    return this.map.group(req, groupId);
  }
}
