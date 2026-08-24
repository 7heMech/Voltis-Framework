import { describe, expect, test } from "bun:test";

import { PgClientAdapter } from "@voltis/modules/Database/Drivers/Postgres/Internal/PgClientAdapter";
import { PgErrorTranslator } from "@voltis/modules/Database/Drivers/Postgres/Internal/PgErrorTranslator";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { ResolvedConnectionTarget } from "@voltis/modules/Database/Types/ResolvedConnectionTarget";

const FAKE_TARGET_DESCRIPTION = "postgres://app_user:***@db.internal:5432/app";

function buildTarget(connectTimeoutMs: number | null): ResolvedConnectionTarget
{
    return {
        connectionName: "primary",
        side: ConnectionSide.Write,
        host: "db.internal",
        port: 5432,
        database: "app",
        username: "app_user",
        password: "secret",
        ssl: null,
        applicationName: "app",
        searchPath: null,
        statementTimeoutMs: null,
        connectTimeoutMs,
    };
}

/**
 * Constructing the adapter builds a real pg Client (no socket opens
 * until connect()), so the armed connect timeout is observable on the
 * client itself. Reading the pg-private `_connectionTimeoutMillis`
 * seam here is deliberate: this file tests the ONE adapter that is
 * allowed to know pg's internals, and the field is where pg 8 records
 * `connectionTimeoutMillis` (0 = never time out, its default).
 */
function readArmedConnectTimeout(adapter: PgClientAdapter): number
{
    const client = (adapter as unknown as { client: { _connectionTimeoutMillis: number } }).client;

    return client._connectionTimeoutMillis;
}

describe("PgClientAdapter — client configuration", () => {
    describe("the connect timeout", () => {
        test("a target's connectTimeoutMs arms pg's own connect deadline — defence in depth under the pool's acquire race", () => {
            const adapter = new PgClientAdapter(
                buildTarget(7_500),
                null,
                new PgErrorTranslator(),
                FAKE_TARGET_DESCRIPTION
            );

            expect(readArmedConnectTimeout(adapter)).toBe(7_500);
        });

        test("a null connectTimeoutMs leaves pg's default in place — 0, meaning the caller owns bounding the connect", () => {
            const adapter = new PgClientAdapter(
                buildTarget(null),
                null,
                new PgErrorTranslator(),
                FAKE_TARGET_DESCRIPTION
            );

            expect(readArmedConnectTimeout(adapter)).toBe(0);
        });
    });
});
