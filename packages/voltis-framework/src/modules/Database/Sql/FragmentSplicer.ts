import { DatabaseValueDomain } from "@voltis/modules/Database/Sql/DatabaseValueDomain";
import { IdentifierFragment } from "@voltis/modules/Database/Sql/IdentifierFragment";
import { PendingQuery } from "@voltis/modules/Database/Sql/PendingQuery";
import { SPLICE_INTO } from "@voltis/modules/Database/Sql/SpliceProtocol";
import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";
import { SqlFragment } from "@voltis/modules/Database/Sql/SqlFragment";
import type { SpliceSink } from "@voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";
import type { SqlInterpolation } from "@voltis/modules/Database/Types/SqlInterpolation";
import type { SqlSpliceable } from "@voltis/modules/Database/Sql/SpliceProtocol";

/**
 * The ONE walk from a fragment tree to SQL text, shared by the tagged
 * compiler and the query grammar — so a `sql` fragment inside a builder
 * and a builder inside a template renumber their binds identically.
 * Every plain interpolation becomes a bound parameter; the deliberate
 * non-bind paths are an `IdentifierFragment` (escaped through the
 * dialect), a nested fragment or an unconsumed `PendingQuery` (spliced
 * inline, their own interpolations continuing the shared numbering),
 * and a `SqlSpliceable` (the splice protocol — the value writes itself).
 *
 * Two rules the byte-identity of the tagged output rests on: a
 * parameter is pushed BEFORE its placeholder is written (the
 * placeholder's number IS the parameter count after the push), and a
 * `PendingQuery` is re-walked on every splice, never memoised — the same
 * fragment spliced twice duplicates its binds by design, because a
 * fragment is a template, not a shared bind.
 */
export class FragmentSplicer
{
    public constructor(private readonly dialect: SqlDialect) {}

    public splice(fragment: SqlFragment, sink: SpliceSink): void
    {
        for (let pieceIndex = 0; pieceIndex < fragment.strings.length; pieceIndex += 1)
        {
            sink.textPieces.push(fragment.strings[pieceIndex]);

            if (pieceIndex < fragment.values.length)
            {
                this.spliceInterpolation(fragment.values[pieceIndex], sink);
            }
        }
    }

    /**
     * The parameter admits `undefined` deliberately: the type system
     * bans it at every call site, but a plain-JavaScript caller (or a
     * sparse values array) can still smuggle one in at runtime, and it
     * must fail loud here rather than reach the wire as an accidental
     * NULL.
     */
    private spliceInterpolation(interpolation: SqlInterpolation | undefined, sink: SpliceSink): void
    {
        if (interpolation === undefined)
        {
            throw new SqlCompilationError("A template interpolation is undefined — use null for SQL NULL.");
        }

        if (interpolation instanceof IdentifierFragment)
        {
            sink.textPieces.push(this.dialect.escapeIdentifier(interpolation.name));
            return;
        }

        if (interpolation instanceof PendingQuery)
        {
            this.splice(interpolation.toFragment(), sink);
            return;
        }

        if (interpolation instanceof SqlFragment)
        {
            this.splice(interpolation, sink);
            return;
        }

        if (FragmentSplicer.isSpliceable(interpolation))
        {
            interpolation[SPLICE_INTO](sink, this.dialect);
            return;
        }

        if (DatabaseValueDomain.isValue(interpolation) === false)
        {
            throw new SqlCompilationError(
                `A template interpolation is ${DatabaseValueDomain.describe(interpolation)}, not a database value — ` +
                `${DatabaseValueDomain.remedy(interpolation)}.`
            );
        }

        sink.parameters.push(interpolation);
        sink.textPieces.push(this.dialect.parameterPlaceholder(sink.parameters.length));
    }

    /** The protocol check: an object carrying the symbol-keyed method. A primitive, `null`, an array or a plain value object never does. */
    private static isSpliceable(interpolation: SqlInterpolation): interpolation is SqlSpliceable
    {
        return typeof interpolation === "object"
            && interpolation !== null
            && typeof (interpolation as Partial<SqlSpliceable>)[SPLICE_INTO] === "function";
    }
}
