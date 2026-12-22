import { IsString, IsNotEmpty, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class ParentLoginDto {
  @ApiProperty({ example: '+998901234567' })
  @IsString()
  @IsNotEmpty()
  phone_number: string;

  @ApiProperty({ example: 'password123' })
  @IsString()
  @IsNotEmpty()
  @MinLength(4)
  password: string;
}

export class CreateParentDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  first_name: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  last_name: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  phone_number: string;

  @ApiProperty({ required: false })
  phone_number2?: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MinLength(4)
  password: string;

  @ApiProperty({ required: false })
  photo?: string;
}

export class UpdateParentDto {
  @ApiProperty({ required: false })
  first_name?: string;

  @ApiProperty({ required: false })
  last_name?: string;

  @ApiProperty({ required: false })
  phone_number?: string;

  /** An empty string removes the second number. */
  @ApiProperty({ required: false })
  phone_number2?: string;

  @ApiProperty({ required: false })
  photo?: string;
}

export class UpdateParentPasswordDto {
  @ApiProperty()
  @IsString()
  @MinLength(4, { message: 'Parol kamida 4 belgidan iborat boʻlsin' })
  password: string;
}

export class LinkStudentDto {
  @ApiProperty()
  student_id: number;
}
