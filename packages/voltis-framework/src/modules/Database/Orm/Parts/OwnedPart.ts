import type { AnyTable } from "#voltis/modules/Database/Orm/Types/AnyTable";
import type { ColumnOf } from "#voltis/modules/Database/Orm/Types/ColumnOf";
import type { OwnedPartDeclaration } from "#voltis/modules/Database/Orm/Types/OwnedPartDeclaration";
import type { OnePartOrNull } from "#voltis/modules/Database/Orm/Types/OnePartOrNull";
import type { PartCardinality } from "#voltis/modules/Database/Orm/Types/PartCardinality";
import type { PartDeclarations, PartDeclarationsOf } from "#voltis/modules/Database/Orm/Types/PartDeclarations";
import type { WriteShape } from "#voltis/modules/Database/Orm/Types/WriteShape";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";

/**
 * Any part declaration `ownsMany()` / `ownsOne()` hand over, whatever
 * its owner and part types: a callback parameter typed `never` accepts a
 * callback typed for any owner or part.
 */
type AnyPartDeclaration = {
    readonly children: (owner: never) => unknown;
    readonly toDomain: (row: never, parts: never) => object;
    readonly toRow: (part: never) => object;
};

/**
 * A part declaration as the class stores it: callbacks that take plain
 * objects, which is how the unit of work calls them.
 */
type StoredPartDeclaration = {
    readonly children: (owner: object) => readonly object[] | object | null;
    readonly toDomain: (row: DatabaseRow, parts: object) => object;
    readonly toRow: (part: object) => object;
};

/**
 * One part an aggregate owns, as `ownsMany()` / `ownsOne()` declare it:
 * the part's table; `via`, the part table's foreign key to its owner,
 * which the framework fills; the parts the owner holds now; the part's
 * mapping both ways; and the part's own parts. Parts load with their
 * owner, one query per declared part, at every level, over every owner
 * read at once, and are written with it by membership: a part the
 * owner holds that the unit of work does not track is inserted, a
 * tracked one is compared with its snapshot, and one it held when
 * loaded but holds no longer is deleted.
 */
export class OwnedPart<
    OwnerType extends object,
    PartTable extends AnyTable,
    PartType extends object,
    Cardinality extends PartCardinality
>
{
    public static readonly displayName: string = "OwnedPart";

    /**
     * Type-only: no value at runtime, read by the compiler alone. Each
     * makes the compiler check a type parameter it would otherwise
     * ignore: `children` takes the owner the part is declared for, and
     * `toDomain` produces the part type.
     *
     * Each is `protected`, never `private`. An installed application
     * reads the framework's types from declaration files, and a
     * declaration file keeps a private member's name but drops its
     * type, so a private field would check nothing there.
     */
    declare protected readonly ownerVariance: (owner: OwnerType) => void;
    declare protected readonly partVariance: () => PartType;

    public readonly table: PartTable;
    public readonly cardinality: Cardinality;

    /** The part table's foreign key to its owner, which the framework fills. */
    public readonly via: ColumnOf<PartTable>;

    /** The part's own parts, by name. */
    public readonly nestedParts: PartDeclarations;

    private readonly declaration: StoredPartDeclaration;

    private constructor(
        table: PartTable,
        cardinality: Cardinality,
        via: ColumnOf<PartTable>,
        nestedParts: PartDeclarations,
        declaration: AnyPartDeclaration
    )
    {
        this.table = table;
        this.cardinality = cardinality;
        this.via = via;
        this.nestedParts = nestedParts;
        // The one place the declared owner and part types widen to
        // `object`, so one class can hold any declaration. Nothing is
        // copied, and the unit of work calls each callback only with the
        // owner or part it was declared for, which `many()` and `one()`
        // check.
        this.declaration = declaration as unknown as StoredPartDeclaration;
    }

    /** A part the owner holds an array of. */
    public static many<
        OwnerType extends object,
        PartTable extends AnyTable,
        PartType extends object,
        Via extends ColumnOf<PartTable>,
        NestedDeclarations extends PartDeclarationsOf<PartType>
    >(
        table: PartTable,
        declaration: OwnedPartDeclaration<OwnerType, PartTable, PartType, Via, NestedDeclarations, readonly PartType[]>
    ): OwnedPart<OwnerType, PartTable, PartType, "many">
    {
        return new OwnedPart(table, "many", declaration.via, declaration.parts ?? {}, declaration);
    }

    /** A part the owner holds one of, or none. */
    public static one<
        OwnerType extends object,
        PartTable extends AnyTable,
        PartType extends object,
        Via extends ColumnOf<PartTable>,
        NestedDeclarations extends PartDeclarationsOf<PartType>
    >(
        table: PartTable,
        declaration: OwnedPartDeclaration<OwnerType, PartTable, PartType, Via, NestedDeclarations, OnePartOrNull<PartType>>
    ): OwnedPart<OwnerType, PartTable, PartType, "one">
    {
        return new OwnedPart(table, "one", declaration.via, declaration.parts ?? {}, declaration);
    }

    /** The via column's property name on the part table. */
    public get viaPropertyName(): string
    {
        return this.via.$column;
    }

    /**
     * The parts `owner` holds now, as a list copied from what the owner
     * returns: an `ownsOne()` part gives none or one.
     */
    public childrenOf(owner: object): readonly object[]
    {
        const children = this.declaration.children(owner);

        if (this.cardinality === "many")
        {
            // `ownsMany()` declares `children` to return an array.
            return [...(children as readonly object[])];
        }

        return children === null ? [] : [children as object];
    }

    /** A part built from its row and its own loaded parts. */
    public hydrate(row: DatabaseRow, nestedParts: object): object
    {
        return this.declaration.toDomain(row, nestedParts);
    }

    /**
     * The part's write shape: what its `toRow()` returns, without the via
     * column, which the framework fills from the owner's key.
     */
    public writeShapeOf(part: object): WriteShape
    {
        const writeShape: Record<string, DatabaseValue> = {};

        for (const [columnPropertyName, value] of Object.entries(this.declaration.toRow(part)))
        {
            if (columnPropertyName !== this.viaPropertyName)
            {
                writeShape[columnPropertyName] = value as DatabaseValue;
            }
        }

        return writeShape;
    }
}
