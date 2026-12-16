import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { TransactionBeginModes } from "#voltis/modules/Database/Types/TransactionBeginModes";

/**
 * The dialect seam beneath the SQL compilers — everything about
 * SQL-text emission that varies per database engine, including the
 * transaction-control vocabulary the `TransactionRunner` sends.
 * `PostgresDialect` (`$n` placeholders, `"ident"` double-quoting) is
 * the sole implementation; supporting MySQL means a dialect emitting
 * `?` placeholders and backtick identifiers here, plus a driver —
 * nothing between the compilers and the wire changes.
 */
export interface SqlDialect
{
    /**
     * The engine's ceiling for a timeout setting, in milliseconds —
     * the upper bound of the honest domain for every timeout option
     * the begin recipe emits. Postgres's timeout settings are int32
     * values, so anything above 2 147 483 647 would pass a bare
     * safe-integer check and then fail at the server.
     */
    readonly maximumTimeoutSettingMs: number;

    /**
     * The most parameters one statement can bind. The query grammar
     * refuses a statement binding more as it compiles, before any SQL.
     */
    readonly maximumBindParameters: number;

    /** The bind placeholder for a 1-based parameter position (`$3`, `?`, …). */
    parameterPlaceholder(position: number): string;

    /**
     * Escape a (possibly dot-qualified) identifier for direct splicing
     * into SQL text. Throws `SqlCompilationError` for shapes the
     * engine cannot represent (e.g. an empty segment).
     */
    escapeIdentifier(name: string): string;

    /**
     * Escape ONE identifier — a table, alias, column or type name — as
     * a single segment, never split on dots: the query grammar's path,
     * where every name is one identifier by declaration and a dot
     * inside it is literal. Throws `SqlCompilationError` for what no
     * engine can carry (an empty name, an embedded NUL).
     */
    escapeIdentifierSegment(name: string): string;

    /**
     * The begin recipe: one `BEGIN` carrying the requested mode
     * keywords, followed by one transaction-scoped timeout statement
     * per requested timeout — every setting reverts at transaction
     * end, so a pooled session is returned exactly as borrowed. With
     * nothing requested the recipe is exactly one bare `BEGIN`.
     */
    composeBeginStatements(modes: TransactionBeginModes): readonly CompiledStatement[];

    composeCommitStatement(): CompiledStatement;

    composeRollbackStatement(): CompiledStatement;

    /**
     * The savepoint trio operates on framework-generated names
     * (`voltis_savepoint_1`, …), escaped through
     * {@link escapeIdentifier} as defence in depth.
     */
    composeSavepointStatement(savepointName: string): CompiledStatement;

    /** Roll back to the savepoint — Postgres's own recovery from an aborted scope. */
    composeRollbackToSavepointStatement(savepointName: string): CompiledStatement;

    /** Release the savepoint after its scope succeeded. */
    composeReleaseSavepointStatement(savepointName: string): CompiledStatement;
}
