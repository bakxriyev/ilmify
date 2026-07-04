import { IsNumber, IsOptional, Min, Max } from 'class-validator';

export class CreateTeacherCommissionDto {
  @IsNumber()
  teacher_id: number;

  @IsNumber()
  @Min(0)
  @Max(100)
  percentage: number;

  @IsOptional()
  @IsNumber()
  center_id?: number;
}
