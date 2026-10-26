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
     * Describes an object a request owns, whose table may not be known
     * yet: an entity created in the request and not tracked, or a row
     * from `make()` before its commit.
     */
    public static describeOwned(tableName: string | null, entityName: string | null): string
    {
        if (tableName !== null)
        {
            return PersistedSubject.describe(tableName, entityName);
        }

        return entityName === null ? "an object" : `an entity of class '${entityName}'`;
    }

    /**
     * The class name of an object that is not a plain object, read from
     * its prototype rather than through the object, so a request-owned
     * object answers it from any request; `null` for a plain object.
     */
    public static classNameOf(persistedObject: object): string | null
    {
        const prototype: unknown = Object.getPrototypeOf(persistedObject);

        if (prototype === null || prototype === Object.prototype)
        {
            return null;
        }

        return readConstructorName((prototype as { constructor: unknown }).constructor);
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
     * mangle, or `null` for a row. Read from the prototype, never
     * through the object, so a refusal of another request's entity can
     * name it without the read the object itself would refuse.
     */
    public static entityNameOf(persistedObject: object, mapping: PersistenceMapping): string | null
    {
        if (mapping === "row")
        {
            return null;
        }

        return readConstructorName((Object.getPrototypeOf(persistedObject) as { constructor: unknown } | null)?.constructor);
    }
}
