import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";

/**
 * An object another request's unit of work loaded was handed to this
 * one — staged, removed, restored, unstaged, asked for its version, or
 * given to `load()` — typically an entity cached in a singleton field
 * and reused by a later request. Every tracked object records the unit
 * of work that owns it, so the call is refused instead of writing from
 * the wrong request, or attaching one request's rows to another's
 * object.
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
            `The unit of work cannot use ${PersistedSubject.describe(tableName, entityName)} that another ` +
            `request's unit of work loaded: an object belongs to the request that loaded it. Find it again in ` +
            `this request, and keep per-request objects out of singletons and caches.`,
            options
        );
        this.name = "CrossRequestEntityError";
        this.tableName = tableName;
        this.entityName = entityName;
    }
}
