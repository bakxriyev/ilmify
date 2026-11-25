import { Public } from '../../common/public.decorator';
import { Controller, Get, Post, Patch, Delete, Body, Param, Req, NotFoundException } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { CourseService } from './course.service';
import { CreateCourseDto, UpdateCourseDto } from './dto/course.dto';
import { EducationCenterService } from '../education-centers/education-center.service';

@ApiTags('Courses')
@Controller('courses')
export class CourseController {
  constructor(
    private readonly service: CourseService,
    private readonly centerService: EducationCenterService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Barcha kurslar' })
  findAll(@Req() req?: any) {
    return this.service.findAll(req?.center_id);
  }

  @Public()
  @Get('public/center/:token')
  @ApiOperation({ summary: 'Token orqali markaz kurslari (public, auth kerak emas)' })
  async findByCenterToken(@Param('token') token: string) {
    const center = await this.centerService.findByToken(token);
    if (!center) throw new NotFoundException('Markaz topilmadi');
    return this.service.findAll(center.id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Bitta kurs' })
  findOne(@Param('id') id: string) {
    return this.service.findOne(Number(id));
  }

  @Post()
  @ApiOperation({ summary: 'Yangi kurs yaratish' })
  create(@Body() dto: CreateCourseDto, @Req() req?: any) {
    return this.service.create(dto, req?.center_id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Kursni yangilash' })
  update(@Param('id') id: string, @Body() dto: UpdateCourseDto) {
    return this.service.update(Number(id), dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: "Kursni ochirish" })
  remove(@Param('id') id: string) {
    return this.service.remove(Number(id));
  }
}