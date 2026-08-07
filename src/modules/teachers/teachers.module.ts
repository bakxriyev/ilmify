import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { TeacherController } from './teachers.controller';
import { TeacherService } from './teachers.service';
import { TeacherModel } from './model/teacher.model';
import { GroupModel } from '../groups/model/group.entity';
import { GroupStudentModel } from '../group_student_model';
import { RoomModel } from '../rooms/entities/room.entity';
import { StudentModel } from '../students/model/student.entity';
import { PaymentModel } from '../payments/entities/payment.entity';
import { GroupLessonModel } from '../group-lesson/entities/group-lesson.entity';

@Module({
  imports: [
    SequelizeModule.forFeature([TeacherModel, GroupModel, GroupStudentModel, RoomModel, StudentModel, PaymentModel, GroupLessonModel]),
  ],
  controllers: [TeacherController],
  providers: [TeacherService],
  exports: [TeacherService],
})
export class TeacherModule {}