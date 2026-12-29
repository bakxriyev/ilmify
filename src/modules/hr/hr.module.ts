import { Module } from '@nestjs/common';
import { HrBotService } from './hr-bot.service';
import { HrController } from './hr.controller';
import { HrService } from './hr.service';

/** Job applications: a separate Telegram bot per center, the candidates' list and the chat with them. */
@Module({ controllers: [HrController], providers: [HrBotService, HrService] })
export class HrModule {}
