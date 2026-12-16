import { SqlCompilationError } from "#voltis/modules/Database/Errors/SqlCompilationError";
import type { SqlInterpolation } from "#voltis/modules/Database/Types/SqlInterpolation";

/**
 * The raw pieces of one tagged SQL template: the literal string parts
 * and the interpolations between them, kept UNCOMPILED so fragments
 * splice into other templates with correct parameter renumbering.
 * Emitted text is never rewritten after the fact — the compiler emits
 * placeholders once, in final order, walking the fragment tree.
 *
 * A fragment carries no execution ability; `PendingQuery` wraps one
 * with an executor. Nesting is by containment: an interpolation may
 * itself be a fragment (or an unconsumed `PendingQuery`), to any
 * depth.
 *
 * The interpolation type is a defaulted generic: the tagged compiler's
 * fragments hold `SqlInterpolation`, and the query builder's typed
 * `sql` fragment holds the same domain widened by its expression and
 * table references. One class, one arity invariant, two binding
 * contexts.
 */
export class SqlFragment<Interpolation = SqlInterpolation>
{
    public constructor(
        public readonly strings: readonly string[],
        public readonly values: readonly Interpolation[]
    )
    {
        if (strings.length !== values.length + 1)
        {
            throw new SqlCompilationError(
                `A SQL fragment needs exactly one more string part than interpolations — ` +
                `received ${strings.length} string part(s) for ${values.length} interpolation(s).`
            );
        }
    }
}
