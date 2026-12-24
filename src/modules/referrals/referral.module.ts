import { Global, Module } from '@nestjs/common';
import { CoinLedgerModule } from '../coins/coins.module';
import { ReferralController } from './referral.controller';
import { ReferralService } from './referral.service';

/** Students bring friends: followed from the lead to the first month, and rewarded as the admin decided. */
@Global()
@Module({ imports: [CoinLedgerModule], controllers: [ReferralController], providers: [ReferralService], exports: [ReferralService] })
export class ReferralModule {}
