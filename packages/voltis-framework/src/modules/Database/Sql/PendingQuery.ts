import { EmptyResultError } from "@voltis/modules/Database/Errors/EmptyResultError";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { QueryExecutor } from "@voltis/modules/Database/Types/QueryExecutor";
import type { SqlFragment } from "@voltis/modules/Database/Sql/SqlFragment";
import type { TaggedSqlCompiler } from "@voltis/modules/Database/Sql/TaggedSqlCompiler";

/**
 * The handle a tagged SQL template returns: LAZY (nothing executes
 * until a consumer asks) and SINGLE-FLIGHT (the first consumption
 * executes; every later consumption shares the same memoised outcome,
 * rejection included — a failed write is never silently re-run).
 *
 * Consumption surfaces: `await`ing the handle (it is thenable) yields
 * all rows; `first()` yields the first row or `null`; `value()` yields
 * the first column of the first row (throwing `EmptyResultError` over
 * zero rows); `affected()` yields the server-reported affected count,
 * `null` when the statement class reports none. `toStatement()`
 * compiles the IR without executing — for logging, debugging, and
 * inspection.
 *
 * An unconsumed handle doubles as a composable fragment: interpolate
 * it into another template and the compiler splices it inline via
 * `toFragment()`, renumbering its binds.
 *
 * The `Row` generic is a typed lens, not validation — it asserts the
 * row shape; nothing checks it at runtime.
 */
export class PendingQuery<Row extends DatabaseRow = DatabaseRow> implements PromiseLike<readonly Row[]>
{
    private executionOutcome: Promise<DriverQueryResult> | null = null;

    public constructor(
        private readonly sourceFragment: SqlFragment,
        private readonly compiler: TaggedSqlCompiler,
        private readonly executor: QueryExecutor
    ) {}

    public then<FulfilledResult = readonly Row[], RejectedResult = never>(
        onFulfilled?: ((rows: readonly Row[]) => FulfilledResult | PromiseLike<FulfilledResult>) | null,
        onRejected?: ((reason: unknown) => RejectedResult | PromiseLike<RejectedResult>) | null
    ): Promise<FulfilledResult | RejectedResult>
    {
        return this.rows().then(onFulfilled, onRejected);
    }

    public async first(): Promise<Row | null>
    {
        const rows = await this.rows();

        return rows.at(0) ?? null;
    }

    public async value<Value extends DatabaseValue = DatabaseValue>(): Promise<Value>
    {
        const result = await this.executeOnce();
        const firstRow = result.rows.at(0);

        if (firstRow === undefined)
        {
            throw new EmptyResultError(this.toStatement().text);
        }

        // The driver-reported projection order is the honest "first
        // column" — object-key enumeration reorders integer-like names
        // (`select "2024", "2023"` enumerates ascending) and would
        // return the wrong cell.
        const firstColumnName = result.columnNames.at(0);

        if (firstColumnName === undefined)
        {
            // A zero-column row cannot yield a value — the same
            // nothing-to-return failure as zero rows.
            throw new EmptyResultError(this.toStatement().text);
        }

        return firstRow[firstColumnName] as Value;
    }

    public async affected(): Promise<number | null>
    {
        return (await this.executeOnce()).affectedCount;
    }

    public toStatement(): CompiledStatement
    {
        return this.compiler.compile(this.sourceFragment);
    }

    public toFragment(): SqlFragment
    {
        return this.sourceFragment;
    }

    private rows(): Promise<readonly Row[]>
    {
        // The lens cast: the driver hands back honest DatabaseRow
        // objects; Row narrows the view without runtime checking.
        return this.executeOnce().then((result) => result.rows as readonly Row[]);
    }

    private executeOnce(): Promise<DriverQueryResult>
    {
        if (this.executionOutcome === null)
        {
            this.executionOutcome = this.compileAndExecute();
        }

        return this.executionOutcome;
    }

    /**
     * Async so a compilation throw becomes a rejection — a thenable
     * must never throw synchronously from consumption.
     */
    private async compileAndExecute(): Promise<DriverQueryResult>
    {
        return await this.executor(this.toStatement());
    }
}
