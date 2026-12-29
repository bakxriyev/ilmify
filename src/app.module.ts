import { jwtSecret } from './config/secrets';
import { appConfig, databaseConfig } from './config';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { SequelizeModule } from '@nestjs/sequelize';
import { UnitModel, UnitModule } from './modules/units';
import {GroupModel, GroupStudentModel, RedoIncorrectTaskModel, StudentModel, VocabAnswerModel, VocabModel, VocabResultModel } from './modules';
import { TransferHistoryModel } from './modules/students/model/transfer-history.entity';
import { TeacherModule } from './modules/teachers';
import { StudentModule } from './modules/students';
import { GroupModule } from './modules/groups';
import { GroupStudentModule } from './modules/group_student_model';
import { AttendanceModule } from './modules/attendence/attendence.module';
import { ExerciseModule } from './modules/exercises/exercises.module';
import { TaskModule } from './modules/tasks/tasks.module';
import { StudentAnswerModule } from './modules/student-answer/student-answer.module';
import { ExercisesResultModule } from './modules/exercises_result/exercises_result.module';
import { UnitResultModule } from './modules/unit_result/unit_result.module';
import { VocabularyModule } from './modules/vocabulary';
import { VocabResultModule } from './modules/vocab_result';
import { JwtModule } from '@nestjs/jwt';
import { AuthModule } from './modules/auth';
import { TeacherModel } from './modules/teachers';
import { LevelModule } from './modules/level/level.module';
import { LevelModel } from './modules/level/model/level.entity';
import { ExerciseModel } from './modules/exercises/model/exercise.entity';
import { RedoIncorrectTaskModule } from './modules/redo-incorrect-task';
import { TasksAnswerModule } from './modules/tasks_answer/tasks_answer.module';
import { VocabularyAnswerModule } from './modules/vocabulary_answer/vocabulary_answer.module';
import { UserDeviceModule } from './modules/user_device/user_device.module';
import { UserDeviceModel } from './modules/user_device/entities/user_device.entity';
import {TaskModel} from './modules/tasks/model/task.entity'
import { StudentAnswerModel } from './modules/student-answer/model';
import { GroupLessonModule } from './modules/group-lesson/group-lesson.module';
import {GroupLessonModel} from './modules/group-lesson/entities/group-lesson.entity'
import { AdminModule } from './modules/admin/admin.module';
import { AdminModel } from './modules/admin/model/admin.entity';
import { StoryModule } from './modules/story/story.module';
import { NewsModule } from './modules/news/news.module';
import { UnitResultModel } from './modules/unit_result/model/unit_result.entity';
import { ExerciseResultModel } from './modules/exercises_result/model/exercises_result.entity';
import { CoinsModule } from './modules/student-coins/student-coins.module';
import { StudentCoinsModel } from './modules/student-coins/entities/student-coin.entity';
import { TeacherCoinLogModel } from './modules/student-coins/entities/teacher-coin-log.entity';
import { TaskCoinLogModel } from './modules/student-coins/entities/task-coin-log.entity';
import { ShopModule } from './modules/shop/shop.module';
import { NotificationModule } from './modules/notification/notification.module';
import { AttendanceModel } from './modules/attendence/model/attendence.entity';
import { ChatModule } from './modules/chat/chat.module';
import { ChatRoomModel } from './modules/chat/entities/chat-room.entity';
import { ChatMessageModel } from './modules/chat/entities/chat-message.entity';
import { MessageStatusModel } from './modules/chat/entities/message-status.entity';
import { RoomModule } from './modules/rooms/room.module';
import { RoomModel } from './modules/rooms/entities/room.entity';
import { ParentModule } from './modules/parents/parent.module';
import { ParentModel } from './modules/parents/entities/parent.entity';
import { ParentStudentModel } from './modules/parents/entities/parent-student.entity';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { PaymentModule } from './modules/payments/payment.module';
import { PaymentModel } from './modules/payments/entities/payment.entity';
import { LeadModule } from './modules/leads/lead.module';
import { LeadFlowModule } from './modules/leads/lead-flow.module';
import { LeadModel } from './modules/leads/entities/lead.entity';
import { LeadSourceModule } from './modules/lead-sources/lead-source.module';
import { LeadSourceModel } from './modules/lead-sources/entities/lead-source.entity';
import { CourseModule } from './modules/courses/course.module';
import { CourseModel } from './modules/courses/entities/course.entity';
import { EducationCenterModule } from './modules/education-centers/education-center.module';
import { EducationCenterModel } from './modules/education-centers/entities/education-center.entity';
import { CenterBranchModel } from './modules/education-centers/entities/center-branch.entity';
import { TariffModule } from './modules/tariffs/tariff.module';
import { TariffModel } from './modules/tariffs/entities/tariff.entity';
import { TelegramModule } from './modules/telegram/telegram.module';
import { TelegramSettingsModel } from './modules/telegram/entities/telegram-settings.entity';
import { TelegramBotModule } from './modules/telegram-bot/telegram-bot.module';
import { TelegramBotModel } from './modules/telegram-bot/entities/telegram-bot.entity';
import { TelegramChatModel } from './modules/telegram-bot/entities/telegram-chat.entity';
import { TelegramMessageModel } from './modules/telegram-bot/entities/telegram-message.entity';
import { TelegramTemplateModel } from './modules/telegram-bot/entities/telegram-template.entity';
import { TelegramBroadcastModel } from './modules/telegram-bot/entities/telegram-broadcast.entity';
import { AutoNotificationModule } from './modules/auto-notification/auto-notification.module';
import { AutoNotificationConfigModel } from './modules/auto-notification/entities/auto-notification-config.entity';
import { AutoNotificationLogModel } from './modules/auto-notification/entities/auto-notification-log.entity';
import { SmsModule } from './modules/sms/sms.module';
import { SmsLogModel } from './modules/sms/entities/sms-log.entity';
import { SmsTemplateModel } from './modules/sms/entities/sms-template.entity';
import { CenterApplicationsModule } from './modules/center-applications/center-applications.module';
import { CenterApplicationModel } from './modules/center-applications/entities/center-application.entity';
import { AuditModule } from './modules/audit/audit.module';
import { AuditLogModel } from './modules/audit/entities/audit-log.entity';
import { RedisModule } from './services/redis.module';
import { CacheModule } from './services/cache.module';
import { AiModule } from './modules/ai/ai.module';
import { TeacherAttendanceModule } from './modules/teacher-attendance/teacher-attendance.module';
import { TeacherAttendanceLocationModel } from './modules/teacher-attendance/model/teacher-attendance-location.model';
import { TeacherAttendanceModel } from './modules/teacher-attendance/model/teacher-attendance.model';
import { ExpenseModule } from './modules/expenses/expense.module';
import { ExpenseModel } from './modules/expenses/entities/expense.entity';
import { ReportsModule } from './modules/reports/reports.module';
import { ReceiptModule } from './modules/receipt/receipt.module';
import { ReceiptModel } from './modules/receipt/entities/receipt.entity';
import { ReceiptTemplateModel } from './modules/receipt/entities/receipt-template.entity';
import { PrinterModule } from './modules/printer/printer.module';
import { PrinterModel } from './modules/printer/entities/printer.entity';
import { AcademySettingsModule } from './modules/academy-settings/academy-settings.module';
import { AcademySettingModel } from './modules/academy-settings/entities/academy-setting.entity';
import { PrinterAgentModule } from './modules/printer-agent/printer-agent.module';
import { PrinterAgentModel } from './modules/printer-agent/entities/printer-agent.entity';
import { PrinterJobModel } from './modules/printer-agent/entities/printer-job.entity';
import { TeacherCommissionModel } from './modules/teacher-commissions/entities/teacher-commission.entity';
import { TeacherCommissionsModule } from './modules/teacher-commissions/teacher-commissions.module';
import { OnlinePaymentsModule } from './modules/online-payments/online-payments.module';
import { SecurityModule } from './common/security.module';
import { BranchesModule } from './modules/branches/branches.module';

import { FeaturesModule } from './modules/features/features.module';
import { CoinLedgerModule } from './modules/coins/coins.module';
import { HomeworkModule } from './modules/homework/homework.module';
import { LmsModule } from './modules/lms/lms.module';
import { MockModule } from './modules/mock/mock.module';
import { VisitsModule } from './modules/visits/visits.module';
import { PushModule } from './modules/push/push.module';
import { LiveMapModule } from './modules/live-map/live-map.module';
import { SpeakingModule } from './modules/speaking/speaking.module';
import { TeacherSurveyModule } from './modules/teacher-survey/teacher-survey.module';
import { ReferralModule } from './modules/referrals/referral.module';
import { SupportBookingModule } from './modules/support-booking/support-booking.module';
import { HrModule } from './modules/hr/hr.module';
import { IntakeModule } from './modules/intake/intake.module';
import { AutoCallModule } from './modules/auto-call/auto-call.module';
/**
 * Cron jobs (payment reminders, SMS, auto-notifications...) must run in ONE process only,
 * or every copy of the backend sends the same SMS. CRON_ENABLED=true/false decides explicitly;
 * otherwise PM2 cluster mode runs them in instance 0 and a single process always runs them.
 */
function runsCronJobs(): boolean {
  if (process.env.CRON_ENABLED) return process.env.CRON_ENABLED === 'true';
  const instance = process.env.NODE_APP_INSTANCE;
  return instance === undefined || instance === '0';
}

@Module({
  imports: [
    ScheduleModule.forRoot({ cronJobs: runsCronJobs() }),
    SecurityModule,
    BranchesModule,
    ConfigModule.forRoot({
      isGlobal: true,
      load: [appConfig, databaseConfig],
    }),
    JwtModule.registerAsync({
      global: true,
      useFactory: () => ({ secret: jwtSecret(), signOptions: { expiresIn: '1d' } }),
    }),
     SequelizeModule.forRootAsync({
       imports: [ConfigModule],
       inject: [ConfigService],
       useFactory: async (config: ConfigService) => {
         try {
           const isProd = process.env.NODE_ENV === 'production';
           return {
             dialect: 'postgres',
             host: config.get<string>('databaseConfig.host'),
             port: config.get<number>('databaseConfig.port'),
             username: config.get<string>('databaseConfig.user'),
             password: config.get<string>('databaseConfig.password'),
             database: config.get<string>('databaseConfig.dbname'),
               models: [TariffModel, TeacherModel,LevelModel,AdminModel,UserDeviceModel,GroupLessonModel,RedoIncorrectTaskModel,StudentModel,GroupModel,GroupStudentModel,AttendanceModel,UnitModel,ExerciseModel,TaskModel,StudentAnswerModel,ExerciseResultModel,VocabModel,VocabAnswerModel,VocabResultModel,UnitResultModel,StudentCoinsModel,TeacherCoinLogModel,TaskCoinLogModel,ChatRoomModel,ChatMessageModel,MessageStatusModel,ParentModel,ParentStudentModel,RoomModel,PaymentModel,EducationCenterModel,CenterBranchModel,LeadModel,LeadSourceModel,CourseModel,TelegramSettingsModel,TelegramBotModel,TelegramChatModel,TelegramMessageModel,TelegramTemplateModel,TelegramBroadcastModel,AutoNotificationConfigModel,AutoNotificationLogModel,SmsLogModel,SmsTemplateModel,CenterApplicationModel,AuditLogModel,TeacherAttendanceLocationModel,TeacherAttendanceModel,ExpenseModel,ReceiptModel,ReceiptTemplateModel,PrinterModel,AcademySettingModel,PrinterAgentModel,PrinterJobModel,TeacherCommissionModel,TransferHistoryModel],
             // `alter` re-adds every column-level UNIQUE index on each boot (Sequelize bug):
             // it had piled up ~1300 duplicate indexes. Opt in only when a schema change needs it.
             sync: { alter: process.env.DB_SYNC_ALTER === 'true' },
             synchronize: !isProd,
             logging: isProd ? false : console.log,
             autoLoadModels: true,
             pool: {
               // Per process. Several copies share Postgres' max_connections (default 100), so lower it there.
               max: Number(process.env.DB_POOL_MAX) || 20,
               min: 2,
               acquire: 30000,
               idle: 10000,
             },
             // SSL only when asked: a managed/remote Postgres needs it, one on the same server refuses it.
             dialectOptions: process.env.DB_SSL === 'true' ? {
               ssl: { rejectUnauthorized: false },
             } : {},
           };
         } catch (error) {
           console.error(
             'Error occurred while connecting to the database',
             error,
           );
           throw error;
         }
       }
     }),
    ChatModule,
    AdminModule,
    UserDeviceModule,
    AuthModule,
    StudentModule,
    TeacherModule,
    LevelModule,
    UnitModule,
    ExerciseModule,
    TaskModule,
    VocabularyModule,
    GroupModule,
    GroupStudentModule,
    AttendanceModule,
    StudentAnswerModule,
    ExercisesResultModule,
    UnitResultModule,
    VocabResultModule,
    RedoIncorrectTaskModule,
    TasksAnswerModule,
    VocabularyAnswerModule,
    GroupLessonModule,
    StoryModule,
    NewsModule,
    CoinsModule,
    ShopModule,
    NotificationModule,
    ParentModule,
    RoomModule,
    DashboardModule,
    PaymentModule,
    LeadModule,
    LeadFlowModule,
    LeadSourceModule,
    CourseModule,
    TariffModule,
    EducationCenterModule,
    TelegramModule,
    TelegramBotModule,
    AutoNotificationModule,


    AutoCallModule,
    SmsModule,
    CenterApplicationsModule,
    AuditModule,
    RedisModule,
    CacheModule,
    AiModule,
    TeacherAttendanceModule,
    ExpenseModule,
    ReportsModule,
    ReceiptModule,
    PrinterModule,
    AcademySettingsModule,
    PrinterAgentModule,
    TeacherCommissionsModule,
    OnlinePaymentsModule,
    FeaturesModule,
    CoinLedgerModule,
    HomeworkModule,
    LmsModule,
    MockModule,
    IntakeModule,
    VisitsModule,
    PushModule,
    LiveMapModule,
    SpeakingModule,
    TeacherSurveyModule,
    ReferralModule,
    SupportBookingModule,
    HrModule,
  ],
  controllers: [
  ],
})
export class AppModule {}
