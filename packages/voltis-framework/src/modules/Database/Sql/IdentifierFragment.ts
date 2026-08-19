import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";

/**
 * A dynamic identifier (column / table / schema name) destined for
 * ESCAPING, never binding — `identifier(sortColumn)` wraps the name in
 * one of these, and the tagged compiler splices it through
 * `SqlDialect.escapeIdentifier` at compile time. Identifiers are one
 * of the two deliberate paths from an interpolation to SQL text (the
 * other is fragment splicing); everything else binds.
 *
 * Dots qualify (`user.email` → `"user"."email"`); per-segment shape
 * validation lives in the dialect. Construction rejects only what no
 * engine can represent: an empty name, or one containing NUL.
 */
export class IdentifierFragment
{
    public readonly name: string;

    public constructor(name: string)
    {
        if (name.length === 0)
        {
            throw new SqlCompilationError("An identifier cannot be empty.");
        }

        if (name.includes("\0"))
        {
            throw new SqlCompilationError("An identifier cannot contain a NUL character.");
        }

        this.name = name;
    }
}
