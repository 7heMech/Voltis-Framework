import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import type { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";
import type { DriverCursor } from "#voltis/modules/Database/Types/DriverCursor";
import type { DriverCursorBatch } from "#voltis/modules/Database/Types/DriverCursorBatch";
import type { PgErrorTranslator } from "#voltis/modules/Database/Drivers/Postgres/Internal/PgErrorTranslator";

/**
 * What a native-cursor batch callback receives beside its rows: the
 * library's result object, whose `fields` carry the RowDescription in
 * projection order. `fields` is optional because the callback contract
 * is uneven — a read served from the done state carries no result at
 * all (see {@link NativeCursorHandle}).
 */
export type NativeCursorReadResult = {
    readonly fields?: readonly { readonly name: string }[];
};

/**
 * The uneven callback contract of the native cursor's `read`, stated
 * structurally: a live batch arrives as `(null, rows, result)`, a read
 * once the cursor is done as `(null, [])` with NO result, and a read
 * after a failure as `(error)` alone — so everything after the error
 * is optional.
 */
export type NativeCursorReadCallback = (
    error: unknown,
    rows?: readonly DatabaseRow[],
    result?: NativeCursorReadResult
) => void;

/**
 * The structural shape of the native cursor object (pg-cursor's
 * `Cursor`, constructed and submitted by `PgClientAdapter`). Declared
 * HERE, structurally, so the library's own types never leave the one
 * adapter file that may import it — the same containment the client
 * adapter applies to pg itself. `close`'s callback carries no error:
 * the library settles a close bare, via the connection's ready signal
 * or immediately when the cursor never reached one.
 */
export type NativeCursorHandle = {
    read(rowCount: number, callback: NativeCursorReadCallback): void;
    close(callback: () => void): void;
};

export type PgCursorAdapterDependencies = {
    readonly nativeCursor: NativeCursorHandle;
    readonly statement: CompiledStatement;
    readonly batchSize: number;
    readonly errorTranslator: PgErrorTranslator;
    readonly targetDescription: string;

    /**
     * The connection-usability read, closing over the client
     * adapter's private death and deliberate-close state: `null`
     * while the connection can accept work, otherwise the
     * `ConnectionLostError` to reject with (an announced death rides
     * as its `cause`). One callback serves both the usability check
     * and the error — deliberately NOT a per-cursor `onDeath`
     * listener, because death listeners are never removed until death
     * and one per cursor would accrete on a long-lived pooled
     * connection.
     */
    readonly resolveConnectionLoss: () => ConnectionLostError | null;
};

/**
 * The `DriverCursor` over one submitted native cursor. Every batch
 * carries `columnNames` (memoised from the last callback that carried
 * a RowDescription — the first read always does, an empty result set
 * included, because Describe answers before Execute); failures reject
 * through the module's error translator exactly as `execute()`'s do;
 * a connection-class failure — a translated `ConnectionLostError`, an
 * announced death, or a deliberate close of the connection — makes
 * the next `read()` reject with `ConnectionLostError`.
 *
 * `close()` skips the native close whenever the connection is
 * unusable OR any read has failed, and settles immediately. On a
 * terminated backend the native close waits on a ready signal that
 * never arrives; on an ERRORED cursor it waits on the connection's
 * NEXT ready signal — already consumed if any statement ran between
 * the failure and the close, so it may never arrive either (proven
 * live: error, one plain query, then a native close hangs). Neither
 * skip leaves anything behind: the failure aborted the statement's
 * transaction, which destroyed the portal server-side, and the
 * library already synced on error.
 */
export class PgCursorAdapter implements DriverCursor
{
    private readonly nativeCursor: NativeCursorHandle;
    private readonly statement: CompiledStatement;
    private readonly batchSize: number;
    private readonly errorTranslator: PgErrorTranslator;
    private readonly targetDescription: string;
    private readonly resolveConnectionLoss: () => ConnectionLostError | null;

    private columnNames: readonly string[] = [];
    private isClosed = false;

    /**
     * Set when any read rejects. `close()` must skip the native close
     * from then on — an errored cursor's close waits on a ready
     * signal that may already be consumed (see the class docblock) —
     * and `resolveConnectionLoss` cannot stand in for this: a read
     * can reject with a translated connection loss BEFORE the client
     * processes its own death event, and a query-class failure never
     * shows up there at all.
     */
    private hasReadFailure = false;

    public constructor(dependencies: PgCursorAdapterDependencies)
    {
        this.nativeCursor = dependencies.nativeCursor;
        this.statement = dependencies.statement;
        this.batchSize = dependencies.batchSize;
        this.errorTranslator = dependencies.errorTranslator;
        this.targetDescription = dependencies.targetDescription;
        this.resolveConnectionLoss = dependencies.resolveConnectionLoss;
    }

    public async read(): Promise<DriverCursorBatch>
    {
        if (this.isClosed)
        {
            return { rows: [], columnNames: this.columnNames };
        }

        const connectionLoss = this.resolveConnectionLoss();

        if (connectionLoss !== null)
        {
            throw connectionLoss;
        }

        return new Promise<DriverCursorBatch>((resolveBatch, rejectBatch) =>
        {
            this.nativeCursor.read(this.batchSize, (readError, batchRows, batchResult) =>
            {
                if (readError !== null && readError !== undefined)
                {
                    rejectBatch(this.translateReadFailure(readError));

                    return;
                }

                if (batchResult?.fields !== undefined)
                {
                    this.columnNames = batchResult.fields.map((field) => field.name);
                }

                resolveBatch({ rows: batchRows ?? [], columnNames: this.columnNames });
            });
        });
    }

    public async close(): Promise<void>
    {
        if (this.isClosed)
        {
            return;
        }

        this.isClosed = true;

        // The settled no-op: skipping the native close is the ONLY
        // way close() keeps its always-settles contract once the
        // connection is unusable (a terminated backend never sends
        // the ready signal the close waits on) or a read has failed
        // (an errored cursor waits on the NEXT ready signal, which an
        // intervening statement may already have consumed). Nothing
        // is left dangling either way — the failure destroyed the
        // portal server-side; a dead connection is the pool's to
        // evict.
        if (this.hasReadFailure || this.resolveConnectionLoss() !== null)
        {
            return;
        }

        await new Promise<void>((resolveClose) =>
        {
            this.nativeCursor.close(() =>
            {
                resolveClose();
            });
        });
    }

    /**
     * The same translation `execute()` applies: a `DatabaseError`
     * passes through as ITSELF (translating it again would bury the
     * domain error as a cause), everything else goes through the
     * translator with the statement's redaction-safe context. Every
     * failure records `hasReadFailure`, which is what makes `close()`
     * a settled no-op from then on.
     */
    private translateReadFailure(readError: unknown): DatabaseError
    {
        this.hasReadFailure = true;

        if (readError instanceof DatabaseError)
        {
            return readError;
        }

        return this.errorTranslator.translateQueryFailure(
            readError,
            this.statement,
            this.targetDescription
        );
    }
}
