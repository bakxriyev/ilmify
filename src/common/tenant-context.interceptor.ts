import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { tenantStorage } from './tenant-context';

/**
 * Runs the route handler (and everything it awaits) inside the tenant context
 * GlobalAuthGuard resolved for this request, so the Sequelize hooks see the
 * caller's center on every query, including after body parsing and awaits.
 */
@Injectable()
export class TenantContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.getType() !== 'http') return next.handle();
    const store = context.switchToHttp().getRequest().tenant ?? {};
    return new Observable((subscriber) =>
      tenantStorage.run(store, () => {
        const sub = next.handle().subscribe(subscriber);
        return () => sub.unsubscribe();
      }),
    );
  }
}
