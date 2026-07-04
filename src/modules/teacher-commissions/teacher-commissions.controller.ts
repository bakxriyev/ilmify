import { Controller, Get, Post, Body, Patch, Param, Delete, ParseIntPipe, Query, Req } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { TeacherCommissionsService } from './teacher-commissions.service';
import { CreateTeacherCommissionDto } from './dto/create-teacher-commission.dto';
import { UpdateTeacherCommissionDto } from './dto/update-teacher-commission.dto';

@ApiTags('Teacher Commissions')
@Controller('teacher-commissions')
export class TeacherCommissionsController {
  constructor(private readonly service: TeacherCommissionsService) {}

  @Get()
  @ApiOperation({ summary: 'Barcha ustoz komissiyalarini olish' })
  findAll(@Req() req?: any) {
    return this.service.findAll(req?.center_id);
  }

  @Get('salaries')
  @ApiOperation({ summary: 'Ustozlarning oylik maoshlarini hisoblash (teacher_id optional)' })
  calculateSalaries(
    @Query('month', ParseIntPipe) month: number,
    @Query('year', ParseIntPipe) year: number,
    @Query('teacher_id') teacherId?: number,
    @Req() req?: any,
  ) {
    if (teacherId) {
      return this.service.calculateTeacherSalary(Number(teacherId), month, year, req?.center_id);
    }
    return this.service.calculateSalaries(month, year, req?.center_id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Bitta komissiyani olish' })
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.service.findOne(id);
  }

  @Post()
  @ApiOperation({ summary: 'Ustoz komissiyasini yaratish/yangilash' })
  create(@Body() dto: CreateTeacherCommissionDto, @Req() req?: any) {
    if (req?.center_id) (dto as any).center_id = req.center_id;
    return this.service.create(dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Komissiyani tahrirlash' })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateTeacherCommissionDto) {
    return this.service.update(id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Komissiyani o\'chirish' })
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.service.remove(id);
  }
}
