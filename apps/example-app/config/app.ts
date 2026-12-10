import { env } from 'voltis/config';
import type { ApplicationEnvironment } from 'voltis/config';

/**
 * The defaults below mirror env.schema.ts so `appConfig` is always fully typed,
 * even when a variable is missing from .env. The schema remains the source of
 * truth — change defaults there first and keep these in sync.
 *
 * One field intentionally has NO call-site fallback: `key` (APP_KEY). The
 * schema declares it required (no `optional: true`, no `default`), so the
 * env validator rejects empty values at boot before this file is even
 * evaluated. A call-site fallback of `''` would be unreachable dead code AND
 * misleading — it'd suggest to a reader that an empty key is a live runtime
 * path when in fact the schema kills boot first. The schema is the sole
 * enforcement point for required keys.
 */
export const appConfig = {
    name: env<string>('APP_NAME', 'Voltis Example Application'),
    environment: env<ApplicationEnvironment>('APP_ENV', 'development'),
    debug: env<boolean>('APP_DEBUG', false),
    hostname: env<string>('APP_HOSTNAME', '0.0.0.0'),
    port: env<number>('APP_PORT', 80),
    url: env<string>('APP_URL', 'http://127.0.0.1:80'),
    /**
     * Graceful-shutdown tuning — both values optional; an unset key falls
     * through to the framework defaults (10s drain, 30s ceiling), which
     * stay authoritative in one place. httpDrainTimeoutMs: one shared
     * window for ALL in-flight HTTP requests collectively to finish once
     * shutdown begins — not a per-request allowance (0 = no window, abort
     * immediately).
     * timeoutMs: the overall force-exit ceiling for the whole shutdown
     * sequence. Keep your orchestrator's grace period ABOVE timeoutMs so
     * the framework, not a forced kill, ends the process.
     */
    shutdown: {
        httpDrainTimeoutMs: env<number>('APP_SHUTDOWN_HTTP_DRAIN_TIMEOUT_MS'),
        timeoutMs: env<number>('APP_SHUTDOWN_TIMEOUT_MS'),
    },
    /**
     * What a served application or a queue worker does when a promise is
     * rejected and nothing handles it: a call that was not awaited, whose
     * rejection nothing caught.
     * 'log': the rejection is logged as an error and the process continues.
     * 'exit': it is treated as an uncaught exception always is: logged as
     * fatal, then a graceful shutdown and exit code 1.
     */
    unhandledRejections: 'log',
    timezone: env<string>('APP_TIMEZONE', 'UTC'),
    /**
     * Currently affects Intl-mediated date/number formatting only
     * (month names, date ordering, decimal separators). Full i18n
     * message translation is not yet implemented — setting this to a
     * non-English locale will not translate any app output.
     */
    locale: env<string>('APP_LOCALE', 'en-GB'),
    /**
     * Application root key — the secret every encryption-module
     * derivation is HKDF'd from. Required by env.schema.ts; boot
     * fails loud if missing or empty (see the schema-is-the-sole-
     * enforcement-point note above for why there's no call-site
     * fallback here). Generate with `bun voltis key:generate`
     * (rotate later with `bun voltis key:rotate`), or manually with:
     *   bun -e "console.log('base64:'+require('crypto').randomBytes(32).toString('base64'))"
     */
    key: env<string>('APP_KEY'),
    /**
     * Comma-separated list of rotated-out APP_KEY values. Lets the
     * Encryption module transparently decrypt payloads encrypted
     * under an earlier key via O(1) kid lookup — no trial decrypts.
     */
    previousKeys: env<string>('APP_PREVIOUS_KEYS', ''),
};
