import { describe, expect, test } from "bun:test";

import { Instant } from "@voltis/modules/DateTime/Instant";
import { IsoPrecision } from "@voltis/modules/DateTime/Types/IsoPrecision";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { DecodedServerText } from "@voltis/modules/Database/Drivers/DecodedServerText";
import { PgClientAdapter } from "@voltis/modules/Database/Drivers/Postgres/Internal/PgClientAdapter";
import { PgErrorTranslator } from "@voltis/modules/Database/Drivers/Postgres/Internal/PgErrorTranslator";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { UnrepresentableTemporalValueError } from "@voltis/modules/Database/Errors/UnrepresentableTemporalValueError";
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

/**
 * Replaces the adapter's private pg client with a stub whose `end()`
 * the test settles by hand, and whose socket destroy resolves that
 * same end — the real shape, where destroying the stream is what
 * finally settles a graceful end the peer never answered.
 */
function installCloseCapture(adapter: PgClientAdapter, options: { readonly settlesImmediately: boolean }): {
    destroyCount: () => number;
    settleEnd: () => void;
}
{
    let destroyCalls = 0;
    let settleEnd: () => void = (): void => undefined;
    const ending = options.settlesImmediately
        ? Promise.resolve()
        : new Promise<void>((resolveEnd) => { settleEnd = resolveEnd; });

    (adapter as unknown as { client: unknown }).client = {
        end: (): Promise<void> => ending,
        connection: {
            stream: {
                destroy: (): void =>
                {
                    destroyCalls += 1;
                    settleEnd();
                },
            },
        },
    };

    return { destroyCount: (): number => destroyCalls, settleEnd: (): void => settleEnd() };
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

    describe("the validation ping's read timeout", () => {
        // A ping probes exactly the socket state (peer reset, NAT idle
        // eviction) where the write blocks on TCP retransmission for
        // minutes. The pool bounds the wait with its acquire-window
        // race; the per-query `query_timeout` here is the defence in
        // depth beneath it — pg rejects at the deadline and destroys an
        // already-sent query's stream — mirroring how
        // `connectionTimeoutMillis` sits beneath the creation race.

        test("ping() carries a per-query query_timeout equal to connectTimeoutMs — proving a session alive gets the same budget as establishing one", async () => {
            const adapter = new PgClientAdapter(buildTarget(5_000), null, new PgErrorTranslator(), FAKE_TARGET_DESCRIPTION);
            const capture = installQueryCapture(adapter);

            await adapter.ping();

            expect(capture.capturedQueryArguments).toEqual([{ text: "select 1", query_timeout: 5_000 }]);
        });

        test("a null connectTimeoutMs omits the ping's query_timeout — the backstop exists exactly when the connect backstop does", async () => {
            const adapter = new PgClientAdapter(buildTarget(null), null, new PgErrorTranslator(), FAKE_TARGET_DESCRIPTION);
            const capture = installQueryCapture(adapter);

            await adapter.ping();

            expect(capture.capturedQueryArguments).toEqual([{ text: "select 1" }]);
            expect(Object.hasOwn(capture.capturedQueryArguments[0] as object, "query_timeout")).toBe(false);
        });

        test("execute() carries NO client-side query_timeout — bounding real queries is the server-side statement_timeout setting's job", async () => {
            const adapter = new PgClientAdapter(buildTarget(5_000), null, new PgErrorTranslator(), FAKE_TARGET_DESCRIPTION);
            const capture = installQueryCapture(adapter);

            await adapter.execute({ text: "select 1 as probe", parameters: [] });

            expect(Object.hasOwn(capture.capturedQueryArguments[0] as object, "query_timeout")).toBe(false);
        });
    });

    describe("the session reset rides the same housekeeping timeout", () => {
        // The pool awaits resetSession() on the releasing caller's
        // stack, over a socket of unknown health. Regression: the
        // reset used to go through executeRaw's bare text — no
        // query_timeout at all — making release an unbounded round
        // trip a wedged socket could hold open for the OS TCP timeout.

        test("resetSession() carries the per-query query_timeout on BOTH statements — the DISCARD and the search_path replay", async () => {
            const adapter = new PgClientAdapter(
                buildTarget(5_000),
                null,
                new PgErrorTranslator(),
                FAKE_TARGET_DESCRIPTION,
                'set search_path to "app"'
            );
            const capture = installQueryCapture(adapter);

            await adapter.resetSession();

            expect(capture.capturedQueryArguments).toEqual([
                { text: "discard all", query_timeout: 5_000 },
                { text: 'set search_path to "app"', query_timeout: 5_000 },
            ]);
        });

        test("a null connectTimeoutMs omits the reset's query_timeout — and with no configured search_path only the DISCARD is sent", async () => {
            const adapter = new PgClientAdapter(buildTarget(null), null, new PgErrorTranslator(), FAKE_TARGET_DESCRIPTION);
            const capture = installQueryCapture(adapter);

            await adapter.resetSession();

            expect(capture.capturedQueryArguments).toEqual([{ text: "discard all" }]);
            expect(Object.hasOwn(capture.capturedQueryArguments[0] as object, "query_timeout")).toBe(false);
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

        test("date (1082) rides the pinned parser through the wiring — a LocalDate, in every process timezone", () => {
            const parsed = wiredTypeParser(1082)("2026-08-26");

            expect(parsed).toBeInstanceOf(LocalDate);
            expect((parsed as LocalDate).toIso()).toBe("2026-08-26");
        });

        test("date[] (1182) delegates to pg's array parsing WITH the temporal wrap — elements become LocalDates, NULL preserved", () => {
            // Regression: the delegated elements are pg's local-midnight
            // Dates — exactly the deployment-timezone shape the scalar
            // pin removed; the wrap maps them onto the same primitive so
            // no temporal read path escapes the contract.
            const parsed = wiredTypeParser(1182)("{2026-08-26,NULL,2024-02-29}") as readonly (LocalDate | null)[];

            expect(parsed).toHaveLength(3);
            expect(parsed[0]?.toIso()).toBe("2026-08-26");
            expect(parsed[1]).toBe(null);
            expect(parsed[2]?.toIso()).toBe("2024-02-29");
        });

        test("time[] (1183) delegates as strings and converts through the scalar parser — LocalTime elements", () => {
            const parsed = wiredTypeParser(1183)("{13:45:00.123456}") as readonly LocalTime[];

            expect(parsed[0]).toBeInstanceOf(LocalTime);
            expect(parsed[0].toIso({ precision: IsoPrecision.Milliseconds })).toBe("13:45:00.123");
        });

        test("an infinity element inside date[] fails loud through the wiring — arrays refuse what scalars refuse", () => {
            expect(() => wiredTypeParser(1182)("{infinity}")).toThrow(UnrepresentableTemporalValueError);
        });

        test.each([
            ["text[] (1009), pg's own array parsing", 1009, "[0:0]={owner}"],
            ["jsonb[] (3807), after the sanitise wrap", 3807, String.raw`[0:0]={"{\"keep\": 1}"}`],
            ["date[] (1182), after the temporal wrap", 1182, "[0:0]={2026-08-26}"],
        ])("%s keeps the text of an array with explicit bounds beside the array the row holds", (_reason, oid, serverText) => {
            const parsed = wiredTypeParser(oid)(serverText);

            expect(Array.isArray(parsed)).toBe(true);
            expect(DecodedServerText.serverTextOf(parsed)).toBe(serverText);
        });

        test.each([
            ["jsonb (3802), a document a key was stripped from", 3802, '{"scope": "safe", "__proto__": {"role": "admin"}}'],
            ["jsonb[] (3807), an element a key was stripped from", 3807, String.raw`{"{\"__proto__\": {\"role\": \"admin\"}}"}`],
            ["jsonb (3802), a number past a double's precision", 3802, '{"n": 12345678901234567890}'],
            ["jsonb[] (3807), an element's number past a double's precision", 3807, String.raw`{"{\"n\": 12345678901234567890}","{\"n\": 1}"}`],
        ])("%s keeps the server's text beside the stripped value", (_reason, oid, serverText) => {
            expect(DecodedServerText.serverTextOf(wiredTypeParser(oid)(serverText))).toBe(serverText);
        });

        test("an array with the default bounds, and a pinned jsonb array document, keep no text", () => {
            expect(DecodedServerText.serverTextOf(wiredTypeParser(1009)("{owner}"))).toBe(null);
            expect(DecodedServerText.serverTextOf(wiredTypeParser(3802)("[1,2]"))).toBe(null);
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

    describe("the startup options pins", () => {
        test("client_encoding=UTF8 and datestyle=ISO both travel in the startup options — negotiated, never left to the server", () => {
            // datestyle matters because the pinned temporal parsers
            // read ISO text forms; a server defaulted to another
            // datestyle would emit forms they rightly refuse.
            const adapter = new PgClientAdapter(
                buildTarget(null),
                null,
                new PgErrorTranslator(),
                FAKE_TARGET_DESCRIPTION
            );
            const connectionParameters = (adapter as unknown as {
                client: { connectionParameters: { options: string } };
            }).client.connectionParameters;

            expect(connectionParameters.options).toBe("-c client_encoding=UTF8 -c datestyle=ISO");
        });
    });

    describe("outgoing bind serialisation — datetime primitives become native temporal literals, never JSON", () => {
        test("each primitive binds as its ISO text form, arrays recurse, and Date / plain objects pass through untouched", async () => {
            // Regression: pg's prepareValue serialises unknown objects
            // as JSON.stringify — with toJSON() on the primitives that
            // would bind a QUOTED string into a temporal column. The
            // adapter serialises them first; the plain object stays
            // untouched because the JSON path is exactly right for
            // json / jsonb binds.
            const adapter = new PgClientAdapter(buildTarget(null), null, new PgErrorTranslator(), FAKE_TARGET_DESCRIPTION);
            const capture = installQueryCapture(adapter);
            const boundDate = new Date(Date.UTC(2026, 7, 26));
            const boundDocument = { starts: LocalDate.of(2026, 8, 26) };

            await adapter.execute({
                text: "insert into events values ($1, $2, $3, $4, $5, $6, $7)",
                parameters: [
                    Instant.fromIso("2026-08-26T13:45:00.123Z"),
                    LocalDate.of(2026, 8, 26),
                    LocalDateTime.of(2026, 8, 26, 13, 45, 0, 123),
                    LocalTime.of(13, 45, 0, 123),
                    [LocalDate.of(2026, 8, 27), null],
                    boundDate,
                    boundDocument,
                ],
            });

            const capturedQuery = capture.capturedQueryArguments[0] as { values: unknown[] };

            expect(capturedQuery.values[0]).toBe("2026-08-26T13:45:00.123Z");
            expect(capturedQuery.values[1]).toBe("2026-08-26");
            expect(capturedQuery.values[2]).toBe("2026-08-26T13:45:00.123");
            expect(capturedQuery.values[3]).toBe("13:45:00.123");
            expect(capturedQuery.values[4]).toEqual(["2026-08-27", null]);
            expect(capturedQuery.values[5]).toBe(boundDate);
            expect(capturedQuery.values[6]).toBe(boundDocument);
        });

        test("an Instant past the year 9999 binds unsigned, as Postgres writes such a year, and every other year as it is", async () => {
            // Regression: an Instant past 9999 writes ISO 8601's expanded
            // year (`+010000-…`), whose sign Postgres reads as a time zone
            // offset and refuses (22009), so a row read with such a time
            // could not be written back. The local types write those
            // years unsigned already, so they pass as they are.
            const adapter = new PgClientAdapter(buildTarget(null), null, new PgErrorTranslator(), FAKE_TARGET_DESCRIPTION);
            const capture = installQueryCapture(adapter);

            await adapter.execute({
                text: "insert into events values ($1, $2, $3, $4, $5, $6, $7, $8)",
                parameters: [
                    Instant.fromIso("+010000-01-01T00:00:00.001Z"),
                    Instant.LATEST,
                    Instant.fromIso("9999-12-31T23:59:59.999Z"),
                    Instant.fromIso("0001-01-01T00:00:00.000Z"),
                    Instant.EARLIEST,
                    [Instant.fromIso("+100000-06-15T12:00:00.000Z"), null],
                    LocalDate.of(10000, 1, 1),
                    LocalDateTime.of(10000, 1, 1, 0, 0, 0, 1),
                ],
            });

            const capturedQuery = capture.capturedQueryArguments[0] as { values: unknown[] };

            expect(capturedQuery.values[0]).toBe("10000-01-01T00:00:00.001Z");
            expect(capturedQuery.values[1]).toBe("275760-09-13T00:00:00.000Z");
            expect(capturedQuery.values[2]).toBe("9999-12-31T23:59:59.999Z");
            expect(capturedQuery.values[3]).toBe("0001-01-01T00:00:00.000Z");
            // A year before 1 keeps its sign: Postgres refuses it with a
            // data exception, as it refuses any year before 1 written so.
            expect(capturedQuery.values[4]).toBe("-271821-04-20T00:00:00.000Z");
            expect(capturedQuery.values[5]).toEqual(["100000-06-15T12:00:00.000Z", null]);
            expect(capturedQuery.values[6]).toBe("10000-01-01");
            expect(capturedQuery.values[7]).toBe("10000-01-01T00:00:00.001");
        });
    });

    describe("the bounded close", () => {
        // pg's graceful end waits for the PEER to close its side, which
        // a half-open socket never does. The same housekeeping budget
        // that bounds the ping bounds the close, and past it the socket
        // is destroyed and the failure REPORTED — the pool's
        // maintenance channel is what hears that a connection went
        // down hard.

        test("an end the peer answers inside the window resolves, and the socket is never destroyed", async () => {
            const adapter = new PgClientAdapter(buildTarget(5_000), null, new PgErrorTranslator(), FAKE_TARGET_DESCRIPTION);
            const capture = installCloseCapture(adapter, { settlesImmediately: true });

            await expect(adapter.close()).resolves.toBeUndefined();
            expect(capture.destroyCount()).toBe(0);
        });

        test("an end the peer never answers destroys the socket past the window and rejects, naming the window", async () => {
            const adapter = new PgClientAdapter(buildTarget(30), null, new PgErrorTranslator(), FAKE_TARGET_DESCRIPTION);
            const capture = installCloseCapture(adapter, { settlesImmediately: false });

            const rejection = await adapter.close().then(() => null, (thrown: unknown) => thrown);

            expect(rejection).toBeInstanceOf(ConnectionLostError);
            expect((rejection as ConnectionLostError).message).toContain("did not complete within 30ms");
            expect(capture.destroyCount()).toBe(1);
        });

        test("with no housekeeping budget configured the close simply awaits the end — there is no deadline to arm", async () => {
            const adapter = new PgClientAdapter(buildTarget(null), null, new PgErrorTranslator(), FAKE_TARGET_DESCRIPTION);
            const capture = installCloseCapture(adapter, { settlesImmediately: false });

            let closeSettled = false;
            const closing = adapter.close().then((): void => { closeSettled = true; });

            await new Promise((resolve) => setTimeout(resolve, 40));

            expect(closeSettled).toBe(false);
            expect(capture.destroyCount()).toBe(0);

            capture.settleEnd();
            await closing;

            expect(closeSettled).toBe(true);
        });
    });
});
