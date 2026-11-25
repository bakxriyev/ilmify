import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'auth:isPublic';
export const ALLOW_SERVICE_KEY = 'auth:allowService';
export const SUPER_ADMIN_ONLY_KEY = 'auth:superAdminOnly';

/** No authentication required (login, public forms, receipt verification). */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** Internal services (the Telegram bot) may call this route with the `x-service-key` header. */
export const AllowService = () => SetMetadata(ALLOW_SERVICE_KEY, true);

/** Only the platform super admin may call this route. */
export const SuperAdminOnly = () => SetMetadata(SUPER_ADMIN_ONLY_KEY, true);
