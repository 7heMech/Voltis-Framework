import { defineEnvSchema } from 'voltis/config';

export const envSchema = defineEnvSchema({
    APP_NAME: {
        type: 'string',
        default: 'Voltis Example Application',
    },
    APP_ENV: {
        type: 'enum',
        values: ['development', 'production', 'test'] as const,
        default: 'development',
    },
    APP_DEBUG: {
        type: 'boolean',
        default: false,
    },
    APP_HOSTNAME: {
        type: 'string',
        default: '0.0.0.0',
    },
    APP_PORT: {
        type: 'number',
        default: 80,
    },
    APP_URL: {
        type: 'string',
        default: 'http://127.0.0.1:80',
    },
    APP_TIMEZONE: {
        type: 'string',
        default: 'UTC',
    },
    APP_LOCALE: {
        type: 'string',
        default: 'en-GB',
    },

    // Logging — minimum level for log output (overrides config/logging.ts default)
    LOG_LEVEL: {
        type: 'enum',
        values: ['silent', 'debug', 'info', 'notice', 'warn', 'error', 'fatal'] as const,
        default: 'info',
    },

    // Hashing — password algorithm + pepper + per-host calibration
    APP_HASH_DRIVER: {
        type: 'enum',
        values: ['argon2id', 'bcrypt', 'scrypt', 'pbkdf2'] as const,
        default: 'argon2id',
    },
    APP_HASH_PEPPER:    { type: 'string',  optional: true },
    APP_HASH_CALIBRATE: { type: 'boolean', default: false },
    APP_HASH_LEGACY_WARN: { type: 'boolean', default: true },

    // Database — optional until voltis/database lands
    DB_CONNECTION: { type: 'string',  optional: true },
    DB_HOST:       { type: 'string',  optional: true },
    DB_PORT:       { type: 'number',  optional: true },
    DB_DATABASE:   { type: 'string',  optional: true },
    DB_USERNAME:   { type: 'string',  optional: true },
    DB_PASSWORD:   { type: 'string',  optional: true },

    // Mail — optional until the mail module lands
    MAIL_MAILER:       { type: 'string',  optional: true },
    MAIL_HOST:         { type: 'string',  optional: true },
    MAIL_PORT:         { type: 'number',  optional: true },
    MAIL_USERNAME:     { type: 'string',  optional: true },
    MAIL_PASSWORD:     { type: 'string',  optional: true },
    MAIL_FROM_ADDRESS: { type: 'string',  optional: true },
    MAIL_FROM_NAME:    { type: 'string',  optional: true },
});
