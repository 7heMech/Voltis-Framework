import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * `firstOrCreate()` neither inserted its row nor found the existing
 * one, twice: each time, a concurrent transaction removed the matching
 * row between the insert that skipped it and the select that looked
 * for it.
 */
export class UpsertRaceError extends DatabaseError
{
    public static override readonly displayName: string = "UpsertRaceError";

    public override readonly code = "database-upsert-race" as const;
    public readonly tableName: string;

    public constructor(tableName: string, options?: { cause?: unknown })
    {
        super(
            `firstOrCreate() on table '${tableName}' neither inserted its row nor found the existing one, after ` +
            `one retry: a concurrent transaction kept removing the matching row between the insert and the ` +
            `select. Retry the operation.`,
            options
        );
        this.name = "UpsertRaceError";
        this.tableName = tableName;
    }
}
