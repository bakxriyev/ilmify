import { Module } from '@nestjs/common';
import { CoinLedgerModule } from '../coins/coins.module';
import { HomeworkController } from './homework.controller';
import { HomeworkService } from './homework.service';

@Module({
  imports: [CoinLedgerModule],
  controllers: [HomeworkController],
  providers: [HomeworkService],
})
export class HomeworkModule {}
