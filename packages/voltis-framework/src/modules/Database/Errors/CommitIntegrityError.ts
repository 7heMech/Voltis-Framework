import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * The database's answer to a commit statement did not match the plan:
 * rows returned by an INSERT that do not match the keys sent, an UPDATE
 * that affected more than one row, a DELETE that affected more rows
 * than it named, or — from an INSERT the commit ran on its own — rows
 * that could not be decoded, the decode failure then being its `cause`.
 * Nothing is applied to the objects in memory, so one row's values are
 * never attached to another object. A commit inside a transaction is
 * rolled back, and its staged writes stay staged. A statement the
 * commit ran on its own cannot be, which `rolledBack` says: its writes
 * stand, or may, so the commit's staged writes are cleared and its
 * afterCommit callbacks dropped, and a retried `commit()` writes
 * nothing twice. Ordinary use reaches it only through a lone INSERT
 * returning a value its column's declaration cannot read — an int8
 * beyond 2^53 - 1 read `asNumber()`, a temporal value the datetime
 * primitives cannot represent; otherwise it guards against a driver,
 * trigger or rule changing the rows a statement targeted.
 */
export class CommitIntegrityError extends DatabaseError
{
    public static override readonly displayName: string = "CommitIntegrityError";

    public override readonly code = "database-commit-integrity" as const;
    public readonly tableName: string;

    /**
     * Whether the commit's writes were rolled back: `false` for a
     * statement the commit ran on its own, whose writes stand, or may,
     * so the commit's staged writes were cleared and its callbacks
     * dropped.
     */
    public readonly rolledBack: boolean;

    /**
     * @param expectation What the plan expected and what came back —
     * counts, column names, or what could not be read — never a value.
     */
    public constructor(tableName: string, expectation: string, rolledBack: boolean, options?: { cause?: unknown })
    {
        super(CommitIntegrityError.messageFor(tableName, expectation, rolledBack), options);
        this.name = "CommitIntegrityError";
        this.tableName = tableName;
        this.rolledBack = rolledBack;
    }

    private static messageFor(tableName: string, expectation: string, rolledBack: boolean): string
    {
        const remedy = "Check for a trigger or rule that changes the rows these statements target.";

        if (rolledBack)
        {
            return `commit() was rolled back because the database's answer for table '${tableName}' did not ` +
                `match the plan: ${expectation}. Nothing was applied to the objects in memory, and the commit's ` +
                `staged writes stay staged. ${remedy}`;
        }

        return `commit() ran one statement on its own for table '${tableName}', and the database's answer did ` +
            `not match the plan: ${expectation}. That statement has taken effect and cannot be rolled back: ` +
            `nothing was applied to the objects in memory, and the commit's staged writes were cleared and its ` +
            `afterCommit callbacks dropped, so a retried commit() writes nothing twice. ${remedy}`;
    }
}
