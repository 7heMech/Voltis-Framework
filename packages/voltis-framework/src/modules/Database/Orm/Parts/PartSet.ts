import type { AnyTable } from "#voltis/modules/Database/Orm/Types/AnyTable";
import type { PartDeclarations } from "#voltis/modules/Database/Orm/Types/PartDeclarations";

/**
 * Which table a part set was declared for: the one `parts()` names, or
 * none, for the empty set an aggregate without parts holds.
 */
type PartSetOwnership =
    | { readonly kind: "declared"; readonly ownerTable: AnyTable }
    | { readonly kind: "none" };

/**
 * The parts an aggregate root owns, as its repository's `parts`
 * declares them with `parts()`: each `ownsMany()` / `ownsOne()` by name,
 * declared for the root's table. Typed by the parts object they load as
 * — the repository's third generic, which `toDomain()` receives — so a
 * declaration that misses, adds or mistypes a part does not compile.
 */
export class PartSet<OwnerTable extends AnyTable, OwnerType extends object, PartsType>
{
    public static readonly displayName: string = "PartSet";

    /**
     * Type-only: no value at runtime, read by the compiler alone. Each
     * makes the compiler check a type parameter it would otherwise
     * ignore: the parts are declared over the repository's own table,
     * read its root, and hold exactly its parts type — none missing,
     * extra or of another type.
     *
     * Each is `protected`, never `private`. An installed application
     * reads the framework's types from declaration files, and a
     * declaration file keeps a private member's name but drops its
     * type, so a private field would check nothing there.
     */
    declare protected readonly ownerTableVariance: OwnerTable;
    declare protected readonly ownerVariance: (owner: OwnerType) => void;
    declare protected readonly partsVariance: (parts: PartsType) => PartsType;

    public readonly declarations: PartDeclarations;

    private readonly ownership: PartSetOwnership;

    private constructor(ownership: PartSetOwnership, declarations: PartDeclarations)
    {
        this.ownership = ownership;
        this.declarations = declarations;
    }

    /** The parts `parts()` declares for `ownerTable`. */
    public static declare<OwnerTable extends AnyTable, OwnerType extends object, PartsType>(
        ownerTable: OwnerTable,
        declarations: PartDeclarations
    ): PartSet<OwnerTable, OwnerType, PartsType>
    {
        return new PartSet({ kind: "declared", ownerTable: ownerTable }, declarations);
    }

    /** The empty set an aggregate without parts holds. */
    public static none<OwnerTable extends AnyTable, OwnerType extends object, PartsType>(): PartSet<OwnerTable, OwnerType, PartsType>
    {
        return new PartSet({ kind: "none" }, {});
    }

    /**
     * Whether the set may stand for `table`'s parts: declared for it, or
     * the empty set.
     */
    public isDeclaredFor(table: AnyTable): boolean
    {
        return this.ownership.kind === "none" || this.ownership.ownerTable === table;
    }
}
