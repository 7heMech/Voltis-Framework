import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { RequestOwnedObjectReason } from "@voltis/modules/Database/Types/RequestOwnedObjectReason";

/**
 * An object the ORM handed out — a row or an entity a repository
 * loaded, a row from `make()`, an entity created inside a request —
 * was used outside the request that owns it: from another request's
 * scope or its `runOutside()` work (`other-request`), typically through
 * a singleton field or a cache the first request put it in; from code
 * no request runs, such as a timer or a listener set at boot
 * (`outside-request`); or after its own request had ended
 * (`request-ended`), from a timer or a promise that outlived it. The
 * object refuses at the property, before any value leaves it; a
 * repository or unit-of-work call given it refuses it before any SQL,
 * and assigning it onto another object refuses it too. So its data
 * does not reach another request through the object — though a class
 * instance it holds that the ORM neither owns nor copies, such as a
 * value object, is handed out as it is, being taken as immutable.
 * Names the object's class and table, never a value.
 */
export class RequestOwnedObjectError extends DatabaseError
{
    public static override readonly displayName: string = "RequestOwnedObjectError";

    public override readonly code = "database-request-owned-object" as const;
    public readonly reason: RequestOwnedObjectReason;

    /** The table the object is tracked under, or `null` for one not tracked yet. */
    public readonly tableName: string | null;

    /** The entity's class name, or `null` for a row. */
    public readonly entityName: string | null;

    public constructor(
        reason: RequestOwnedObjectReason,
        tableName: string | null,
        entityName: string | null,
        options?: { cause?: unknown }
    )
    {
        super(RequestOwnedObjectError.messageFor(reason, PersistedSubject.describeOwned(tableName, entityName)), options);
        this.name = "RequestOwnedObjectError";
        this.reason = reason;
        this.tableName = tableName;
        this.entityName = entityName;
    }

    private static messageFor(reason: RequestOwnedObjectReason, subject: string): string
    {
        switch (reason)
        {
            case "other-request":
                return `${subject} belongs to the request it was loaded or made in, and this is another request: an object ` +
                    `the ORM hands out is usable only in its own request. Find it again in this request, and keep ` +
                    `per-request objects out of singletons and caches.`;
            case "outside-request":
                return `${subject} belongs to the request it was loaded or made in, and this code runs outside any ` +
                    `request: an object the ORM hands out is usable only in its own request. Read what you need ` +
                    `inside the request, and hand on a copy, never the object.`;
            case "request-ended":
                return `${subject} belongs to a request that has ended: an object the ORM hands out is usable only ` +
                    `in its own request, and never after it. Copy what you need while the request runs, or find it ` +
                    `again in the request that needs it.`;
        }
    }
}
