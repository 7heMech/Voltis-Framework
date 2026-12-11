import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import { PersistedSubject } from "#voltis/modules/Database/Orm/Internal/PersistedSubject";

/**
 * An object another unit of work of the same request tracks was handed
 * to this one — staged, removed, hard-deleted, restored, unstaged,
 * asked for its version, given to `load()`, or met as a part when a
 * commit is planned: an object a command called in-process shares with
 * its caller, which may read it but has a unit of work of its own, or a
 * request's tracked object given to `load()` by work that request runs
 * outside its frame through `RequestScope.runOutside()`, where no unit
 * of work is active. Every tracked object records the unit of work that
 * owns it, so the call is refused instead of writing it through the
 * wrong unit of work, or attaching one's rows to another's object.
 * Another request's object never gets this far: its own
 * `RequestOwnedObjectError` refuses it first.
 */
export class CrossRequestEntityError extends DatabaseError
{
    public static override readonly displayName: string = "CrossRequestEntityError";

    public override readonly code = "database-cross-request-entity" as const;
    public readonly tableName: string;

    /** The entity's class name, or `null` for a row. */
    public readonly entityName: string | null;

    public constructor(tableName: string, entityName: string | null, options?: { cause?: unknown })
    {
        super(
            `The unit of work cannot use ${PersistedSubject.describe(tableName, entityName)} that another unit of ` +
            `work tracks — a command's called in-process, or its caller's, since a command has a unit of work of ` +
            `its own: each stages only the objects it tracks. Stage it through the unit of work that loaded it, ` +
            `or find it again through this one's repositories.`,
            options
        );
        this.name = "CrossRequestEntityError";
        this.tableName = tableName;
        this.entityName = entityName;
    }
}
