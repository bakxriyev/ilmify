import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { LeadStatus } from '../entities/lead.entity';

export class CreateLeadDto {
  @ApiProperty() first_name: string;
  @ApiProperty() last_name: string;
  @ApiProperty() phone_number: string;
  @ApiPropertyOptional() comment?: string;
  @ApiPropertyOptional() courses?: string;
  @ApiPropertyOptional() source_id?: number;
  @ApiPropertyOptional() source_platform?: string;
}

export class CreatePublicLeadDto {
  @ApiProperty() first_name: string;
  @ApiProperty() last_name: string;
  @ApiProperty() phone_number: string;
  @ApiPropertyOptional() comment?: string;
  @ApiPropertyOptional() courses?: string;
  @ApiPropertyOptional() source_id?: number;
  @ApiPropertyOptional() source_platform?: string;
  @ApiPropertyOptional() center_id?: number;
  @ApiPropertyOptional() token?: string;
}

export class UpdateLeadDto {
  @ApiPropertyOptional() status?: LeadStatus;
  @ApiPropertyOptional() notes?: string;
  @ApiPropertyOptional() callback_date?: string;
  @ApiPropertyOptional() contacted_at?: string;
}

/** A lead goes into a group, for a trial lesson or to study. */
export class LeadGroupDto {
  @ApiProperty() group_id: number;
  /** YYYY-MM-DD: the trial lesson, or the first day of study. Today when empty. */
  @ApiPropertyOptional() date?: string;
  @ApiPropertyOptional() note?: string;
  /** This student is the lead: answers "the phone belongs to someone". */
  @ApiPropertyOptional() student_id?: number;
  @ApiPropertyOptional() first_name?: string;
  @ApiPropertyOptional() last_name?: string;
  @ApiPropertyOptional() phone_number?: string;
}
