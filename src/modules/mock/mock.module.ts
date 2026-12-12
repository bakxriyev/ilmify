import { Module } from '@nestjs/common';
import { NotificationModule } from '../notification/notification.module';
import { SmsModule } from '../sms/sms.module';
import { KioskService } from './kiosk.service';
import { MockController } from './mock.controller';
import { MockService } from './mock.service';

@Module({
  imports: [NotificationModule, SmsModule],
  controllers: [MockController],
  providers: [MockService, KioskService],
  exports: [MockService],
})
export class MockModule {}
