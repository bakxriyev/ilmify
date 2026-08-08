import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { CourseModel } from './entities/course.entity';
import { CourseService } from './course.service';
import { CourseController } from './course.controller';
import { EducationCenterModule } from '../education-centers/education-center.module';

@Module({
  imports: [SequelizeModule.forFeature([CourseModel]), EducationCenterModule],
  controllers: [CourseController],
  providers: [CourseService],
  exports: [CourseService],
})
export class CourseModule {}