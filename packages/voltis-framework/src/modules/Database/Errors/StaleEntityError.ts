import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import { PersistedSubject } from "#voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { StaleEntityReason } from "#voltis/modules/Database/Types/StaleEntityReason";

/**
 * The unit of work found an object stale, and refused to go on with it.
 * Either the UPDATE a commit planned to save or restore an object
 * affected no row, because the row was deleted after this request
 * loaded it or, on a repository that checks a version column, someone
 * saved it since (a removal's retirement that finds no live row is no
 * failure, and raises nothing); or `expectVersion()` found the object
 * at another version than the one its caller saw. `reason` names which. 
 * Either way nothing of the refused work stands:
 * a commit's writes are rolled back, or, for an UPDATE run on its own,
 * changed nothing, and `expectVersion()` runs before any SQL. So the
 * caller can load the row again and reapply the change. At the HTTP
 * boundary the framework's default handler answers it with a 409 and
 * a generic body; a userland mapping of it runs first.
 */
export class StaleEntityError extends DatabaseError
{
    public static override readonly displayName: string = "StaleEntityError";

    public override readonly code = "database-stale-entity" as const;
    public readonly reason: StaleEntityReason;
    public readonly tableName: string;

    /** The entity's class name, or `null` for a row. */
    public readonly entityName: string | null;

    /**
     * Whether the version was checked: required by the UPDATE beside the
     * key, or compared by `expectVersion()`, which always checks it.
     */
    public readonly versionChecked: boolean;

    public constructor(
        reason: StaleEntityReason,
        tableName: string,
        entityName: string | null,
        versionChecked: boolean,
        options?: { cause?: unknown }
    )
    {
        super(StaleEntityError.messageFor(reason, PersistedSubject.describe(tableName, entityName), versionChecked), options);
        this.name = "StaleEntityError";
        this.reason = reason;
        this.tableName = tableName;
        this.entityName = entityName;
        this.versionChecked = versionChecked;
    }

    private static messageFor(reason: StaleEntityReason, subject: string, versionChecked: boolean): string
    {
        switch (reason)
        {
            case "update-affected-no-row":
                return `Updating ${subject} affected no row: ${StaleEntityError.describeMissingRow(versionChecked)} ` +
                    `None of the commit's writes stand, and nothing was applied. Load it again and reapply the ` +
                    `change, or let the caller retry.`;
            case "expected-version-mismatch":
                return `The caller expected another version of ${subject} than the one this request holds: someone ` +
                    `saved it after the caller saw it, so the change asked for was made against a state that no ` +
                    `longer stands. Nothing was written. Show the caller the row as it is now, or let them retry.`;
        }
    }

    private static describeMissingRow(versionChecked: boolean): string
    {
        if (versionChecked)
        {
            return "the row was deleted, or saved by someone else (its version moved on), after this request " +
                "loaded it.";
        }

        return "the row was deleted after this request loaded it.";
    }
}
