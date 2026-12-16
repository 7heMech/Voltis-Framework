import type { AnyTable } from "#voltis/modules/Database/Orm/Types/AnyTable";
import type { DeclaredUniqueKey } from "#voltis/modules/Database/Orm/Types/DeclaredUniqueKey";

/**
 * Reads the unique keys a table declares — what a repository matches a
 * duplicate translation and an upsert against: its unique constraints,
 * its unique indexes over plain columns, and its primary key, each with
 * the name the database knows it by.
 */
export class DeclaredUniqueKeys
{
    public static readonly displayName: string = "DeclaredUniqueKeys";

    /** The table's unique keys, constraints first, then indexes, then the primary key. */
    public static of(table: AnyTable): readonly DeclaredUniqueKey[]
    {
        const definition = table.$definition;
        const declaredKeys: DeclaredUniqueKey[] = definition.uniqueConstraints.map((constraint) => ({
            name: constraint.name,
            columnPropertyNames: constraint.columns.map((column) => column.propertyName),
            isPartial: false,
        }));

        for (const index of definition.indexes)
        {
            const indexColumnPropertyNames = index.items.flatMap((item) =>
                item.expression.kind === "column" ? [item.expression.property] : []
            );

            if (index.isUnique && indexColumnPropertyNames.length === index.items.length)
            {
                declaredKeys.push({ name: index.name, columnPropertyNames: indexColumnPropertyNames, isPartial: index.condition !== null });
            }
        }

        if (definition.primaryKeyName !== null)
        {
            declaredKeys.push({ name: definition.primaryKeyName, columnPropertyNames: definition.primaryKey, isPartial: false });
        }

        return declaredKeys;
    }

    /** Whether `key` covers exactly these columns, in any order. */
    public static coversExactly(key: DeclaredUniqueKey, columnPropertyNames: readonly string[]): boolean
    {
        return key.columnPropertyNames.length === columnPropertyNames.length
            && columnPropertyNames.every((columnPropertyName) => key.columnPropertyNames.includes(columnPropertyName));
    }
}
