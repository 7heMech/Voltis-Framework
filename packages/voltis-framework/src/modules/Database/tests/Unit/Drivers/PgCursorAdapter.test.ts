import { describe, expect, test } from "bun:test";

import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { PgCursorAdapter } from "#voltis/modules/Database/Drivers/Postgres/Internal/PgCursorAdapter";
import { PgErrorTranslator } from "#voltis/modules/Database/Drivers/Postgres/Internal/PgErrorTranslator";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { StatementTimeoutError } from "#voltis/modules/Database/Errors/StatementTimeoutError";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";
import type {
    NativeCursorHandle,
    NativeCursorReadCallback,
} from "#voltis/modules/Database/Drivers/Postgres/Internal/PgCursorAdapter";

/**
 * The wrapper around one submitted native cursor, driven over a
 * hand-rolled handle of the same structural shape the adapter
 * declares — so the file imports no database library, exactly as the
 * containment rule requires of everything outside the one client
 * adapter.
 *
 * Two behaviours carry the weight and neither is observable from the
 * consumer's side: the column names are MEMOISED from whichever
 * callback last carried a row description (a read served from the
 * done state carries none at all, and a consumer assembling rows must
 * still be told the projection order), and `close()` becomes a
 * settled no-op once a read has failed or the connection is gone —
 * because the native close waits on a ready signal that, in both
 * states, may never arrive.
 */

const TARGET_DESCRIPTION = "postgres://app_user:***@db.internal:5432/app_db";

/** Bound, and therefore never renderable into a message or a log line. */
const BOUND_SENTINEL = "ada.sentinel@example.com";

const STATEMENT: CompiledStatement = { text: "select id from users where email = $1", parameters: [BOUND_SENTINEL] };

type ScriptedRead =
    | { readonly kind: "batch"; readonly rows: readonly DatabaseRow[]; readonly fieldNames?: readonly string[] }
    | { readonly kind: "done" }
    | { readonly kind: "error"; readonly error: unknown };

/**
 * The native cursor as the adapter sees it, with the library's uneven
 * callback contract reproduced exactly: a live batch carries rows and
 * a result, a read from the done state carries neither, and a failed
 * read carries an error alone.
 */
class ScriptedNativeCursor implements NativeCursorHandle
{
    public readonly requestedRowCounts: number[] = [];
    public closeCount = 0;

    private readonly scriptedReads: ScriptedRead[];
    private heldCloseCallback: (() => void) | null = null;
    private holdsClose = false;

    public constructor(scriptedReads: readonly ScriptedRead[])
    {
        this.scriptedReads = [...scriptedReads];
    }

    /** Park the next close until the test settles it — the lever for proving the close is awaited. */
    public holdCloseOpen(): this
    {
        this.holdsClose = true;

        return this;
    }

    public settleHeldClose(): void
    {
        const callback = this.heldCloseCallback;

        this.heldCloseCallback = null;
        callback?.();
    }

    public read(rowCount: number, callback: NativeCursorReadCallback): void
    {
        this.requestedRowCounts.push(rowCount);

        const scripted = this.scriptedReads.shift() ?? { kind: "done" as const };

        if (scripted.kind === "error")
        {
            callback(scripted.error);

            return;
        }

        if (scripted.kind === "done")
        {
            callback(null, []);

            return;
        }

        callback(
            null,
            scripted.rows,
            scripted.fieldNames === undefined
                ? {}
                : { fields: scripted.fieldNames.map((name) => ({ name })) }
        );
    }

    public close(callback: () => void): void
    {
        this.closeCount += 1;

        if (this.holdsClose)
        {
            this.heldCloseCallback = callback;

            return;
        }

        callback();
    }
}

function buildAdapter(
    nativeCursor: NativeCursorHandle,
    resolveConnectionLoss: () => ConnectionLostError | null = (): null => null
): PgCursorAdapter
{
    return new PgCursorAdapter({
        nativeCursor,
        statement: STATEMENT,
        batchSize: 25,
        errorTranslator: new PgErrorTranslator(),
        targetDescription: TARGET_DESCRIPTION,
        resolveConnectionLoss,
    });
}

/** A server-shaped failure: the fields the translator's evidence ladder actually reads. */
function serverError(sqlState: string, message: string): Error
{
    return Object.assign(new Error(message), { code: sqlState, severity: "ERROR" });
}

async function captureRejection(work: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the call to reject, but it resolved");
}

describe("PgCursorAdapter", () => {
    describe("reading batches", () => {
        test("a batch resolves its rows with the column names the row description carried, in projection order", async () => {
            const adapter = buildAdapter(new ScriptedNativeCursor([
                { kind: "batch", rows: [{ id: 1 }], fieldNames: ["2024", "id"] },
            ]));

            expect(await adapter.read()).toEqual({ rows: [{ id: 1 }], columnNames: ["2024", "id"] });
        });

        test("the configured batch size is what the native cursor is asked for, on every read", async () => {
            const nativeCursor = new ScriptedNativeCursor([
                { kind: "batch", rows: [{ id: 1 }], fieldNames: ["id"] },
                { kind: "batch", rows: [{ id: 2 }], fieldNames: ["id"] },
            ]);
            const adapter = buildAdapter(nativeCursor);

            await adapter.read();
            await adapter.read();

            expect(nativeCursor.requestedRowCounts).toEqual([25, 25]);
        });

        test("a read served from the DONE state carries no row description, and the memoised names still ride the empty batch", async () => {
            // The consumer assembling rows batch by batch has nothing
            // else to read the projection order from, so the last
            // description stands until the cursor is gone.
            const adapter = buildAdapter(new ScriptedNativeCursor([
                { kind: "batch", rows: [{ id: 1 }], fieldNames: ["id"] },
                { kind: "done" },
            ]));

            await adapter.read();

            expect(await adapter.read()).toEqual({ rows: [], columnNames: ["id"] });
        });

        test("a cursor that never carried a description reports no column names rather than inventing any", async () => {
            const adapter = buildAdapter(new ScriptedNativeCursor([{ kind: "done" }]));

            expect(await adapter.read()).toEqual({ rows: [], columnNames: [] });
        });
    });

    describe("failures are translated exactly as a statement's are", () => {
        test("a server error becomes a QueryExecutionError carrying its SQLSTATE and the statement's redacted context", async () => {
            const adapter = buildAdapter(new ScriptedNativeCursor([
                { kind: "error", error: serverError("42P01", "relation \"users\" does not exist") },
            ]));
            const rejection = await captureRejection(() => adapter.read());

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect((rejection as QueryExecutionError).sqlState).toBe("42P01");
            expect((rejection as QueryExecutionError).sql).toBe(STATEMENT.text);
            expect((rejection as QueryExecutionError).parameterCount).toBe(1);
            expect((rejection as QueryExecutionError).message).not.toContain(BOUND_SENTINEL);
        });

        test("a cancelled statement keeps its typed identity through the cursor path", async () => {
            const adapter = buildAdapter(new ScriptedNativeCursor([
                { kind: "error", error: serverError("57014", "canceling statement due to statement timeout") },
            ]));

            expect(await captureRejection(() => adapter.read())).toBeInstanceOf(StatementTimeoutError);
        });

        test("a failure that is ALREADY a module error passes through as itself — translating it twice would bury it as a cause", async () => {
            const alreadyTranslated = new ConnectionLostError(TARGET_DESCRIPTION, "the backend was terminated");
            const adapter = buildAdapter(new ScriptedNativeCursor([{ kind: "error", error: alreadyTranslated }]));

            expect(await captureRejection(() => adapter.read())).toBe(alreadyTranslated);
        });
    });

    describe("a connection that can no longer accept work", () => {
        test("the read rejects with the connection's own loss and the native cursor is never asked", async () => {
            const connectionLoss = new ConnectionLostError(TARGET_DESCRIPTION, "the backend was terminated");
            const nativeCursor = new ScriptedNativeCursor([{ kind: "batch", rows: [{ id: 1 }], fieldNames: ["id"] }]);
            const adapter = buildAdapter(nativeCursor, (): ConnectionLostError => connectionLoss);

            expect(await captureRejection(() => adapter.read())).toBe(connectionLoss);
            expect(nativeCursor.requestedRowCounts).toEqual([]);
        });

        test("close() skips the native close and settles — a close on a terminated backend waits on a signal that never comes", async () => {
            const nativeCursor = new ScriptedNativeCursor([]);
            const adapter = buildAdapter(
                nativeCursor,
                (): ConnectionLostError => new ConnectionLostError(TARGET_DESCRIPTION, "the backend was terminated")
            );

            await expect(adapter.close()).resolves.toBeUndefined();
            expect(nativeCursor.closeCount).toBe(0);
        });
    });

    describe("closing", () => {
        test("an ordinary close waits for the native cursor's own callback before it settles", async () => {
            const nativeCursor = new ScriptedNativeCursor([]).holdCloseOpen();
            const adapter = buildAdapter(nativeCursor);
            let closeSettled = false;
            const closing = adapter.close().then((): void => { closeSettled = true; });

            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(nativeCursor.closeCount).toBe(1);
            expect(closeSettled).toBe(false);

            nativeCursor.settleHeldClose();
            await closing;

            expect(closeSettled).toBe(true);
        });

        test("close() is idempotent — the native cursor is closed at most once", async () => {
            const nativeCursor = new ScriptedNativeCursor([]);
            const adapter = buildAdapter(nativeCursor);

            await adapter.close();
            await adapter.close();

            expect(nativeCursor.closeCount).toBe(1);
        });

        test("after a read FAILURE the native close is skipped — an errored cursor waits on a ready signal a later statement may already have taken", async () => {
            const nativeCursor = new ScriptedNativeCursor([
                { kind: "error", error: serverError("22012", "division by zero") },
            ]);
            const adapter = buildAdapter(nativeCursor);

            await captureRejection(() => adapter.read());
            await expect(adapter.close()).resolves.toBeUndefined();

            expect(nativeCursor.closeCount).toBe(0);
        });

        test("a read after close answers the empty batch with the names already served, and never touches the native cursor", async () => {
            const nativeCursor = new ScriptedNativeCursor([
                { kind: "batch", rows: [{ id: 1 }], fieldNames: ["id"] },
            ]);
            const adapter = buildAdapter(nativeCursor);

            await adapter.read();
            await adapter.close();

            expect(await adapter.read()).toEqual({ rows: [], columnNames: ["id"] });
            expect(nativeCursor.requestedRowCounts).toEqual([25]);
        });
    });
});
