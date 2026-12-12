// src/modules/story/dto/create-story.dto.ts
import { IsString, IsOptional } from 'class-validator';

export class CreateStoryDto {
  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  media_url?: string; 
}