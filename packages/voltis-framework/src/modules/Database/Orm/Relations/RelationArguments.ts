import type { RelationColumn } from "#voltis/modules/Database/Orm/Types/RelationColumn";
import type { RelationDeclarations } from "#voltis/modules/Database/Orm/Types/RelationDeclarations";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * Reads the arguments `hasOne()` and `hasMany()` take after the related
 * table, where the second is either the foreign-key column or the
 * nested relations: a column carries its `$column` name, and nested
 * relations, whose names never start with `$`, never do.
 */
export class RelationArguments
{
    public static readonly displayName: string = "RelationArguments";

    public static read(
        viaOrNested: RelationColumn | RelationDeclarations | undefined,
        nested: RelationDeclarations | undefined
    ): { readonly via: ReferencedColumn | null; readonly nested: RelationDeclarations }
    {
        if (RelationArguments.isColumn(viaOrNested))
        {
            return { via: viaOrNested, nested: nested ?? {} };
        }

        return { via: null, nested: viaOrNested ?? {} };
    }

    private static isColumn(value: RelationColumn | RelationDeclarations | undefined): value is RelationColumn
    {
        return value !== undefined && typeof Reflect.get(value, "$column") === "string";
    }
}
