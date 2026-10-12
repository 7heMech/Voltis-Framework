import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * The database's answer to a commit statement did not match the plan:
 * rows returned by an INSERT that do not match the keys sent, or an
 * UPDATE that affected more than one row. The commit is rolled back and
 * nothing is applied to the objects in memory, so one row's values are
 * never attached to another object. Ordinary use cannot reach it; it
 * guards against a driver, trigger or rule changing the rows a
 * statement targeted.
 */
export class CommitIntegrityError extends DatabaseError
{
    public static override readonly displayName: string = "CommitIntegrityError";

    public override readonly code = "database-commit-integrity" as const;
    public readonly tableName: string;

    /**
     * @param expectation What the plan expected and what came back, as
     * counts and column names.
     */
    public constructor(tableName: string, expectation: string, options?: { cause?: unknown })
    {
        super(
            `commit() was rolled back because the database's answer for table '${tableName}' did not match the ` +
            `plan: ${expectation}. Nothing was applied to the objects in memory. Check for a trigger or rule that ` +
            `changes the rows these statements target.`,
            options
        );
        this.name = "CommitIntegrityError";
        this.tableName = tableName;
    }
}
