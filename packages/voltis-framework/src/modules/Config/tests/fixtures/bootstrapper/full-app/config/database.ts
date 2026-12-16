import { env } from "#voltis/modules/Config/Helpers/env";

export const databaseConfig = {
    default: env<string>("DB_CONNECTION", "postgres"),
    connections: {
        postgres: {
            host: env<string>("DB_HOST", "localhost"),
        },
    },
};
