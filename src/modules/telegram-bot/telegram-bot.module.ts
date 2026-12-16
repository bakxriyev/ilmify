import { Global, Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { TelegramBotModel } from './entities/telegram-bot.entity';
import { TelegramChatModel } from './entities/telegram-chat.entity';
import { TelegramMessageModel } from './entities/telegram-message.entity';
import { TelegramTemplateModel } from './entities/telegram-template.entity';
import { TelegramBroadcastModel } from './entities/telegram-broadcast.entity';
import { StudentModel } from '../students/model/student.entity';
import { TelegramBotService } from './telegram-bot.service';
import { TelegramBotController } from './telegram-bot.controller';
import { BotManagerService } from './bot-manager.service';
import { FamilyService } from './family.service';
import { BotRuntimeService } from './bot-runtime.service';
import { TelegramAdminService } from './telegram-admin.service';

/** Global so attendance, payments and homework can tell families without importing this module. */
@Global()
@Module({
  imports: [
    SequelizeModule.forFeature([
      TelegramBotModel,
      TelegramChatModel,
      TelegramMessageModel,
      TelegramTemplateModel,
      TelegramBroadcastModel,
      StudentModel,
    ]),
  ],
  controllers: [TelegramBotController],
  providers: [TelegramBotService, BotManagerService, FamilyService, BotRuntimeService, TelegramAdminService],
  exports: [TelegramBotService, BotManagerService, FamilyService, BotRuntimeService],
})
export class TelegramBotModule {}
