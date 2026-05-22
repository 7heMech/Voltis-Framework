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
    url: env<string>('APP_URL', 'http://127.0.0.1:80'),
    timezone: env<string>('APP_TIMEZONE', 'UTC'),
    // Currently affects Intl-mediated date/number formatting only
    // (month names, date ordering, decimal separators). Full i18n
    // message translation is not yet implemented — setting this to a
    // non-English locale will not translate any app output.
    locale: env<string>('APP_LOCALE', 'en-GB'),
    // Application root key — the secret every encryption-module
    // derivation is HKDF'd from. Mandatory in every environment;
    // boot fails loud if missing or empty. Generate with the future
    // `voltis key:generate` CLI, or manually with:
    //   bun -e "console.log('base64:'+require('crypto').randomBytes(32).toString('base64'))"
    key: env<string>('APP_KEY', ''),
    // Comma-separated list of rotated-out APP_KEY values. Lets the
    // Encryption module transparently decrypt payloads encrypted
    // under an earlier key via O(1) kid lookup — no trial decrypts.
    previousKeys: env<string>('APP_PREVIOUS_KEYS', ''),
};
