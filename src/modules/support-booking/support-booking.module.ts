import { Global, Module } from '@nestjs/common';
import { SupportBookingController } from './support-booking.controller';
import { SupportBookingService } from './support-booking.service';

/** Students book a support teacher's free time; global so that the features list knows who sees it. */
@Global()
@Module({ controllers: [SupportBookingController], providers: [SupportBookingService], exports: [SupportBookingService] })
export class SupportBookingModule {}
