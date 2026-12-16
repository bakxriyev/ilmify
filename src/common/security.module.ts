import { Global, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { GlobalAuthGuard } from '../guards/global-auth.guard';
import { TenantScopeService } from './tenant-scope.service';
import { TenantContextInterceptor } from './tenant-context.interceptor';
import { BranchSchemaService } from './branch-schema.service';

/** Authentication on every route + automatic center isolation on every query. */
@Global()
@Module({
  providers: [
    BranchSchemaService,
    TenantScopeService,
    { provide: APP_GUARD, useClass: GlobalAuthGuard },
    { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
  ],
})
export class SecurityModule {}
