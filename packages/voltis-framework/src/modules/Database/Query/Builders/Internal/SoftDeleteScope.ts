import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SoftDeleteMode } from "@voltis/modules/Database/Query/Builders/Types/SoftDeleteMode";
import type { SoftDeleteTable } from "@voltis/modules/Database/Query/Builders/Types/SoftDeleteTable";

/**
 * Which retired rows a statement reads: a mode for every soft-delete
 * source, and modes for the sources `withTrashed()` / `onlyTrashed()`
 * named by alias. Immutable; each call returns a new scope, and the
 * last call to name a source wins for it.
 *
 * Named tables are checked in two places: here, at the call, that the
 * table declares the option at all, and by the assembler, when the
 * statement is built, that the statement reads it — a source joined
 * after the call still counts. An `onlyTrashed()` naming no table is
 * checked by the assembler too, when the statement is built, that the
 * statement reads a table declaring the option.
 */
export class SoftDeleteScope
{
    /** Every soft-delete source hides its retired rows: the scope a statement starts with. */
    public static readonly LIVE: SoftDeleteScope = new SoftDeleteScope(SoftDeleteMode.Live, new Map<string, SoftDeleteMode>());

    private constructor(
        private readonly modeForUnnamedSources: SoftDeleteMode,
        private readonly modesByAlias: ReadonlyMap<string, SoftDeleteMode>
    )
    {
    }

    /**
     * The scope after `verb`: with no tables, `mode` for every source,
     * replacing what earlier calls named; otherwise `mode` for the
     * named tables, each of which must declare the option.
     */
    public withMode(verb: string, mode: SoftDeleteMode, tables: readonly SoftDeleteTable[]): SoftDeleteScope
    {
        if (tables.length === 0)
        {
            return new SoftDeleteScope(mode, new Map<string, SoftDeleteMode>());
        }

        const modesByAlias = new Map(this.modesByAlias);

        for (const table of tables)
        {
            if (table.$definition.softDeleteColumn === null)
            {
                throw new QueryBuildError(`${verb} names '${table.$alias}', whose table() declares no softDeletes option`);
            }

            modesByAlias.set(table.$alias, mode);
        }

        return new SoftDeleteScope(this.modeForUnnamedSources, modesByAlias);
    }

    /**
     * Whether the last call naming no table was `onlyTrashed()`, asking
     * for only the retired rows of every source.
     */
    public asksOnlyRetiredRowsOfEverySource(): boolean
    {
        return this.modeForUnnamedSources === SoftDeleteMode.OnlyTrashed;
    }

    /** The mode for the source under `alias`. */
    public modeFor(alias: string): SoftDeleteMode
    {
        return this.modesByAlias.get(alias) ?? this.modeForUnnamedSources;
    }

    /** The aliases a call named, with the verb that named each — what the assembler checks the statement reads. */
    public namedSources(): readonly { readonly alias: string; readonly verb: string }[]
    {
        return [...this.modesByAlias].map(([alias, mode]) => ({ alias, verb: SoftDeleteScope.verbFor(mode) }));
    }

    private static verbFor(mode: SoftDeleteMode): string
    {
        switch (mode)
        {
            case SoftDeleteMode.WithTrashed:
                return "withTrashed()";
            case SoftDeleteMode.OnlyTrashed:
                return "onlyTrashed()";
            case SoftDeleteMode.Live:
                return "a soft-delete scope";
            default:
                return SoftDeleteScope.unknownMode(mode);
        }
    }

    private static unknownMode(mode: never): never
    {
        throw new QueryBuildError(`unknown soft-delete mode '${String(mode)}'`);
    }
}
