import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * The foreign keys among the tables one commit writes form a cycle, so
 * no table can be written first. A cycle is accepted only when every
 * foreign key in it is declared `deferrable initially deferred`, which
 * moves the check to COMMIT.
 */
export class WriteOrderCycleError extends DatabaseError
{
    public static override readonly displayName: string = "WriteOrderCycleError";

    public override readonly code = "database-write-order-cycle" as const;

    /** The tables in the cycle. */
    public readonly tableNames: readonly string[];

    public constructor(tableNames: readonly string[], options?: { cause?: unknown })
    {
        super(
            `commit() cannot order the writes for tables ` +
            `${tableNames.map((tableName) => `'${tableName}'`).join(", ")}: their foreign keys form a cycle, so no ` +
            `table can be written first. Declare one of those foreign keys deferrable initially deferred, or ` +
            `split the writes over two commit() calls inside one transactional().`,
            options
        );
        this.name = "WriteOrderCycleError";
        this.tableNames = tableNames;
    }
}
