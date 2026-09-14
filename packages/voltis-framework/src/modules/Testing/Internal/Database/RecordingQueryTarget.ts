import { FakeDriverCursor } from "@voltis/modules/Testing/Internal/Database/FakeDriverCursor";
import { StreamReleaseOutcome } from "@voltis/modules/Database/Query/Execution/Types/StreamReleaseOutcome";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DriverCursor } from "@voltis/modules/Database/Types/DriverCursor";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { OpenStream } from "@voltis/modules/Database/Query/Execution/Types/OpenStream";
import type { QueryTarget } from "@voltis/modules/Database/Query/Execution/QueryTarget";
import type { ResolvedStreamOptions } from "@voltis/modules/Database/Query/Execution/Types/ResolvedStreamOptions";
import type { StreamConnectionLease } from "@voltis/modules/Database/Query/Execution/Types/StreamConnectionLease";

/** One statement the target was asked to run, with the side the builder declared for it. */
export type RecordedExecution = {
    readonly statement: CompiledStatement;
    readonly naturalSide: ConnectionSide;
};

/** One stream the target was asked to open, with its resolved options and the lease it handed back. */
export type RecordedStream = {
    readonly statement: CompiledStatement;
    readonly naturalSide: ConnectionSide;
    readonly options: ResolvedStreamOptions;
    readonly lease: RecordingStreamLease;
};

/** What a scripted rule answers with: a full driver result, or a rejection. */
type ScriptedOutcome =
    | { readonly kind: "result"; readonly result: DriverQueryResult }
    | { readonly kind: "failure"; readonly error: Error }
    | { readonly kind: "responder"; readonly respond: (statement: CompiledStatement, naturalSide: ConnectionSide) => DriverQueryResult };

type ScriptedRule = {
    readonly textFragment: string;
    readonly outcome: ScriptedOutcome;
};

/**
 * The lease a recording target hands a stream: it records what the
 * stream did to it and serves rows from a `FakeDriverCursor`, so a
 * builder-level stream test observes the real `ResultStream` over the
 * real cursor contract without a pool or a driver behind it.
 */
export class RecordingStreamLease implements StreamConnectionLease
{
    public acquireCount = 0;
    public readonly releaseOutcomes: StreamReleaseOutcome[] = [];
    public readonly releaseFailures: unknown[] = [];

    private cursor: FakeDriverCursor | null = null;

    public constructor(
        private readonly statement: CompiledStatement,
        private readonly options: ResolvedStreamOptions,
        private readonly rows: readonly DatabaseRow[],
        private readonly columnNames: readonly string[]
    )
    {
    }

    public async acquire(_stream: OpenStream): Promise<DriverCursor>
    {
        this.acquireCount += 1;
        this.cursor = new FakeDriverCursor({
            statement: this.statement,
            batchSize: this.options.batchSize,
            script: { kind: "batches", rows: this.rows, columnNames: this.columnNames },
            resolveConnectionLoss: () => null,
        });

        return this.cursor;
    }

    public async release(outcome: StreamReleaseOutcome, failure: unknown): Promise<void>
    {
        this.releaseOutcomes.push(outcome);
        this.releaseFailures.push(failure);

        await this.cursor?.close();
    }

    /** The cursor this lease opened, for a case that wants its read and close counts. */
    public get openedCursor(): FakeDriverCursor | null
    {
        return this.cursor;
    }
}

/**
 * A `QueryTarget` that records rather than executes — the seam a
 * builder test drives. It answers by ordered SEQUENCE, by text
 * FRAGMENT, by RESPONDER (the only shape a keyset walk can terminate
 * against, since each step re-issues the same text with new binds), or
 * by a default; an unmatched statement with no default fails loud,
 * because a shape test that reaches an unscripted statement is asking
 * a question nobody answered.
 */
export class RecordingQueryTarget implements QueryTarget
{
    public readonly connectionName: string;
    public readonly executedStatements: RecordedExecution[] = [];
    public readonly openedStreams: RecordedStream[] = [];

    private readonly sequence: DriverQueryResult[] = [];
    private readonly rules: ScriptedRule[] = [];
    private defaultResult: DriverQueryResult | null = null;
    private streamRows: readonly DatabaseRow[] = [];
    private streamColumnNames: readonly string[] = [];

    public constructor(connectionName: string = "recording")
    {
        this.connectionName = connectionName;
    }

    /** Answers the next unscripted statements in order, one result per execution. */
    public scriptSequence(...results: readonly DriverQueryResult[]): this
    {
        this.sequence.push(...results);

        return this;
    }

    /** Answers any statement whose text contains the fragment; the FIRST matching rule wins, for every execution. */
    public scriptResultFor(textFragment: string, result: DriverQueryResult): this
    {
        this.rules.push({ textFragment, outcome: { kind: "result", result } });

        return this;
    }

    /** Rejects any statement whose text contains the fragment. */
    public scriptFailureFor(textFragment: string, error: Error): this
    {
        this.rules.push({ textFragment, outcome: { kind: "failure", error } });

        return this;
    }

    /**
     * Answers from the statement itself — the only way a walk that
     * re-issues one text with a moving boundary can be driven to
     * termination.
     */
    public scriptResponderFor(
        textFragment: string,
        respond: (statement: CompiledStatement, naturalSide: ConnectionSide) => DriverQueryResult
    ): this
    {
        this.rules.push({ textFragment, outcome: { kind: "responder", respond } });

        return this;
    }

    /** Answers anything no rule and no sequence entry claimed. */
    public scriptDefaultResult(result: DriverQueryResult): this
    {
        this.defaultResult = result;

        return this;
    }

    /** The rows every stream this target opens will serve. */
    public scriptStreamRows(rows: readonly DatabaseRow[], columnNames: readonly string[] = []): this
    {
        this.streamRows = rows;
        this.streamColumnNames = columnNames;

        return this;
    }

    /** The statement of the execution at that position, for a case asserting on text. */
    public executedTextAt(position: number): string
    {
        const execution = this.executedStatements[position];

        if (execution === undefined)
        {
            throw new Error(`the target ran ${this.executedStatements.length} statement(s), so there is none at position ${position}`);
        }

        return execution.statement.text;
    }

    public async execute(statement: CompiledStatement, naturalSide: ConnectionSide): Promise<DriverQueryResult>
    {
        this.executedStatements.push({ statement, naturalSide });

        const rule = this.rules.find((candidate) => statement.text.includes(candidate.textFragment));

        if (rule !== undefined)
        {
            if (rule.outcome.kind === "failure")
            {
                throw rule.outcome.error;
            }

            return rule.outcome.kind === "responder" ? rule.outcome.respond(statement, naturalSide) : rule.outcome.result;
        }

        const sequenced = this.sequence.shift();

        if (sequenced !== undefined)
        {
            return sequenced;
        }

        if (this.defaultResult !== null)
        {
            return this.defaultResult;
        }

        throw new Error(`no result was scripted for the statement: ${statement.text}`);
    }

    public openStream(statement: CompiledStatement, naturalSide: ConnectionSide, options: ResolvedStreamOptions): StreamConnectionLease
    {
        const lease = new RecordingStreamLease(statement, options, this.streamRows, this.streamColumnNames);

        this.openedStreams.push({ statement, naturalSide, options, lease });

        return lease;
    }
}

/** A driver result over rows the caller already keyed; `columnNames` defaults to the first row's keys, as the drivers report them. */
export function driverResult(rows: readonly DatabaseRow[], columnNames: readonly string[] = [], affectedCount: number | null = null): DriverQueryResult
{
    return { rows, affectedCount, columnNames: columnNames.length > 0 ? columnNames : Object.keys(rows[0] ?? {}) };
}

/**
 * One row keyed by the POSITIONAL output aliases the grammar emits
 * (`c0`, `c1`, …) — what a driver actually hands back for a builder's
 * statement, whatever the projection's own paths are called.
 */
export function positionalRow(...cells: readonly unknown[]): DatabaseRow
{
    return Object.fromEntries(cells.map((cell, position) => [`c${position}`, cell])) as DatabaseRow;
}
