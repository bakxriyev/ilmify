import { Module } from '@nestjs/common';
import { AutoNotificationModule } from '../auto-notification/auto-notification.module';
import { AutoCallController } from './auto-call.controller';
import { AutoCallService } from './auto-call.service';

@Module({
  imports: [AutoNotificationModule],
  controllers: [AutoCallController],
  providers: [AutoCallService],
})
export class AutoCallModule {}
