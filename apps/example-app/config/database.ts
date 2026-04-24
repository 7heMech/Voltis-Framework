import { env } from 'voltis/config';

// TODO: finalise the connection shape once voltis/database lands and exposes its own types.
// Declare the env vars (DB_HOST, DB_PORT, etc.) in env.schema.ts when they become required.
export const databaseConfig = {
    default: env<string>('DB_CONNECTION', 'postgres'),
    connections: {
        postgres: {
            driver: 'postgres',
            host: env<string>('DB_HOST', 'localhost'),
            port: env<number>('DB_PORT', 5432),
            database: env<string>('DB_DATABASE', ''),
            username: env<string>('DB_USERNAME', ''),
            password: env<string>('DB_PASSWORD', ''),
        },
    },
};
