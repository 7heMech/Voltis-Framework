import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";

/**
 * An object another unit of work tracks was handed to this one —
 * staged, removed, restored, unstaged, asked for its version, or given
 * to `load()`: typically an entity cached in a singleton field and
 * reused by a later request, or an object a command called in-process
 * shares with its caller, which may read it but has a unit of work of
 * its own. Every tracked object records the unit of work that owns it,
 * so the call is refused instead of writing it through the wrong unit
 * of work, or attaching one's rows to another's object.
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
            `work tracks — another request's, or a command's called in-process, which has a unit of work of its ` +
            `own: each stages only the objects it tracks. Find it again through this unit of work's ` +
            `repositories, and keep per-request objects out of singletons and caches.`,
            options
        );
        this.name = "CrossRequestEntityError";
        this.tableName = tableName;
        this.entityName = entityName;
    }
}
