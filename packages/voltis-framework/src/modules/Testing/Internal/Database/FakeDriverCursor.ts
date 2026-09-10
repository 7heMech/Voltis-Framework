import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DriverCursor } from "@voltis/modules/Database/Types/DriverCursor";
import type { DriverCursorBatch } from "@voltis/modules/Database/Types/DriverCursorBatch";

/**
 * What a fake cursor serves: either the matched scripted rows (sliced
 * into batches) or the matched scripted failure. Resolved ONCE, at
 * `openCursor()` — mirroring the real driver, where the statement is
 * parsed and bound when the cursor opens, not per read.
 */
export type FakeDriverCursorScript =
    | { readonly kind: "batches"; readonly rows: readonly DatabaseRow[]; readonly columnNames: readonly string[] }
    | { readonly kind: "failure"; readonly error: Error }
    | {
        readonly kind: "batches-then-failure";
        readonly rows: readonly DatabaseRow[];
        readonly columnNames: readonly string[];

        /**
         * How many rows the server gets through before the failing one.
         * A fetch that would REACH that row rejects and delivers
         * nothing — the shape of a real portal, where the rows already
         * fetched are the consumer's and the fetch that meets the bad
         * row comes back empty-handed.
         */
        readonly failAfterRows: number;
        readonly error: Error;
    };

export type FakeDriverCursorOptions = {
    readonly statement: CompiledStatement;
    readonly batchSize: number;
    readonly script: FakeDriverCursorScript;

    /**
     * The owning fake connection's usability read — `null` while
     * usable, otherwise the `ConnectionLostError` to reject with.
     * The same one-callback shape the real cursor adapter receives.
     */
    readonly resolveConnectionLoss: () => ConnectionLostError | null;
};

/**
 * The fake `DriverCursor`: serves its script in `batchSize` slices,
 * then empty batches, with `columnNames` on every batch — the
 * driver-cursor contract, mirrored so fast suites observe exactly
 * what the real adapter would give them:
 *
 *   - a scripted failure rejects EVERY read with the scripted error
 *     (the native cursor stays in its error state), and `close()`
 *     still settles;
 *   - a scripted mid-stream failure serves whole batches until the
 *     fetch that would reach the failing row, which rejects and
 *     serves nothing;
 *   - a death announced on the connection, or a deliberate close of
 *     it, makes the next `read()` reject with `ConnectionLostError`;
 *   - `close()` is idempotent and always settles; a read after
 *     `close()` resolves the empty batch, its `columnNames` memoised
 *     from the batches actually served — empty when nothing was,
 *     exactly as the real adapter memoises from the callbacks that
 *     carried a RowDescription.
 *
 * Recording is ATTEMPT-based like the fake connection's: `readCount`
 * and `closeCount` grow on every call, rejected reads included.
 */
export class FakeDriverCursor implements DriverCursor
{
    public readonly statement: CompiledStatement;
    public readonly batchSize: number;

    private readonly script: FakeDriverCursorScript;
    private readonly resolveConnectionLoss: () => ConnectionLostError | null;

    private servedRowOffset = 0;
    private servedColumnNames: readonly string[] = [];
    private readAttempts = 0;
    private closeAttempts = 0;
    private closedDeliberately = false;
    private closeFailure: Error | null = null;

    public constructor(options: FakeDriverCursorOptions)
    {
        this.statement = options.statement;
        this.batchSize = options.batchSize;
        this.script = options.script;
        this.resolveConnectionLoss = options.resolveConnectionLoss;
    }

    /** Every `read()` attempt, rejected ones included. */
    public get readCount(): number
    {
        return this.readAttempts;
    }

    /** Every `close()` attempt — idempotent, so attempts beyond the first change nothing. */
    public get closeCount(): number
    {
        return this.closeAttempts;
    }

    public get isClosed(): boolean
    {
        return this.closedDeliberately;
    }

    public async read(): Promise<DriverCursorBatch>
    {
        this.readAttempts += 1;

        if (this.closedDeliberately)
        {
            return { rows: [], columnNames: this.servedColumnNames };
        }

        const connectionLoss = this.resolveConnectionLoss();

        if (connectionLoss !== null)
        {
            throw connectionLoss;
        }

        if (this.script.kind === "failure")
        {
            throw this.script.error;
        }

        if (this.script.kind === "batches-then-failure"
            && this.servedRowOffset + this.batchSize > this.script.failAfterRows)
        {
            throw this.script.error;
        }

        const batchRows = this.script.rows.slice(
            this.servedRowOffset,
            this.servedRowOffset + this.batchSize
        );

        this.servedRowOffset += batchRows.length;
        this.servedColumnNames = this.script.columnNames;

        return { rows: batchRows, columnNames: this.script.columnNames };
    }

    /**
     * Make every `close()` reject with this error; `null` restores
     * success. Mirrors the connection's own close failure: the attempt
     * still counts and the cursor is still CLOSED, because a portal
     * whose close failed is not a portal anything may read from — a
     * fake that stayed readable would let a suite depend on a state
     * the real adapter never has.
     */
    public scriptCloseFailure(error: Error | null): this
    {
        this.closeFailure = error;

        return this;
    }

    public async close(): Promise<void>
    {
        this.closeAttempts += 1;
        this.closedDeliberately = true;

        if (this.closeFailure !== null)
        {
            throw this.closeFailure;
        }
    }
}
