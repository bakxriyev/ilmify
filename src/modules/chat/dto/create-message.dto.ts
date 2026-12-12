import { Type } from "class-transformer";
import {
  IsIn,
  IsOptional,
  IsString,
  IsEnum,
  IsNumber,
  MinLength,
  MaxLength,
} from "class-validator";
import { ApiPropertyOptional, ApiProperty } from "@nestjs/swagger";
import { MessageType } from "../entities/chat-message.entity";

export class CreateMessageDto {
  @ApiProperty({ description: "Xabar matni" })
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  text: string;

  @ApiPropertyOptional({ enum: MessageType, default: MessageType.TEXT })
  @IsOptional()
  @IsEnum(MessageType)
  message_type?: MessageType;

  @ApiPropertyOptional({ description: "Javob berilayotgan xabar ID" })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  reply_to_id?: number;
}

export class UploadFileDto {
  @ApiPropertyOptional({ description: "Xabar matni (ixtiyoriy)" })
  @IsOptional()
  @IsString()
  text?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  reply_to_id?: number;
}

export const REACTIONS = ["👍", "❤️", "😂", "🔥", "👏", "😮", "😢", "🙏"];

export class ReactDto {
  @ApiProperty({ enum: REACTIONS })
  @IsIn(REACTIONS)
  emoji: string;
}

export class DirectDto {
  @ApiPropertyOptional({ description: "O'qituvchi uchun: o'quvchi ID; o'quvchi uchun: o'qituvchi ID (ixtiyoriy)" })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  peer_id?: number;
}

export class MarkReadDto {
  @ApiProperty({ description: "Oxirgi o'qilgan xabar ID" })
  @IsNumber()
  last_message_id: number;
}

export class EditMessageDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  text: string;
}

export class PinDto {
  @ApiPropertyOptional({ description: "Mahkamlanadigan xabar ID; bo'sh bo'lsa olib tashlanadi" })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  message_id?: number | null;
}
