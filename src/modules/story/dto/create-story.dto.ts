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

  /** A post or reel link instead of a file. */
  @IsString()
  @IsOptional()
  instagram_url?: string;
}