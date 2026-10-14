import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";

/**
 * An UPDATE the commit planned affected no row: the row was deleted
 * after this request loaded it, or — on a repository that checks a
 * version column — someone saved it since. None of the commit's writes
 * stand — a commit inside a transaction is rolled back, and an UPDATE
 * run on its own changed nothing — and nothing is applied, so the
 * caller can load the row again and reapply the change.
 */
export class StaleEntityError extends DatabaseError
{
    public static override readonly displayName: string = "StaleEntityError";

    public override readonly code = "database-stale-entity" as const;
    public readonly tableName: string;

    /** The entity's class name, or `null` for a row. */
    public readonly entityName: string | null;

    /** Whether the UPDATE also required the version loaded with the row. */
    public readonly versionChecked: boolean;

    public constructor(
        tableName: string,
        entityName: string | null,
        versionChecked: boolean,
        options?: { cause?: unknown }
    )
    {
        super(
            `Updating ${PersistedSubject.describe(tableName, entityName)} affected no row: ` +
            `${StaleEntityError.describeCause(versionChecked)} None of the commit's writes stand, and nothing ` +
            `was applied. Load it again and reapply the change, or let the caller retry.`,
            options
        );
        this.name = "StaleEntityError";
        this.tableName = tableName;
        this.entityName = entityName;
        this.versionChecked = versionChecked;
    }

    private static describeCause(versionChecked: boolean): string
    {
        if (versionChecked)
        {
            return "the row was deleted, or saved by someone else (its version moved on), after this request " +
                "loaded it.";
        }

        return "the row was deleted after this request loaded it.";
    }
}
