import { Global, Module } from '@nestjs/common';
import { LeadFlowService } from './lead-flow.service';

/** Global: trials and memberships change in several modules, and every one of them must move the lead. */
@Global()
@Module({ providers: [LeadFlowService], exports: [LeadFlowService] })
export class LeadFlowModule {}
