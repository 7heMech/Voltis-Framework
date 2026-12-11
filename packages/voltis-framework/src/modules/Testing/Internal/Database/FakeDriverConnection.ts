import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { FakeDriverCursor } from "#voltis/modules/Testing/Internal/Database/FakeDriverCursor";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { SqlLexer } from "#voltis/modules/Database/Sql/SqlLexer";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import type { DriverConnection } from "#voltis/modules/Database/Drivers/DriverConnection";
import type { DriverCursor } from "#voltis/modules/Database/Types/DriverCursor";
import type { DriverQueryResult } from "#voltis/modules/Database/Types/DriverQueryResult";
import type { FakeDriverCursorScript } from "#voltis/modules/Testing/Internal/Database/FakeDriverCursor";

export type FakeDriverConnectionOptions = {
    /** Rendered into rejection messages; defaults to a fake redacted form. */
    readonly targetDescription?: string;

    /** What `isEncrypted()` reports. Defaults to `false` (plaintext). */
    readonly encrypted?: boolean;

    /**
     * Artificial settle delay applied to `execute()` and
     * `executeRaw()` after the dead/closed guards — the lever
     * slow-query tests use to make a fake statement measurably slow.
     */
    readonly executeLatencyMs?: number;

    /**
     * Artificial settle delay applied to `close()` — the lever for
     * proving that a teardown closing many connections pays one
     * window rather than one per connection.
     */
    readonly closeLatencyMs?: number;
};

/**
 * The scripting input: `columnNames` may be omitted, in which case it
 * is derived from the first row's keys IN AUTHORING ORDER. That
 * derivation is right for ordinary named columns but wrong for
 * integer-like ones (`Object.keys` reorders them ascending) — a test
 * probing column-order behaviour must script `columnNames` explicitly.
 */
export type ScriptableQueryResult = {
    readonly rows: readonly DatabaseRow[];
    readonly affectedCount: number | null;
    readonly columnNames?: readonly string[];
};

type ScriptedOutcome =
    | { readonly kind: "result"; readonly result: DriverQueryResult }
    | { readonly kind: "failure"; readonly error: Error }
    | { readonly kind: "parameter-echo"; readonly columnName: string }
    | { readonly kind: "computed"; readonly computeResult: (statement: CompiledStatement) => ScriptableQueryResult }
    | {
        readonly kind: "rows-then-failure";
        readonly result: DriverQueryResult;
        readonly failAfterRows: number;
        readonly error: Error;
    };

type ScriptedRule = {
    readonly textFragment: string;
    readonly outcome: ScriptedOutcome;
};

/**
 * A scripted, in-memory `DriverConnection` — the driver-free seam the
 * fast suites run on. Statements are matched by text fragment against
 * scripted results or failures (first match wins, in scripting
 * order); a statement no rule matches is answered by the scripted
 * fallback when there is one and it answers, and by the configurable
 * default otherwise. So a rule always beats the fallback, whichever
 * was scripted first.
 *
 * Lifecycle semantics deliberately mirror the real adapter, because
 * the driver-connection contract suite runs the SAME cases over both:
 * death announces at most once and late listeners hear it
 * immediately; a dead or deliberately closed connection rejects all
 * work with `ConnectionLostError` and never reconnects; `close()` is
 * settle-safe on any state and never announces a death.
 *
 * Recording is ATTEMPT-based: `executedStatements`, `executedRawTexts`,
 * `pingCount` and `openedCursors` grow on every call, including calls
 * that reject for a dead or closed state — so tests can assert both
 * what ran and what was wrongly attempted.
 */
export class FakeDriverConnection implements DriverConnection
{
    private readonly targetDescription: string;
    private readonly encrypted: boolean;
    private readonly executeLatencyMs: number;
    private readonly closeLatencyMs: number;

    private readonly scriptedRules: ScriptedRule[] = [];
    private computeFallbackResult: ((statement: CompiledStatement) => ScriptableQueryResult | null) | null = null;
    private holdStatement: ((statement: CompiledStatement) => Promise<void> | null) | null = null;
    private defaultResult: DriverQueryResult = { rows: [], affectedCount: null, columnNames: [] };
    private pingFailure: Error | null = null;
    private resetSessionFailure: Error | null = null;
    private resetSessionAttempts = 0;
    private closeFailure: Error | null = null;
    private cursorCloseFailure: Error | null = null;

    private readonly statementLog: CompiledStatement[] = [];
    private readonly rawTextLog: string[] = [];
    private readonly openedCursorLog: FakeDriverCursor[] = [];
    private pingAttempts = 0;
    private closeCalls = 0;

    private readonly deathListeners: Array<(error: DatabaseError) => void> = [];
    private announcedDeath: DatabaseError | null = null;
    private isClosedDeliberately = false;

    public constructor(options: FakeDriverConnectionOptions = {})
    {
        this.targetDescription = options.targetDescription ?? "postgres://fake:***@fake-host:5432/fake_database";
        this.encrypted = options.encrypted ?? false;
        this.executeLatencyMs = options.executeLatencyMs ?? 0;
        this.closeLatencyMs = options.closeLatencyMs ?? 0;
    }

    /** Every `execute()` attempt, in call order — rejected attempts included. */
    public get executedStatements(): readonly CompiledStatement[]
    {
        return this.statementLog;
    }

    /** Every `executeRaw()` attempt, in call order — rejected attempts included. */
    public get executedRawTexts(): readonly string[]
    {
        return this.rawTextLog;
    }

    /**
     * Every cursor `openCursor()` built, in call order — opens that
     * then rejected (dead connection, stacked text) included, so a
     * wrongly attempted open is as assertable as a served one. Each
     * entry is the live `FakeDriverCursor` instance, carrying its
     * `statement`, `batchSize`, `readCount`, `closeCount` and
     * `isClosed`.
     */
    public get openedCursors(): readonly FakeDriverCursor[]
    {
        return this.openedCursorLog;
    }

    public get pingCount(): number
    {
        return this.pingAttempts;
    }

    public get closeCount(): number
    {
        return this.closeCalls;
    }

    /** The announced death, `null` while the connection is alive. */
    public get announcedDeathError(): DatabaseError | null
    {
        return this.announcedDeath;
    }

    /** Script a result for every statement whose text contains the fragment. */
    public scriptResultFor(textFragment: string, result: ScriptableQueryResult): this
    {
        this.scriptedRules.push({
            textFragment,
            outcome: { kind: "result", result: FakeDriverConnection.completeScriptedResult(result) },
        });

        return this;
    }

    /** Script a rejection for every statement whose text contains the fragment. */
    public scriptFailureFor(textFragment: string, error: Error): this
    {
        this.scriptedRules.push({ textFragment, outcome: { kind: "failure", error } });

        return this;
    }

    /**
     * Script a PARAMETER ECHO for every statement whose text contains
     * the fragment: the result carries one row with `columnName`
     * holding the statement's FIRST bound parameter (the live
     * counterpart is `select $1::text as echoed`). This is the one
     * scripted outcome that reads `statement.parameters`, so the
     * driver-connection contract can prove bound values genuinely
     * travel — on the fake exactly as on the real driver.
     */
    public scriptParameterEchoFor(textFragment: string, columnName: string = "echoed"): this
    {
        this.scriptedRules.push({ textFragment, outcome: { kind: "parameter-echo", columnName } });

        return this;
    }

    /**
     * Script a result COMPUTED from each matching statement — the
     * lever for an answer that depends on the bound values, such as a
     * table that holds some values and not others. The fake keeps no
     * rows of its own: `computeResult` reads the statement and answers
     * as the scenario's data would.
     */
    public scriptComputedResultFor(
        textFragment: string,
        computeResult: (statement: CompiledStatement) => ScriptableQueryResult
    ): this
    {
        this.scriptedRules.push({ textFragment, outcome: { kind: "computed", computeResult } });

        return this;
    }

    /**
     * Script a statement that fails PART WAY THROUGH its result set —
     * the shape of a row-level server error (a division by zero, an
     * unrepresentable value) which only a cursor can observe as
     * "clean batches, then a failure". `execute()` materialises the
     * whole set, so it rejects outright, exactly as the server does.
     */
    public scriptCursorFailureAfterRowsFor(
        textFragment: string,
        result: ScriptableQueryResult,
        failAfterRows: number,
        error: Error
    ): this
    {
        this.scriptedRules.push({
            textFragment,
            outcome: {
                kind: "rows-then-failure",
                result: FakeDriverConnection.completeScriptedResult(result),
                failAfterRows,
                error,
            },
        });

        return this;
    }

    /** The result every unscripted statement resolves with. */
    public scriptDefaultResult(result: ScriptableQueryResult): this
    {
        this.defaultResult = FakeDriverConnection.completeScriptedResult(result);

        return this;
    }

    /**
     * Script a result COMPUTED for each statement no rule matches —
     * the seam for a fake that models a database, answering whatever
     * the test did not script itself. Returning `null` leaves the
     * statement to the default result; a throw rejects it, as a
     * failing statement would. One fallback per connection: scripting
     * another replaces it.
     */
    public scriptFallbackResult(computeFallback: (statement: CompiledStatement) => ScriptableQueryResult | null): this
    {
        this.computeFallbackResult = computeFallback;

        return this;
    }

    /** Make every later `ping()` reject with this error; `null` restores success. */
    /**
     * Holds each statement `holdStatement` hands a promise back for, once
     * it is sent and before it is answered, until that promise settles —
     * as the server holds a statement blocked on a lock. One per
     * connection: scripting another replaces it.
     */
    public scriptHold(holdStatement: (statement: CompiledStatement) => Promise<void> | null): this
    {
        this.holdStatement = holdStatement;

        return this;
    }

    public scriptPingFailure(error: Error | null): this
    {
        this.pingFailure = error;

        return this;
    }

    /** Make every later `resetSession()` reject with this error; `null` restores success. */
    public scriptResetSessionFailure(error: Error | null): this
    {
        this.resetSessionFailure = error;

        return this;
    }

    /** How many times `resetSession()` was called — rejected attempts included. */
    public get sessionResetCount(): number
    {
        return this.resetSessionAttempts;
    }

    /**
     * Mirrors the real adapter's session reset: rejects on a dead or
     * closed connection, counts the attempt either way, and pays the
     * same configured `executeLatencyMs` as a real round trip — so a
     * slow reset is representable in the fast tier. The fake holds
     * no actual session state to wipe — the counter IS the observable.
     */
    public async resetSession(): Promise<void>
    {
        this.resetSessionAttempts += 1;
        this.rejectWhenUnusable();
        await this.applyExecuteLatency();

        if (this.resetSessionFailure !== null)
        {
            throw this.resetSessionFailure;
        }
    }

    /**
     * Make every later `close()` reject with this error; `null`
     * restores success. A failed close still counts the attempt AND
     * still marks the connection closed — mirroring the real adapter,
     * where pg's `Client.end()` flags the client not-queryable
     * synchronously at entry, so once close() has been CALLED every
     * later query rejects whether the close promise settled or
     * rejected. A fake that stayed queryable after a failed close
     * would let suites depend on a state the real driver never has.
     */
    public scriptCloseFailure(error: Error | null): this
    {
        this.closeFailure = error;

        return this;
    }

    /**
     * Make every cursor this connection opens reject its `close()` —
     * the portal-close failure a stream's teardown has to survive
     * without losing the failure that ended the stream itself.
     */
    public scriptCursorCloseFailure(error: Error | null): this
    {
        this.cursorCloseFailure = error;

        return this;
    }

    /**
     * Announce the death of this connection — the fake's stand-in for
     * a killed backend or dropped socket. At most one announcement
     * ever happens; later calls are ignored.
     */
    public simulateDeath(error?: DatabaseError): void
    {
        if (this.announcedDeath !== null)
        {
            return;
        }

        this.announcedDeath = error
            ?? new ConnectionLostError(this.targetDescription, "the fake connection was killed");

        for (const notifyDeath of this.deathListeners)
        {
            notifyDeath(this.announcedDeath);
        }

        this.deathListeners.length = 0;
    }

    public async execute(statement: CompiledStatement): Promise<DriverQueryResult>
    {
        this.statementLog.push(statement);
        this.rejectWhenUnusable();
        await this.applyExecuteLatency();
        this.rejectStackedStatements(statement);

        const hold = this.holdStatement?.(statement) ?? null;

        if (hold !== null)
        {
            await hold;
        }

        const matchedRule = this.scriptedRules.find((rule) => statement.text.includes(rule.textFragment));

        if (matchedRule === undefined)
        {
            return this.resolveUnmatchedResult(statement);
        }

        if (matchedRule.outcome.kind === "failure")
        {
            throw matchedRule.outcome.error;
        }

        if (matchedRule.outcome.kind === "rows-then-failure")
        {
            throw matchedRule.outcome.error;
        }

        if (matchedRule.outcome.kind === "parameter-echo")
        {
            const echoColumnName = matchedRule.outcome.columnName;

            return {
                rows: [{ [echoColumnName]: statement.parameters.at(0) ?? null }],
                affectedCount: null,
                columnNames: [echoColumnName],
            };
        }

        if (matchedRule.outcome.kind === "computed")
        {
            return FakeDriverConnection.completeScriptedResult(matchedRule.outcome.computeResult(statement));
        }

        return matchedRule.outcome.result;
    }

    /**
     * Mirrors the real driver's pinned extended protocol: Postgres
     * rejects stacked text in `execute()` at the server (SQLSTATE
     * 42601), before any statement runs — so the fake must too, ahead
     * of script matching, or fake-based suites could assert stacked
     * behaviour that is impossible live. `executeRaw` stays the one
     * multi-statement surface, exactly as on the real driver.
     */
    private rejectStackedStatements(statement: CompiledStatement): void
    {
        const failure = this.resolveStackedStatementFailure(statement);

        if (failure !== null)
        {
            throw failure;
        }
    }

    /** The server's 42601 for stacked text, or `null` when the statement carries one command; thrown by `execute()`, served by a cursor's first read. */
    private resolveStackedStatementFailure(statement: CompiledStatement): QueryExecutionError | null
    {
        if (new SqlLexer(statement.text).scan().hasStatementSeparator === false)
        {
            return null;
        }

        return new QueryExecutionError(
            "cannot insert multiple commands into a prepared statement",
            { sqlState: "42601", sql: statement.text, parameterCount: statement.parameters.length }
        );
    }

    /**
     * Mirrors the real adapter's cursor open: an unusable connection
     * is refused at the call, and the returned cursor serves the
     * MATCHED script — a result (or the default) sliced into
     * `batchSize` batches, a scripted failure rejecting every read.
     * The cursor is recorded on `openedCursors` before the guards run,
     * keeping recording attempt-based.
     *
     * Stacked text is NOT refused here. The real adapter only
     * constructs the native cursor and submits it, so nothing has
     * reached the server yet: the 42601 arrives from the first
     * `read()`, which is what `resolveCursorScript` reproduces. Only
     * `execute()`, which does round-trip at the call, refuses at the
     * call.
     */
    public async openCursor(statement: CompiledStatement, batchSize: number): Promise<DriverCursor>
    {
        const cursor = new FakeDriverCursor({
            statement,
            batchSize,
            script: this.resolveCursorScript(statement),
            resolveConnectionLoss: () => this.resolveConnectionLoss(),
        });

        if (this.cursorCloseFailure !== null)
        {
            cursor.scriptCloseFailure(this.cursorCloseFailure);
        }

        this.openedCursorLog.push(cursor);
        this.rejectWhenUnusable();
        await this.applyExecuteLatency();

        return cursor;
    }

    /**
     * The cursor's view of the script table: the same first-match
     * rule as `execute()`, collapsed to what a cursor can serve —
     * rows to slice or a failure to reject with. A parameter echo
     * serves its one echo row, so the contract suite can prove bound
     * values travel through the cursor path exactly as through
     * `execute()`.
     */
    private resolveCursorScript(statement: CompiledStatement): FakeDriverCursorScript
    {
        const stackedTextFailure = this.resolveStackedStatementFailure(statement);

        if (stackedTextFailure !== null)
        {
            return { kind: "failure", error: stackedTextFailure };
        }

        const matchedRule = this.scriptedRules.find((rule) => statement.text.includes(rule.textFragment));

        if (matchedRule === undefined)
        {
            const unmatchedResult = this.resolveUnmatchedResult(statement);

            return {
                kind: "batches",
                rows: unmatchedResult.rows,
                columnNames: unmatchedResult.columnNames,
            };
        }

        if (matchedRule.outcome.kind === "failure")
        {
            return { kind: "failure", error: matchedRule.outcome.error };
        }

        if (matchedRule.outcome.kind === "rows-then-failure")
        {
            return {
                kind: "batches-then-failure",
                rows: matchedRule.outcome.result.rows,
                columnNames: matchedRule.outcome.result.columnNames,
                failAfterRows: matchedRule.outcome.failAfterRows,
                error: matchedRule.outcome.error,
            };
        }

        if (matchedRule.outcome.kind === "parameter-echo")
        {
            const echoColumnName = matchedRule.outcome.columnName;

            return {
                kind: "batches",
                rows: [{ [echoColumnName]: statement.parameters.at(0) ?? null }],
                columnNames: [echoColumnName],
            };
        }

        if (matchedRule.outcome.kind === "computed")
        {
            const computedResult = FakeDriverConnection.completeScriptedResult(matchedRule.outcome.computeResult(statement));

            return { kind: "batches", rows: computedResult.rows, columnNames: computedResult.columnNames };
        }

        return {
            kind: "batches",
            rows: matchedRule.outcome.result.rows,
            columnNames: matchedRule.outcome.result.columnNames,
        };
    }

    public async executeRaw(sqlText: string): Promise<void>
    {
        this.rawTextLog.push(sqlText);
        this.rejectWhenUnusable();
        await this.applyExecuteLatency();

        const matchedRule = this.scriptedRules.find((rule) => sqlText.includes(rule.textFragment));

        if (matchedRule !== undefined && matchedRule.outcome.kind === "failure")
        {
            throw matchedRule.outcome.error;
        }
    }

    public async ping(): Promise<void>
    {
        this.pingAttempts += 1;
        this.rejectWhenUnusable();

        if (this.pingFailure !== null)
        {
            throw this.pingFailure;
        }
    }

    public onDeath(notifyDeath: (error: DatabaseError) => void): void
    {
        if (this.announcedDeath !== null)
        {
            notifyDeath(this.announcedDeath);

            return;
        }

        this.deathListeners.push(notifyDeath);
    }

    public isEncrypted(): boolean
    {
        return this.encrypted;
    }

    public async close(): Promise<void>
    {
        this.closeCalls += 1;

        // Closed BEFORE the failure check: calling close() is what makes
        // the real client not-queryable (pg flags it synchronously at
        // entry), so the fake is terminal from this line on even when
        // the teardown itself rejects below.
        this.isClosedDeliberately = true;

        if (this.closeLatencyMs > 0)
        {
            await Bun.sleep(this.closeLatencyMs);
        }

        if (this.closeFailure !== null)
        {
            throw this.closeFailure;
        }
    }

    /**
     * The real adapter rejects work on a closed or dead client with a
     * connection-loss translation; the fake mirrors that with a fresh
     * error per attempt, the announced death riding in `cause` when
     * one exists. The read has two consumers: this guard throws it,
     * and the fake cursors reject their reads with it — the same
     * one-callback shape the real cursor adapter receives.
     */
    private resolveConnectionLoss(): ConnectionLostError | null
    {
        if (this.isClosedDeliberately)
        {
            return new ConnectionLostError(
                this.targetDescription,
                "the fake connection was closed and is not queryable"
            );
        }

        if (this.announcedDeath !== null)
        {
            return new ConnectionLostError(
                this.targetDescription,
                "the fake connection has died and is not queryable",
                { cause: this.announcedDeath }
            );
        }

        return null;
    }

    private rejectWhenUnusable(): void
    {
        const connectionLoss = this.resolveConnectionLoss();

        if (connectionLoss !== null)
        {
            throw connectionLoss;
        }
    }

    /**
     * What a statement no rule matched resolves with: the fallback's
     * answer, or the default when it has none.
     */
    private resolveUnmatchedResult(statement: CompiledStatement): DriverQueryResult
    {
        const fallbackResult = this.computeFallbackResult?.(statement) ?? null;

        return fallbackResult === null ? this.defaultResult : FakeDriverConnection.completeScriptedResult(fallbackResult);
    }

    private async applyExecuteLatency(): Promise<void>
    {
        if (this.executeLatencyMs > 0)
        {
            await Bun.sleep(this.executeLatencyMs);
        }
    }

    /**
     * Fills a scripted result's omitted `columnNames` from the first
     * row's keys in authoring order — see {@link ScriptableQueryResult}
     * for why order-probing tests must script them explicitly.
     */
    private static completeScriptedResult(result: ScriptableQueryResult): DriverQueryResult
    {
        const firstRow = result.rows.at(0);

        return {
            rows: result.rows,
            affectedCount: result.affectedCount,
            columnNames: result.columnNames ?? (firstRow === undefined ? [] : Object.keys(firstRow)),
        };
    }
}
