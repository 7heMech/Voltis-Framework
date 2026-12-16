import type { AnyTable } from "#voltis/modules/Database/Orm/Types/AnyTable";
import type { BelongsToCardinality } from "#voltis/modules/Database/Orm/Types/BelongsToCardinality";
import type { DeclaredRelationKeys } from "#voltis/modules/Database/Orm/Types/DeclaredRelationKeys";
import type { RelationCardinality } from "#voltis/modules/Database/Orm/Types/RelationCardinality";
import type { RelationColumn } from "#voltis/modules/Database/Orm/Types/RelationColumn";
import type { RelationDeclarations } from "#voltis/modules/Database/Orm/Types/RelationDeclarations";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * One relation as `belongsTo()`, `hasOne()`, `hasMany()` or
 * `belongsToMany()` declare it, before `relations()` places it under an
 * owner: the related table, how its rows are found, and the related
 * table's own relations, loaded through it. Which foreign keys it
 * follows is worked out when a read first asks for it, once every
 * table's foreign keys can be read.
 */
export class Relation<
    TargetTable extends AnyTable,
    Cardinality extends RelationCardinality,
    Nested extends RelationDeclarations,
    OwnerAlias extends string
>
{
    public static readonly displayName: string = "Relation";

    /**
     * Type-only: no value at runtime, read by the compiler alone. Each
     * makes the compiler check a type parameter it would otherwise
     * ignore: which table the relation may hang from — a `belongsTo()`
     * only from the table its column belongs to — what a load of it
     * holds, and the relations nested under it.
     *
     * Each is `protected`, never `private`. An installed application
     * reads the framework's types from declaration files, and a
     * declaration file keeps a private member's name but drops its
     * type, so a private field would check nothing there.
     */
    declare protected readonly ownerVariance: (ownerAlias: OwnerAlias) => void;
    declare protected readonly cardinalityVariance: () => Cardinality;
    declare protected readonly nestedVariance: () => Nested;

    public readonly target: TargetTable;
    public readonly declaredKeys: DeclaredRelationKeys;

    /** The related table's own relations, loaded through this one, by name. */
    public readonly nestedRelations: RelationDeclarations;

    private constructor(target: TargetTable, declaredKeys: DeclaredRelationKeys, nestedRelations: RelationDeclarations)
    {
        this.target = target;
        this.declaredKeys = declaredKeys;
        this.nestedRelations = nestedRelations;
    }

    /**
     * A relation through a foreign key on the owner's own table: one
     * related row, or `null` when the key column is nullable — or, on a
     * related table with the `softDeletes` option, when the row is
     * retired, unless the handle asks for it with `withTrashed()`.
     */
    public static belongsTo<
        TargetTable extends AnyTable,
        Via extends RelationColumn,
        Nested extends RelationDeclarations
    >(
        target: TargetTable,
        via: Via,
        nestedRelations: RelationDeclarations
    ): Relation<
        TargetTable,
        BelongsToCardinality<TargetTable, Via>,
        Nested,
        Via["$table"]
    >
    {
        return new Relation(target, { kind: "belongs-to", via: via }, nestedRelations);
    }

    /**
     * A relation through a foreign key on the related table, holding one
     * related row or `null`; `via` names that key when the related table
     * has several to the owner.
     */
    public static hasOne<TargetTable extends AnyTable, Nested extends RelationDeclarations>(
        target: TargetTable,
        via: ReferencedColumn | null,
        nestedRelations: RelationDeclarations
    ): Relation<TargetTable, "one-or-null", Nested, string>
    {
        return new Relation(target, { kind: "has-one", via: via }, nestedRelations);
    }

    /**
     * A relation through a foreign key on the related table, holding every
     * related row, in key order; `via` names that key when the related
     * table has several to the owner.
     */
    public static hasMany<TargetTable extends AnyTable, Nested extends RelationDeclarations>(
        target: TargetTable,
        via: ReferencedColumn | null,
        nestedRelations: RelationDeclarations
    ): Relation<TargetTable, "many", Nested, string>
    {
        return new Relation(target, { kind: "has-many", via: via }, nestedRelations);
    }

    /**
     * A relation through a pivot table holding one foreign key to each
     * side, holding every related row, in key order.
     */
    public static belongsToMany<TargetTable extends AnyTable, Nested extends RelationDeclarations>(
        target: TargetTable,
        pivot: AnyTable,
        nestedRelations: RelationDeclarations
    ): Relation<TargetTable, "many", Nested, string>
    {
        return new Relation(target, { kind: "belongs-to-many", pivot: pivot }, nestedRelations);
    }
}
