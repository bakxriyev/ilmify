import { Module } from '@nestjs/common';
import { CoinLedgerModule } from '../coins/coins.module';
import { SurveyBotService } from './survey-bot.service';
import { TeacherSurveyController } from './teacher-survey.controller';
import { TeacherSurveyService } from './teacher-survey.service';

/** The monthly anonymous questionnaire: students give their teachers stars, on the site, in the app or in the bot. */
@Module({ imports: [CoinLedgerModule], controllers: [TeacherSurveyController], providers: [TeacherSurveyService, SurveyBotService] })
export class TeacherSurveyModule {}
