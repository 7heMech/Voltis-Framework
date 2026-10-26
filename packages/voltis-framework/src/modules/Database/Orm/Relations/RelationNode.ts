import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { ForeignKeyResolver } from "@voltis/modules/Database/Orm/Relations/ForeignKeyResolver";
import { Relation } from "@voltis/modules/Database/Orm/Relations/Relation";
import { PrimaryKeyMatcher } from "@voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import { RowPersistence } from "@voltis/modules/Database/Orm/Repositories/Internal/RowPersistence";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { AnyRelation, RelationDeclarations } from "@voltis/modules/Database/Orm/Types/RelationDeclarations";
import type { RelationResolution } from "@voltis/modules/Database/Orm/Types/RelationResolution";
import type { ResolvedRelationKeys } from "@voltis/modules/Database/Orm/Types/ResolvedRelationKeys";

/**
 * One declared relation in its place: its name, its path from the
 * repository's table (`comments.author` for one nested under
 * `comments`), the table it hangs from, and the relations nested
 * under it. A handle and a load name a relation by its node, so two
 * handles to one relation meet here.
 */
export class RelationNode
{
    public static readonly displayName: string = "RelationNode";

    /** The names a handle keeps for its own methods. */
    private static readonly HANDLE_METHOD_NAMES: ReadonlySet<string> = new Set(["where", "withTrashed", "onlyTrashed", "exists", "count"]);

    public readonly name: string;

    /** The relation's path from the repository's table, as messages name it. */
    public readonly path: string;

    public readonly relation: AnyRelation;

    /**
     * The table the relation hangs from: the repository's, or its parent
     * relation's target.
     */
    public readonly ownerTable: AnyTable;

    /** The relations nested under this one, in declaration order. */
    public readonly children: readonly RelationNode[];

    // Worked out the first time a read or a filter asks for the
    // relation, once every table's foreign keys can be read; `null`
    // until then.
    private keysMemo: ResolvedRelationKeys | null = null;

    // Worked out the first time a read loads the relation; `null` until
    // then. A filter needs only the keys.
    private resolutionMemo: RelationResolution | null = null;

    private constructor(name: string, path: string, relation: AnyRelation, ownerTable: AnyTable, children: readonly RelationNode[])
    {
        this.name = name;
        this.path = path;
        this.relation = relation;
        this.ownerTable = ownerTable;
        this.children = children;
    }

    /**
     * Places each declaration under `ownerTable`, with its nested
     * relations under its target, at every level. A declaration that
     * cannot stand is left out, and `problems` gains a sentence saying
     * why, for the repository to report with its name.
     *
     * A relation may not take a handle's own names (`where`,
     * `withTrashed`, `exists` and `count`, and `onlyTrashed`, kept for
     * one), a `$`-prefixed name, which handles keep for their own fields,
     * `__proto__`, or the name of a column of the table it hangs from,
     * whose value the loaded relation would replace on the row.
     */
    public static place(
        declarations: RelationDeclarations,
        ownerTable: AnyTable,
        parentPath: string | null,
        problems: string[]
    ): readonly RelationNode[]
    {
        const nodes: RelationNode[] = [];

        for (const [name, declaration] of Object.entries(declarations))
        {
            const path = parentPath === null ? name : `${parentPath}.${name}`;
            const problem = RelationNode.problemWith(name, path, declaration, ownerTable);

            if (problem !== null)
            {
                problems.push(problem);
                continue;
            }

            // problemWith() returned no problem, so the declaration is a Relation.
            const relation = declaration as AnyRelation;
            const children = RelationNode.place(relation.nestedRelations, relation.target, path, problems);

            nodes.push(new RelationNode(name, path, relation, ownerTable, children));
        }

        return nodes;
    }

    /**
     * Which columns the relation matches rows by: worked out from the
     * schema's foreign keys the first time a read or a filter asks for
     * it, and kept. A declaration that cannot work is refused with
     * `RepositoryDefinitionError`, naming `repositoryName`, each time it
     * is asked for.
     */
    public keys(repositoryName: string): ResolvedRelationKeys
    {
        if (this.keysMemo === null)
        {
            this.keysMemo = ForeignKeyResolver.resolveKeys(this, repositoryName);
        }

        return this.keysMemo;
    }

    /**
     * What loading the relation needs: its keys, and how its related
     * rows are keyed and tracked — as their table's rows. Worked out the
     * first time a read loads it, and kept; `repositoryName` is the
     * repository its refusals name.
     */
    public resolve(repositoryName: string): RelationResolution
    {
        if (this.resolutionMemo === null)
        {
            const target = this.relation.target;

            // The keys first: they refuse a related table without a primary
            // key, naming the relation, before the key matcher would.
            const keys = this.keys(repositoryName);
            const targetKeyMatcher = new PrimaryKeyMatcher(target, repositoryName);

            this.resolutionMemo = {
                keys: keys,
                targetKeyMatcher: targetKeyMatcher,
                targetBinding: RowPersistence.bindingFor(target, targetKeyMatcher),
            };
        }

        return this.resolutionMemo;
    }

    private static problemWith(name: string, path: string, declaration: unknown, ownerTable: AnyTable): string | null
    {
        if (declaration instanceof Relation === false)
        {
            return `the relation '${path}' is not declared with belongsTo(), hasOne(), hasMany() or belongsToMany().`;
        }

        if (RelationNode.HANDLE_METHOD_NAMES.has(name) || name.startsWith("$") || name === "__proto__")
        {
            return `the relation '${path}' takes a name relation handles keep for themselves: where, withTrashed, ` +
                `exists and count are a handle's methods, onlyTrashed is kept for one, and $-prefixed names and ` +
                `__proto__ are reserved. Name it differently.`;
        }

        if (ownerTable.$definition.hasColumn(name))
        {
            return `the relation '${path}' takes the name of a column of '${PersistedSubject.tableNameOf(ownerTable.$definition)}', ` +
                `whose value the loaded relation would replace on each row. Name it differently.`;
        }

        return null;
    }
}
