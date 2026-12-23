import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { Client, VisitRole, VisitsService } from './visits.service';

const SIGN_IN = /^\/(api\/student-auth\/(login|telegram)|teachers\/login|parents\/login)\/?$/;
const ROLES: VisitRole[] = ['student', 'teacher', 'parent'];

/**
 * Who is calling: the store apps name themselves ("ios/1.1.0"); older installs are recognised by
 * the HTTP library of React Native. Everything else is a browser.
 */
export function clientOf(req: any): Client {
  const own = /^(ios|android)\/([\w.]{1,16})$/.exec(String(req.headers?.['x-ilmify-app'] || ''));
  if (own) return { platform: 'app', os: own[1], version: own[2] };
  const ua = String(req.headers?.['user-agent'] || '');
  if (/^okhttp/i.test(ua)) return { platform: 'app', os: 'android', version: null };
  if (/CFNetwork/i.test(ua) && !/Mozilla/i.test(ua)) return { platform: 'app', os: 'ios', version: null };
  const os = /iPhone|iPad/i.test(ua) ? 'ios' : /Android/i.test(ua) ? 'android' : /Windows|Macintosh|Linux/i.test(ua) ? 'desktop' : null;
  return { platform: 'web', os, version: null };
}

/**
 * Counts who comes in, without asking the clients for anything new:
 * - every successful sign-in, from the site or the app;
 * - every use of the app while signed in (the phone suspends it in the background, so a request
 *   means a person is there). Browsers keep polling in forgotten tabs, so the site reports its own
 *   visits through POST /visits/ping, only while the page is visible.
 */
@Injectable()
export class VisitsInterceptor implements NestInterceptor {
  constructor(private readonly visits: VisitsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest();
    const path = String(req.path || '').split('?')[0];

    if (req.method === 'POST' && SIGN_IN.test(path)) {
      return next.handle().pipe(
        tap((body: any) => {
          if (!body?.access_token) return;
          const role = ROLES.find((r) => body[r]?.id);
          if (role) void this.visits.touch(role, Number(body[role].id), clientOf(req), true);
        }),
      );
    }

    const kind = req.user?.principal as VisitRole;
    if (ROLES.includes(kind)) {
      const client = clientOf(req);
      if (client.platform === 'app') void this.visits.touch(kind, Number(req.user.sub ?? req.user.id), client);
    }
    return next.handle();
  }
}
