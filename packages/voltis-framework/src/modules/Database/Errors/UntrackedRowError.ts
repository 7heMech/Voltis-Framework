import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { UntrackedRowReason } from "@voltis/modules/Database/Types/UntrackedRowReason";

/**
 * The unit of work refused an object it cannot place: a plain object,
 * which no repository handed out in a request (a literal, a copy, a row
 * read with the query builder or outside any request scope, an entity
 * built outside any request, or a domain object that does not extend
 * `Entity`), an untracked object of this request that already carries
 * a database-generated key, an object this request already holds
 * through another repository or table, a part an aggregate holds that
 * belongs to another owner, an INSERT that collided with a stored row's
 * primary key — a new object's, or an upsert's matched by another
 * unique key — an object this request holds no record of, given to a
 * call that reads what it recorded, such as `versionOf()`, or an object
 * whose row a commit of this request deleted, staged again where its
 * key cannot be inserted again or given to such a call. `reason` names
 * which.
 */
export class UntrackedRowError extends DatabaseError
{
    public static override readonly displayName: string = "UntrackedRowError";

    public override readonly code = "database-untracked-row" as const;
    public readonly reason: UntrackedRowReason;
    public readonly tableName: string;

    /** The entity's class name, or `null` for a row. */
    public readonly entityName: string | null;

    public constructor(
        reason: UntrackedRowReason,
        tableName: string,
        entityName: string | null,
        options?: { cause?: unknown }
    )
    {
        super(UntrackedRowError.messageFor(reason, PersistedSubject.describe(tableName, entityName)), options);
        this.name = "UntrackedRowError";
        this.reason = reason;
        this.tableName = tableName;
        this.entityName = entityName;
    }

    private static messageFor(reason: UntrackedRowReason, subject: string): string
    {
        switch (reason)
        {
            case "not-request-owned":
                return `The unit of work cannot track ${subject}: it is a plain object, which no repository ` +
                    `handed out in this request — a literal, a copy, a row read with the query builder or outside ` +
                    `any request scope, an entity built outside any request, or a domain object that does not ` +
                    `extend Entity — and the unit of work tracks only objects that belong to their request. Make a ` +
                    `new row with make(), find a stored one through its repository, or build the entity, extending ` +
                    `Entity, inside the request.`;
            case "carries-generated-key":
                return `The unit of work cannot write ${subject} that carries a database-generated key but was ` +
                    `not loaded by this request — a new row given such a key by hand, say. Find it through the ` +
                    `repository and change that object instead, or create a new one.`;
            case "tracked-elsewhere":
                return `The unit of work cannot write ${subject} through this repository: this request already ` +
                    `holds the object through another repository or table, where it was loaded or staged, and an ` +
                    `object is written only where it is held.`;
            case "part-owned-elsewhere":
                return `The unit of work cannot write ${subject} as a part where it is now held: it was loaded as ` +
                    `a part of another owner, or of another of its owner's parts, or this commit already writes it ` +
                    `as a part. A part belongs to one owner: remove it from the owner that holds it, and give the ` +
                    `new owner a new part instead.`;
            case "primary-key-collision":
                return `Inserting ${subject} collided with a stored row's primary key: a row with its key already ` +
                    `exists. A new object's INSERT meets this when its key is taken, and an upsert's when it matches ` +
                    `by another unique key than the primary key. Find that row and change it, or give the new row a ` +
                    `key of its own.`;
            case "not-tracked":
                return `The unit of work holds no record of ${subject} in this request, so it has nothing recorded ` +
                    `to read for it, as for a new object before the commit that inserts it, or one read outside any ` +
                    `request scope. Load it through its repository in this request, or commit it first.`;
            case "deleted-by-commit":
                return `The unit of work no longer holds ${subject}: a commit of this request deleted its stored ` +
                    `row, so it has no stored columns or version to read, and no row to change. To store its values ` +
                    `again, create a new object. On a table whose key the application assigns, staging this one ` +
                    `again also inserts its row again; a key the database generated cannot be inserted again.`;
        }
    }
}
