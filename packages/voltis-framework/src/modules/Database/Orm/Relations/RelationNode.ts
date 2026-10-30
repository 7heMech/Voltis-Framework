import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { ForeignKeyResolver } from "@voltis/modules/Database/Orm/Relations/ForeignKeyResolver";
import { Relation } from "@voltis/modules/Database/Orm/Relations/Relation";
import { PrimaryKeyMatcher } from "@voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import { RowPersistence } from "@voltis/modules/Database/Orm/Repositories/Internal/RowPersistence";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { DeclaredRelationKeys } from "@voltis/modules/Database/Orm/Types/DeclaredRelationKeys";
import type { AnyRelation, RelationDeclarations } from "@voltis/modules/Database/Orm/Types/RelationDeclarations";
import type { RelationResolution } from "@voltis/modules/Database/Orm/Types/RelationResolution";
import type { ResolvedRelationKeys } from "@voltis/modules/Database/Orm/Types/ResolvedRelationKeys";
import { ColumnOwnership } from "@voltis/modules/Database/Schema/ColumnOwnership";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * One declared relation in its place: its name, its path from the
 * repository's table (`comments.author` for one nested under
 * `comments`), the table it hangs from, and the relations nested
 * under it. Handles of one relation share its node; the nodes of two
 * `relations()` calls are one relation when they declare it alike
 * (`isSameRelationAs()`).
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

    /**
     * Whether `other` is the same relation as this one, however each came
     * to be declared: the same kind, hanging from the same table, to the
     * same related table, declared with the same foreign-key column or
     * pivot. Tables compare by definition, so an alias is its table; the
     * column is the one each declaration names, so `hasMany(comments)`
     * and `hasMany(comments, comments.postId)` are two relations even
     * where the schema resolves both to one key. The relations nested
     * under either are no part of it, nor is a handle's narrowing.
     */
    public isSameRelationAs(other: RelationNode): boolean
    {
        return this.ownerTable.$definition === other.ownerTable.$definition
            && this.relation.target.$definition === other.relation.target.$definition
            && RelationNode.haveSameDeclaredKeys(this.relation.declaredKeys, other.relation.declaredKeys);
    }

    private static haveSameDeclaredKeys(first: DeclaredRelationKeys, second: DeclaredRelationKeys): boolean
    {
        if (first.kind === "belongs-to-many")
        {
            return second.kind === "belongs-to-many" && first.pivot.$definition === second.pivot.$definition;
        }

        if (second.kind === "belongs-to-many")
        {
            return false;
        }

        return first.kind === second.kind && RelationNode.isSameColumn(first.via, second.via);
    }

    /**
     * Whether two declared key columns are the same column — the same
     * property of one table's definition — or both are left to the
     * schema to find. A column no declared table owns is compared by its
     * property alone; the schema refuses it when the relation loads.
     */
    private static isSameColumn(first: ReferencedColumn | null, second: ReferencedColumn | null): boolean
    {
        if (first === null || second === null)
        {
            return first === second;
        }

        return first.$column === second.$column
            && ColumnOwnership.ownerOf(first)?.$definition === ColumnOwnership.ownerOf(second)?.$definition;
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
