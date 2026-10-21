import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * A repository's declaration cannot work: a relation whose foreign key
 * is missing, ambiguous or composite, a part that does not point at its
 * root, a timestamp or version column of the wrong type, a duplicate
 * translation naming a constraint the table lacks, an entity without
 * the identity protocol where the database generates its key, or an
 * aggregate's `toRow()` returning a property its table does not
 * declare. Refused when the declaration is first used, with the fix in
 * the message.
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
