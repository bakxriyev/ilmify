import { Module } from '@nestjs/common';
import { CoinLedgerModule } from '../coins/coins.module';
import { MockModule } from '../mock/mock.module';
import { LmsController } from './lms.controller';
import { LmsService } from './lms.service';
import { ScheduleService } from './schedule.service';

@Module({
  imports: [CoinLedgerModule, MockModule],
  controllers: [LmsController],
  providers: [LmsService, ScheduleService],
})
export class LmsModule {}
