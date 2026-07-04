import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { TeacherCommissionsController } from './teacher-commissions.controller';
import { TeacherCommissionsService } from './teacher-commissions.service';
import { TeacherCommissionModel } from './entities/teacher-commission.entity';
import { TeacherModel } from '../teachers';
import { PaymentModel } from '../payments/entities/payment.entity';
import { GroupModel } from '../groups/model/group.entity';
import { StudentModel } from '../students/model/student.entity';
import { GroupStudentModel } from '../group_student_model';

@Module({
  imports: [
    SequelizeModule.forFeature([TeacherCommissionModel, TeacherModel, PaymentModel, GroupModel, StudentModel, GroupStudentModel]),
  ],
  controllers: [TeacherCommissionsController],
  providers: [TeacherCommissionsService],
  exports: [TeacherCommissionsService],
})
export class TeacherCommissionsModule {}
