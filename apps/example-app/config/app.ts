import { env } from 'voltis/config';
import type { ApplicationEnvironment } from 'voltis/config';

// The defaults below mirror env.schema.ts so `appConfig` is always fully typed,
// even when a variable is missing from .env. The schema remains the source of
// truth — change defaults there first and keep these in sync.
export const appConfig = {
    name: env<string>('APP_NAME', 'Voltis Example Application'),
    environment: env<ApplicationEnvironment>('APP_ENV', 'development'),
    debug: env<boolean>('APP_DEBUG', false),
    hostname: env<string>('APP_HOSTNAME', '0.0.0.0'),
    port: env<number>('APP_PORT', 80),
    url: env<string>('APP_URL', 'http://localhost:3000'),
    timezone: env<string>('APP_TIMEZONE', 'UTC'),
    locale: env<string>('APP_LOCALE', 'en'),
    // TODO: key — application encryption key, added when Security module lands
};
