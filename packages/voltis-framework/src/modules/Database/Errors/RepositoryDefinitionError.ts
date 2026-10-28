import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * A repository's declaration, or the table it reads, cannot work as it
 * stands: a relation whose foreign key is missing, ambiguous or
 * composite, a part that does not point at its root, a `relations` or
 * `defaultWith` field that does not hold what it should, a duplicate
 * translation naming columns no unique key of the table covers, or a
 * table with no primary key — each refused when the declaration is
 * first used. What shows only in an entity or a row is refused at the
 * read or the commit that meets it: an entity without the identity
 * protocol where the database generates its key, an aggregate's
 * `toRow()` returning a property its table does not declare, and a
 * table in the database that does not match its declaration — a
 * version column holding no integer, a key column with no value, or
 * several rows for one owner under an `ownsOne()` part or a `hasOne()`
 * relation. The message carries the fix.
 */
export class RepositoryDefinitionError extends DatabaseError
{
    public static override readonly displayName: string = "RepositoryDefinitionError";

    public override readonly code = "database-repository-definition-invalid" as const;

    /** The repository's class name, read with `readConstructorName()`. */
    public readonly repositoryName: string;

    public constructor(repositoryName: string, problem: string, options?: { cause?: unknown })
    {
        super(`The repository '${repositoryName}' cannot work as declared: ${problem}`, options);
        this.name = "RepositoryDefinitionError";
        this.repositoryName = repositoryName;
    }
}
