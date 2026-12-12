import { Module } from '@nestjs/common';
import { PaymentModule } from '../payments/payment.module';
import { OnlinePaymentsController, PaymentHooksController } from './online-payments.controller';
import { OnlinePaymentsService } from './online-payments.service';
import { ProvidersService } from './providers.service';

/** Payme, Click, Uzum Bank, Paynet and card transfers with a screenshot, each center with its own accounts. */
@Module({
  imports: [PaymentModule],
  controllers: [OnlinePaymentsController, PaymentHooksController],
  providers: [OnlinePaymentsService, ProvidersService],
})
export class OnlinePaymentsModule {}
