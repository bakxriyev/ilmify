import { Module } from '@nestjs/common';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { AssistantService } from './assistant.service';
import { AssistantTools } from './assistant.tools';
import { PaymentModule } from '../payments/payment.module';
import { DashboardModule } from '../dashboard/dashboard.module';
import { AttendanceModule } from '../attendence/attendence.module';

@Module({
  imports: [PaymentModule, DashboardModule, AttendanceModule],
  controllers: [AiController],
  providers: [AiService, AssistantService, AssistantTools],
  exports: [AiService],
})
export class AiModule {}
