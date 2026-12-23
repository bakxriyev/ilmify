import { Module } from '@nestjs/common';
import { SpeakingController } from './speaking.controller';
import { SpeakingGateway } from './speaking.gateway';
import { SpeakingService } from './speaking.service';

/** Speaking rooms: random partners of the same center talk for up to 15 minutes, with voice and camera. */
@Module({ controllers: [SpeakingController], providers: [SpeakingService, SpeakingGateway] })
export class SpeakingModule {}
