import { Module } from '@nestjs/common';
import { LiveMapController } from './live-map.controller';
import { LiveMapService } from './live-map.service';

/** Classmates on a live winter map. The map page itself is served from public/live-map. */
@Module({ controllers: [LiveMapController], providers: [LiveMapService] })
export class LiveMapModule {}
