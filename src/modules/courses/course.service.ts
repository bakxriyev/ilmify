import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { CourseModel } from './entities/course.entity';
import { CreateCourseDto, UpdateCourseDto } from './dto/course.dto';

@Injectable()
export class CourseService {
  constructor(
    @InjectModel(CourseModel) private courseModel: typeof CourseModel,
  ) {}

  async findAll(center_id?: number) {
    const where: any = {};
    if (center_id) where.center_id = center_id;
    return this.courseModel.findAll({
      where,
      order: [['name', 'ASC']],
      attributes: ['id', 'center_id', 'name', 'created_at'],
    });
  }

  async findAllByCenterIds(center_ids: number[]) {
    return this.courseModel.findAll({
      where: { center_id: center_ids },
      order: [['name', 'ASC']],
      attributes: ['id', 'center_id', 'name'],
    });
  }

  async findOne(id: number) {
    const course = await this.courseModel.findByPk(id);
    if (!course) throw new NotFoundException('Kurs topilmadi');
    return course;
  }

  async create(dto: CreateCourseDto, center_id?: number) {
    return this.courseModel.create({ ...dto, center_id: center_id || null });
  }

  async update(id: number, dto: UpdateCourseDto) {
    const course = await this.findOne(id);
    await course.update(dto);
    return course;
  }

  async remove(id: number) {
    const course = await this.findOne(id);
    await course.destroy();
    return { message: "Kurs o'chirildi" };
  }
}