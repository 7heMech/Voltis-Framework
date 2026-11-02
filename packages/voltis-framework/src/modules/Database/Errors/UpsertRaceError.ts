import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import type { UpsertOperation } from "@voltis/modules/Database/Types/UpsertOperation";

/**
 * An upsert settled on no row, twice: each time, its statement left the
 * matching row alone — `firstOrCreate()`'s, which writes nothing to a
 * row that exists, or `updateOrCreate()`'s, when every value was
 * already stored — and a concurrent transaction removed that row before
 * the read that followed found it.
 */
export class UpsertRaceError extends DatabaseError
{
    public static override readonly displayName: string = "UpsertRaceError";

    public override readonly code = "database-upsert-race" as const;
    public readonly operation: UpsertOperation;
    public readonly tableName: string;

    public constructor(operation: UpsertOperation, tableName: string, options?: { cause?: unknown })
    {
        super(
            `${operation} on table '${tableName}' settled on no row, after one retry: a concurrent transaction ` +
            `kept removing the matching row between the upsert, which left it alone, and the read that followed. ` +
            `Retry the operation.`,
            options
        );
        this.name = "UpsertRaceError";
        this.operation = operation;
        this.tableName = tableName;
    }
}
