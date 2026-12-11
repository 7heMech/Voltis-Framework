import { describe, expect, test } from "bun:test";

import { ErrorLogDetails } from "#voltis/modules/Logging/ErrorLogDetails";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { RedactionSentinels } from "#voltis/modules/Testing/Internal/Assertions/RedactionSentinels";
import { createTestLogRecord } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The redaction checker the suites prove absences with: what it plants,
 * where each scan looks (a logged error as the formatters write it, its
 * log details included), and the two documented exceptions it honours —
 * the server's primary message, and the raw driver error a thrown
 * error keeps as its cause.
 */

/** An error carrying fields, as the framework's own errors set them. */
class FieldCarryingError extends Error
{
    public readonly path: string;
    public readonly details: unknown;

    public constructor(message: string, fields: { readonly path: string; readonly details: unknown }, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = "FieldCarryingError";
        this.path = fields.path;
        this.details = fields.details;
    }
}

/**
 * A driver error as the Postgres client raises one, its log details
 * limited to its codes as the framework's translator limits them, so no
 * formatter writes its DETAIL.
 */
function driverErrorWithDetail(message: string, detail: string): Error
{
    return ErrorLogDetails.limitTo(Object.assign(new Error(message), { code: "23505", detail: detail }), ["code"]);
}

/** The checker's failure message, failing the test when the scan passes. */
function failureOf(scan: () => void): string
{
    return FailureCapture.thrown(scan, Error).message;
}

describe("RedactionSentinels", () => {
    describe("planting", () => {
        test("each planted value is distinct and carries its label", () => {
            const sentinels = new RedactionSentinels();

            const first = sentinels.plant("password");
            const second = sentinels.plant("password");

            expect(first).not.toBe(second);
            expect(first).toContain("password");
        });

        test("no planted value contains another, so a leak of the tenth names the tenth alone", () => {
            const sentinels = new RedactionSentinels();
            const plantedValues = Array.from({ length: 10 }, (_, index) => sentinels.plant(`value${index + 1}`));

            const failure = failureOf(() => sentinels.assertAbsentFromText(`leaked ${plantedValues[9]}`, "message"));

            expect(failure).toContain("'value10'");
            expect(failure).not.toContain("'value1'");
        });
    });

    describe("assertAbsentFromText", () => {
        test("passes when no planted value appears", () => {
            const sentinels = new RedactionSentinels();
            sentinels.plant("token");

            sentinels.assertAbsentFromText("Database query failed — parameters: 1 (values withheld by Voltis).", "message");
        });

        test("fails naming every planted value found and where, never passing one", () => {
            const sentinels = new RedactionSentinels();
            const token = sentinels.plant("token");
            const email = sentinels.plant("email");

            const failure = failureOf(() => sentinels.assertAbsentFromText(`a ${token} and a ${email}`, "error.message"));

            expect(failure).toBe(
                "a planted value reached what Voltis writes: the value planted as 'token' at error.message; "
                + "the value planted as 'email' at error.message"
            );
        });
    });

    describe("assertAbsentFromError: a thrown error's name, message and fields, never its cause", () => {
        test("finds a value in the message", () => {
            const sentinels = new RedactionSentinels();
            const secret = sentinels.plant("secret");

            expect(failureOf(() => sentinels.assertAbsentFromError(new Error(`bad ${secret}`)))).toContain("at error.message");
        });

        test("finds a value in a field, however deep, in a key, in a Map or a Set, and in a symbol's description", () => {
            const sentinels = new RedactionSentinels();
            const deep = sentinels.plant("deep");
            const asKey = sentinels.plant("key");
            const inMap = sentinels.plant("map");
            const inSet = sentinels.plant("set");
            const inSymbol = sentinels.plant("symbol");

            const error = new FieldCarryingError("refused", {
                path: "$.posts",
                details: {
                    nested: [{ cell: deep }],
                    [asKey]: 1,
                    lookup: new Map([["column", inMap]]),
                    members: new Set([inSet]),
                    marker: Symbol(inSymbol),
                },
            });

            const failure = failureOf(() => sentinels.assertAbsentFromError(error));

            expect(failure).toContain("'deep' at error.details.nested.0.cell");
            expect(failure).toContain("'key' at error.details (a key)");
            expect(failure).toContain("'map' at error.details.lookup.values[0]");
            expect(failure).toContain("'set' at error.details.members[0]");
            expect(failure).toContain("'symbol' at error.details.marker");
        });

        test("never scans the cause: the raw driver error, whose DETAIL echoes constraint values, is a documented exception", () => {
            const sentinels = new RedactionSentinels();
            const duplicated = sentinels.plant("duplicated");

            const error = new FieldCarryingError(
                "duplicate key value violates unique constraint \"users_email_key\"",
                { path: "$", details: null },
                { cause: driverErrorWithDetail("duplicate key", `Key (email)=(${duplicated}) already exists.`) }
            );

            sentinels.assertAbsentFromError(error);
        });

        test("a cause set as an ordinary field, as assigning one makes it, is never scanned either", () => {
            const sentinels = new RedactionSentinels();
            const duplicated = sentinels.plant("duplicated");

            // `{ cause }` passed to the constructor is no enumerable field;
            // a cause assigned afterwards is, so only the field filter keeps it out.
            const error = Object.assign(new Error("duplicate key"), {
                cause: driverErrorWithDetail(`duplicate ${duplicated}`, `Key (email)=(${duplicated}) already exists.`),
            });

            expect(Object.keys(error)).toContain("cause");
            sentinels.assertAbsentFromError(error);
        });

        test("a cycle among the fields ends the walk", () => {
            const sentinels = new RedactionSentinels();
            sentinels.plant("value");
            const selfReferring: Record<string, unknown> = { name: "loop" };
            selfReferring["self"] = selfReferring;

            sentinels.assertAbsentFromError(new FieldCarryingError("refused", { path: "$", details: selfReferring }));
        });

        test("a thrown value that is no Error is scanned whole", () => {
            const sentinels = new RedactionSentinels();
            const secret = sentinels.plant("secret");

            expect(failureOf(() => sentinels.assertAbsentFromError({ reason: secret }))).toContain("'secret' at error.reason");
        });
    });

    describe("the server's primary message, a documented exception", () => {
        test("passed as serverMessage, it is taken out of the message before the scan, with the value it quotes", () => {
            const sentinels = new RedactionSentinels();
            const parameter = sentinels.plant("parameter");
            const serverMessage = `invalid input syntax for type integer: "${parameter}"`;

            const error = new Error(`Database query failed (SQLSTATE 22P02): ${serverMessage} — statement: select 1 — parameters: 1 (values withheld by Voltis).`);

            expect(failureOf(() => sentinels.assertAbsentFromError(error))).toContain("'parameter' at error.message");
            sentinels.assertAbsentFromError(error, { serverMessage: serverMessage });
        });

        test("a value outside the server's message is still found", () => {
            const sentinels = new RedactionSentinels();
            const parameter = sentinels.plant("parameter");
            const serverMessage = `invalid input syntax for type integer: "${parameter}"`;

            const error = new Error(`${serverMessage} — and Voltis added ${parameter}`);

            expect(failureOf(() => sentinels.assertAbsentFromError(error, { serverMessage: serverMessage }))).toContain("at error.message");
        });
    });

    describe("assertAbsentFromLogRecords: each record's message, context and extra data", () => {
        test("finds a value in a record's message, its context and its extra data", () => {
            const sentinels = new RedactionSentinels();
            const inMessage = sentinels.plant("message");
            const inContext = sentinels.plant("context");
            const inExtra = sentinels.plant("extra");

            const failure = failureOf(() => sentinels.assertAbsentFromLogRecords([
                createTestLogRecord({ message: `warned ${inMessage}` }),
                createTestLogRecord({ context: { tables: { orders: inContext } }, extra: { requestId: inExtra } }),
            ]));

            expect(failure).toContain("'message' at records[0].message");
            expect(failure).toContain("'context' at records[1].context.tables.orders");
            expect(failure).toContain("'extra' at records[1].extra.requestId");
        });

        test("an error in a context is scanned as the formatters write it: name and message down its cause chain", () => {
            const sentinels = new RedactionSentinels();
            const inCauseMessage = sentinels.plant("cause");

            const loggedError = new FieldCarryingError("wrapped", { path: "$", details: null }, { cause: new Error(`underneath ${inCauseMessage}`) });

            expect(failureOf(() => sentinels.assertAbsentFromLogRecords([createTestLogRecord({ context: { error: loggedError } })])))
                .toContain("'cause' at records[0].context.error.cause.message");
        });

        test("a logged error's fields are scanned, as the formatters write them as its log details", () => {
            const sentinels = new RedactionSentinels();
            const inField = sentinels.plant("field");

            const loggedError = new FieldCarryingError("duplicate key", { path: inField, details: null });

            expect(failureOf(() => sentinels.assertAbsentFromLogRecords([createTestLogRecord({ context: { error: loggedError } })])))
                .toContain("'field' at records[0].context.error.path");
        });

        test("a field an error leaves out of its log details is not scanned, and neither is its driver error's DETAIL", () => {
            const sentinels = new RedactionSentinels();
            const inField = sentinels.plant("field");
            const inDetail = sentinels.plant("detail");

            const loggedError = ErrorLogDetails.leaveOut(new FieldCarryingError(
                "duplicate key",
                { path: inField, details: null },
                { cause: driverErrorWithDetail("duplicate key", `Key (email)=(${inDetail}) already exists.`) }
            ), ["path"]);

            sentinels.assertAbsentFromLogRecords([createTestLogRecord({ context: { error: loggedError } })]);
        });

        test("a driver error whose log details are not limited has its DETAIL scanned", () => {
            const sentinels = new RedactionSentinels();
            const inDetail = sentinels.plant("detail");

            const loggedError = new Error("duplicate key", {
                cause: Object.assign(new Error("duplicate key"), { detail: `Key (email)=(${inDetail}) already exists.` }),
            });

            expect(failureOf(() => sentinels.assertAbsentFromLogRecords([createTestLogRecord({ context: { error: loggedError } })])))
                .toContain("'detail' at records[0].context.error.cause.detail");
        });

        test("the server's message is taken out of a logged error and of its cause alike", () => {
            const sentinels = new RedactionSentinels();
            const parameter = sentinels.plant("parameter");
            const serverMessage = `invalid input syntax for type uuid: "${parameter}"`;

            const loggedError = new Error(`Database query failed: ${serverMessage}`, { cause: new Error(serverMessage) });
            const records = [createTestLogRecord({ context: { error: loggedError } })];

            expect(failureOf(() => sentinels.assertAbsentFromLogRecords(records))).toContain("records[0].context.error.cause.message");
            sentinels.assertAbsentFromLogRecords(records, { serverMessage: serverMessage });
        });

        test("a cause that is no Error is scanned whole, as the formatters write it as JSON", () => {
            const sentinels = new RedactionSentinels();
            const secret = sentinels.plant("secret");

            const loggedError = new Error("wrapped", { cause: { token: secret } });

            expect(failureOf(() => sentinels.assertAbsentFromLogRecords([createTestLogRecord({ context: { error: loggedError } })])))
                .toContain("'secret' at records[0].context.error.cause.token");
        });

        test("a cycle in a context, or a cause chain that loops, ends the walk", () => {
            const sentinels = new RedactionSentinels();
            sentinels.plant("value");

            const first = new Error("first");
            const second = new Error("second", { cause: first });
            Object.assign(first, { cause: second });
            const selfReferring: Record<string, unknown> = {};
            selfReferring["self"] = selfReferring;

            sentinels.assertAbsentFromLogRecords([createTestLogRecord({ context: { error: first, loop: selfReferring } })]);
        });
    });
});
