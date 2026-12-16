import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import { PersistedSubject } from "#voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { UntrackedRowReason } from "#voltis/modules/Database/Types/UntrackedRowReason";

/**
 * The unit of work refused an object it cannot place: a plain object,
 * which no repository handed out in a request (a literal, a copy, a row
 * read with the query builder or outside any request scope, an entity
 * built outside any request, or a domain object that does not extend
 * `Entity`), a value read off an object the ORM handed out (a jsonb
 * document, a list cell, a collection an entity holds), an untracked
 * object of this request that already carries a database-generated
 * key, an object that belongs to another table than the repository's —
 * one this request loaded, staged or committed through a repository of
 * that table, one whose row a commit of this request deleted there, or
 * a row `make()` made for it — an object this request holds as another
 * mapping of the same table, a part an aggregate holds that belongs to
 * another owner, an INSERT that collided with a stored row's primary
 * key — a new object's, or an upsert's matched by another unique key —
 * an object this request holds no record of, given to a call that reads
 * what it recorded, such as `versionOf()`, an object whose row a commit
 * of this request deleted, staged again where its key cannot be
 * inserted again or given to such a call, or an object whose stored
 * row the commit already writes through another object the request
 * holds for that row. `reason` names which, and `tableName` the table
 * asked for: the repository's, or the part's.
 */
export class UntrackedRowError extends DatabaseError
{
    public static override readonly displayName: string = "UntrackedRowError";

    public override readonly code = "database-untracked-row" as const;
    public readonly reason: UntrackedRowReason;
    public readonly tableName: string;

    /** The entity's class name, or `null` for a row. */
    public readonly entityName: string | null;

    /**
     * The table the object belongs to, when the reason is `other-table`:
     * the one this request loaded, staged, committed or deleted it
     * through, or made it for. `null` for every other reason, each of
     * which concerns the table asked for alone, whatever `options` names.
     */
    public readonly otherTableName: string | null;

    public constructor(
        reason: UntrackedRowReason,
        tableName: string,
        entityName: string | null,
        options?: { cause?: unknown; otherTableName?: string }
    )
    {
        const otherTableName = reason === "other-table" ? options?.otherTableName ?? null : null;

        super(UntrackedRowError.messageFor(reason, tableName, entityName, otherTableName), options);
        this.name = "UntrackedRowError";
        this.reason = reason;
        this.tableName = tableName;
        this.entityName = entityName;
        this.otherTableName = otherTableName;
    }

    private static messageFor(reason: UntrackedRowReason, tableName: string, entityName: string | null, otherTableName: string | null): string
    {
        const subject = PersistedSubject.describe(tableName, entityName);

        switch (reason)
        {
            case "not-request-owned":
                return `The unit of work cannot track ${subject}: it is a plain object, which no repository ` +
                    `handed out in this request — a literal, a copy, a row read with the query builder or outside ` +
                    `any request scope, an entity built outside any request, or a domain object that does not ` +
                    `extend Entity — and the unit of work tracks only objects that belong to their request. Make a ` +
                    `new row with make(), find a stored one through its repository, or build the entity, extending ` +
                    `Entity, inside the request.`;
            case "value-of-another-object":
                return `The unit of work cannot take a value read off an object it handed out — a jsonb document ` +
                    `or a list cell of a row, a collection an entity holds — through a repository of table ` +
                    `'${tableName}': the value belongs to the object it was read off and is written with it, never ` +
                    `as a row or an entity of its own. To store its values as a new row, pass them to make(); to ` +
                    `change the value, change the object it was read off, and stage that.`;
            case "carries-generated-key":
                return `The unit of work cannot write ${subject} that carries a database-generated key but was ` +
                    `not loaded by this request — a new row given such a key by hand, say. Find it through the ` +
                    `repository and change that object instead, or create a new one.`;
            case "other-table":
                return `The unit of work cannot take ${PersistedSubject.describeOwned(otherTableName, entityName)} ` +
                    `through ${otherTableName === tableName ? `a repository of another declaration of table '${tableName}'` : `a repository of table '${tableName}'`}: an object is written, handed back by ` +
                    `persisted(), or given relations by load(), only through a repository of the table it belongs ` +
                    `to — the one this request loaded it from, or staged or made it for.`;
            case "tracked-elsewhere":
                return `The unit of work cannot take ${subject} through this repository: this request already ` +
                    `holds the object through another repository of the same table, which maps it differently — ` +
                    `as a row where an aggregate's root is asked for, or as a root where a row or another ` +
                    `aggregate's root is — and an object is written, handed back or given relations only where ` +
                    `it is held.`;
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
            case "row-written-twice":
                return `The unit of work cannot write ${subject}: this commit already writes its row through ` +
                    `another object, and a commit writes a row through one object only, since two objects' writes to ` +
                    `one row can undo each other, or fail against the version one of them moved on. The request holds ` +
                    `two objects for the row, as when it is read again after a chunk() walk released it or after ` +
                    `clear(), or read through two repositories that each keep their own, such as a table repository ` +
                    `and an aggregate repository. Nothing was written, and what was staged stays staged: change the row ` +
                    `through one object, and unstage the other, or the aggregate that holds it.`;
        }
    }
}
