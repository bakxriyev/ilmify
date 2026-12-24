import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { LeadController } from './lead.controller';
import { LeadFormController } from './lead-form.controller';
import { LeadService } from './lead.service';
import { LeadModel } from './entities/lead.entity';
import { LeadSourceModel } from '../lead-sources/entities/lead-source.entity';
import { LeadSourceService } from '../lead-sources/lead-source.service';
import { IntakeModule } from '../intake/intake.module';
import { EducationCenterModule } from '../education-centers/education-center.module';

@Module({
  imports: [
    SequelizeModule.forFeature([LeadModel, LeadSourceModel]),
    EducationCenterModule,
    IntakeModule,
  ],
  controllers: [LeadController, LeadFormController],
  providers: [LeadService, LeadSourceService],
  exports: [LeadService],
})
export class LeadModule {}
