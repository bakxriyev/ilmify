import { Body, Controller, Global, HttpCode, Module, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { NoticeService } from './notice.service';
import { PushService } from './push.service';

@ApiTags('Push')
@Controller('push')
export class PushController {
  constructor(private readonly push: PushService) {}

  /** The app after sign-in, once the person allowed notifications. */
  @Post('register')
  @HttpCode(200)
  register(@Req() req: any, @Body() body: any) {
    return this.push.register(req, body);
  }

  /** On sign-out: this phone stops getting that account's notices. */
  @Post('unregister')
  @HttpCode(200)
  unregister(@Req() req: any, @Body() body: any) {
    return this.push.unregister(req, body);
  }
}

/** Global: whatever happens in any module can tell the people it concerns. */
@Global()
@Module({ controllers: [PushController], providers: [PushService, NoticeService], exports: [PushService, NoticeService] })
export class PushModule {}
