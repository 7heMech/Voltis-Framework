// Composed over `minimal-app` as `config/database.ts`.
import { BootCheckMode } from "#voltis/modules/Database/Types/BootCheckMode";
import type { DatabaseConfigShape } from "#voltis/modules/Database/Config/DatabaseConfig";

/**
 * A connection whose target is a refused socket: port 1 on loopback
 * answers with an immediate ECONNREFUSED, so a `bootCheck: "require"`
 * boot fails deterministically in milliseconds — no server, no
 * timeout wait.
 */
export const databaseConfig: DatabaseConfigShape = {
    default: "primary",
    bootCheck: BootCheckMode.Require,
    bootCheckTimeoutMs: 2_000,
    connections: {
        primary: {
            driver: "postgres",
            host: "127.0.0.1",
            port: 1,
            database: "never_reachable",
            username: "nobody",
        },
    },
};
