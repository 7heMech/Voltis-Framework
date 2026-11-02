import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * The foreign keys among the tables one commit inserts into, or deletes
 * from, form a cycle, so no table can be written first. A key declared
 * `deferrable initially deferred` is checked at COMMIT and orders
 * nothing, so declaring one key in the cycle that way breaks it; a
 * cycle among tables that are only updated needs no order and is never
 * refused.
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
