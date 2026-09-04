import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * An `update` or `delete` reached execution with no `where` clause and
 * no `allowUnrestricted()` — refused before any socket is touched. The
 * guard is against FORGETTING, not against intent: a `where` on a
 * constant true expression is not policed, and `allowUnrestricted()`
 * states in code that touching every row is meant.
 */
export class UnrestrictedWriteError extends DatabaseError
{
    public static override readonly displayName: string = "UnrestrictedWriteError";

    public override readonly code = "database-unrestricted-write-refused" as const;
    public readonly verb: "update" | "delete";
    public readonly tableName: string;

    public constructor(verb: "update" | "delete", tableName: string, options?: { cause?: unknown })
    {
        super(
            `Refusing to ${verb} every row of '${tableName}': the statement has no where clause. Add ` +
            `where(...) to target rows, or call allowUnrestricted() to state that touching every row is intended.`,
            options
        );
        this.name = "UnrestrictedWriteError";
        this.verb = verb;
        this.tableName = tableName;
    }
}
