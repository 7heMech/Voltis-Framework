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
        default: 'en',
    },
});
