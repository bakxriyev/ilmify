import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { VisitsController } from './visits.controller';
import { VisitsInterceptor } from './visits.interceptor';
import { VisitsService } from './visits.service';

/** Who signs in to their account, from the site or the app: by day, group and person. */
@Module({
  controllers: [VisitsController],
  providers: [VisitsService, { provide: APP_INTERCEPTOR, useClass: VisitsInterceptor }],
})
export class VisitsModule {}
