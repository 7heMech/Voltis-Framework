import type { PersistenceMapping } from "@voltis/modules/Database/Orm/Types/PersistenceMapping";
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";

/**
 * How the unit of work's errors and reports name what they are about:
 * an object by its entity class and table, or by its table for a row,
 * and a table by its schema-qualified name — never by a key or any
 * other value an object holds.
 */
export class PersistedSubject
{
    public static readonly displayName: string = "PersistedSubject";

    /**
     * `entityName` is the entity's class name, read with
     * `readConstructorName()`, or `null` for a row.
     */
    public static describe(tableName: string, entityName: string | null): string
    {
        if (entityName === null)
        {
            return `a row of table '${tableName}'`;
        }

        return `an entity of class '${entityName}' (table '${tableName}')`;
    }

    /**
     * A table's name as messages print it: `schema.name` when it
     * declares a schema.
     */
    public static tableNameOf(table: TableDefinition): string
    {
        return table.schema === null ? table.name : `${table.schema}.${table.name}`;
    }

    /**
     * The class name of an object an aggregate repository tracks, its
     * root or one of its parts, read in a way minification cannot
     * mangle, or `null` for a row.
     */
    public static entityNameOf(persistedObject: object, mapping: PersistenceMapping): string | null
    {
        if (mapping === "row")
        {
            return null;
        }

        return readConstructorName(Reflect.get(persistedObject, "constructor"));
    }
}
