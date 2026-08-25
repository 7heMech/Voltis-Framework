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

/**
 * Replaces the adapter's private pg client with a stub that records
 * every `query()` argument — the same one-adapter-knows-pg licence as
 * `readArmedConnectTimeout` above. Resolves a minimal well-formed
 * result so `execute()`'s response handling stays on its happy path.
 */
function installQueryCapture(adapter: PgClientAdapter): { capturedQueryArguments: unknown[] }
{
    const capture = { capturedQueryArguments: [] as unknown[] };

    (adapter as unknown as { client: unknown }).client = {
        query: async function (queryArgument: unknown): Promise<unknown>
        {
            capture.capturedQueryArguments.push(queryArgument);

            return { rows: [], rowCount: 0, fields: [] };
        },
    };

    return capture;
}

describe("PgClientAdapter — client configuration", () => {
    describe("protocol selection", () => {
        test("execute() pins queryMode 'extended' on every statement — zero-parameter text never falls to pg's simple-protocol heuristic", async () => {
            // pg's Query.requiresPreparation() ends with
            // `values.length > 0`, so without the pin a bind-free
            // statement takes the simple protocol — where the server
            // permits statement stacking. The option is the contract;
            // this pin is what keeps a refactor or pg upgrade from
            // dropping it silently.
            const adapter = new PgClientAdapter(buildTarget(null), null, new PgErrorTranslator(), FAKE_TARGET_DESCRIPTION);
            const capture = installQueryCapture(adapter);

            await adapter.execute({ text: "select 1 as probe", parameters: [] });

            expect(capture.capturedQueryArguments).toHaveLength(1);
            expect(capture.capturedQueryArguments[0]).toEqual({
                text: "select 1 as probe",
                values: [],
                queryMode: "extended",
            });
        });

        test("executeRaw() stays the simple-protocol surface — a bare text string, no queryMode pin", async () => {
            const adapter = new PgClientAdapter(buildTarget(null), null, new PgErrorTranslator(), FAKE_TARGET_DESCRIPTION);
            const capture = installQueryCapture(adapter);

            await adapter.executeRaw("select 1; select 2");

            expect(capture.capturedQueryArguments).toEqual(["select 1; select 2"]);
        });
    });

    describe("type-parser wiring — every JSON path into a row is prototype-safe", () => {
        // The constructed client's TypeOverrides is where the adapter's
        // getTypeParser closure lands — reading it back exercises the
        // REAL wiring (pinned map, array wrap, registry fallback)
        // without a socket, under the same one-adapter-knows-pg licence
        // as the seams above.
        function wiredTypeParser(oid: number): (rawValue: string) => unknown
        {
            const adapter = new PgClientAdapter(buildTarget(null), null, new PgErrorTranslator(), FAKE_TARGET_DESCRIPTION);
            const client = (adapter as unknown as {
                client: { _types: { getTypeParser: (oid: number, format: string) => (rawValue: string) => unknown } };
            }).client;

            return client._types.getTypeParser(oid, "text");
        }

        test("jsonb (3802) rides the pinned parser — a planted __proto__ key is stripped before the value leaves the driver", () => {
            const parsed = wiredTypeParser(3802)('{"__proto__": {"polluted": true}, "keep": 1}') as Record<string, unknown>;

            expect(Object.hasOwn(parsed, "__proto__")).toBe(false);
            expect(parsed["keep"]).toBe(1);
        });

        test("jsonb[] (3807) delegates to pg's array parsing WITH the sanitise wrap — elements carry the same strip guarantee", () => {
            // The raw text is the server's array-literal form: each
            // element double-quoted with inner quotes escaped.
            const rawArrayLiteral = String.raw`{"{\"__proto__\": {\"polluted\": true}, \"keep\": 1}","{\"clean\": true}"}`;

            const parsed = wiredTypeParser(3807)(rawArrayLiteral) as Record<string, unknown>[];

            expect(parsed).toHaveLength(2);
            expect(Object.hasOwn(parsed[0], "__proto__")).toBe(false);
            expect(parsed[0]["keep"]).toBe(1);
            expect(parsed[1]).toEqual({ clean: true });
        });
    });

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
