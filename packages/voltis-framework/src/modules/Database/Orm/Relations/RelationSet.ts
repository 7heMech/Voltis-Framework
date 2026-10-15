import { RelationHandle } from "@voltis/modules/Database/Orm/Relations/RelationHandle";
import { RelationNode } from "@voltis/modules/Database/Orm/Relations/RelationNode";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { RelationDeclarations } from "@voltis/modules/Database/Orm/Types/RelationDeclarations";

/**
 * The relations a table repository declares with `relations()`: one
 * handle per relation, as a property under its name, and the table
 * every relation starts from. The properties are typed by `relations()`;
 * this class carries what the repository reads.
 */
export class RelationSet
{
    public static readonly displayName: string = "RelationSet";

    /** The table every relation in the set starts from. */
    public readonly $owner: AnyTable;

    /** The set's relations, in declaration order. */
    public readonly $relations: readonly RelationNode[];

    /**
     * What is wrong with the declarations, a sentence each, or none. A
     * relation with a problem gets no handle; the repository reports
     * the problems with its name when it is first used.
     */
    public readonly $definitionProblems: readonly string[];

    private constructor(owner: AnyTable, declarations: RelationDeclarations)
    {
        const problems: string[] = [];

        this.$owner = owner;
        this.$relations = RelationNode.place(declarations, owner, null, problems);
        this.$definitionProblems = problems;

        for (const node of this.$relations)
        {
            Object.defineProperty(this, node.name, {
                value: RelationHandle.forRelation(this, node),
                enumerable: true,
                writable: false,
                configurable: false,
            });
        }
    }

    /** The relations `relations()` declares for `owner`. */
    public static declare(owner: AnyTable, declarations: RelationDeclarations): RelationSet
    {
        return new RelationSet(owner, declarations);
    }
}
