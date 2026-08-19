import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";
import type { SqlInterpolation } from "@voltis/modules/Database/Types/SqlInterpolation";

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
 */
export class SqlFragment
{
    public constructor(
        public readonly strings: readonly string[],
        public readonly values: readonly SqlInterpolation[]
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
