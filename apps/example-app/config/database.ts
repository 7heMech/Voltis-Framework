import { env } from 'voltis/config';

// TODO: finalise the connection shape once voltis/database lands and exposes its own types.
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
