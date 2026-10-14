import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import type { UniqueViolationError } from "@voltis/modules/Database/Errors/UniqueViolationError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { DuplicateTranslation } from "@voltis/modules/Database/Orm/Types/DuplicateTranslation";
import type { PersistenceMapping } from "@voltis/modules/Database/Orm/Types/PersistenceMapping";
import { ColumnOwnership } from "@voltis/modules/Database/Schema/ColumnOwnership";

/** A unique key the table declares: its constraint or index name, and its columns by property name. */
type DeclaredUniqueKey = {
    readonly name: string;
    readonly columnPropertyNames: readonly string[];
};

/**
 * Decides which error a commit throws when writing one of a
 * repository's objects breaks a unique key (a `UniqueViolationError`):
 *
 * - the application's own error, when the repository declared one for
 *   that key with `duplicateOf()`. The violation becomes its `cause`,
 *   unless the translation already gave it one;
 * - `UntrackedRowError` (`primary-key-collision`), when inserting a new
 *   object hit the primary key of a row already stored;
 * - otherwise, the `UniqueViolationError` itself, unchanged.
 *
 * Postgres names the broken key by its constraint or index name, so the
 * key is matched by the name the table declares for it: a key named
 * differently in the database is not translated. Each `duplicateOf()`
 * must list exactly the columns of one unique constraint, unique index
 * over plain columns, or primary key the table declares, and no key may
 * be translated twice. Both are checked when the repository is first
 * used.
 */
export class DuplicateTranslator
{
    public static readonly displayName: string = "DuplicateTranslator";

    private readonly table: AnyTable;
    private readonly mapping: PersistenceMapping;
    private readonly translationsByKeyName: ReadonlyMap<string, DuplicateTranslation<object>>;

    private constructor(
        table: AnyTable,
        mapping: PersistenceMapping,
        translationsByKeyName: ReadonlyMap<string, DuplicateTranslation<object>>
    )
    {
        this.table = table;
        this.mapping = mapping;
        this.translationsByKeyName = translationsByKeyName;
    }

    /** No translations: only a new object's primary-key collision is recognised. */
    public static forPrimaryKeyOnly(table: AnyTable, mapping: PersistenceMapping): DuplicateTranslator
    {
        return new DuplicateTranslator(table, mapping, new Map());
    }

    /**
     * A repository's translations, each matched to the declared unique key
     * with exactly its columns. Refused with `RepositoryDefinitionError`
     * when a translation names a column of another table, columns no
     * declared key covers exactly, or a key another translation names.
     */
    public static forRepository(
        repositoryName: string,
        table: AnyTable,
        mapping: PersistenceMapping,
        translations: readonly DuplicateTranslation<object>[]
    ): DuplicateTranslator
    {
        const declaredKeys = DuplicateTranslator.declaredUniqueKeysOf(table);
        const translationsByKeyName = new Map<string, DuplicateTranslation<object>>();

        for (const translation of translations)
        {
            const columnPropertyNames = DuplicateTranslator.ownColumnPropertyNames(repositoryName, table, translation);
            const matchingKey = declaredKeys.find((declaredKey) =>
                declaredKey.columnPropertyNames.length === columnPropertyNames.length
                && columnPropertyNames.every((columnPropertyName) => declaredKey.columnPropertyNames.includes(columnPropertyName))
            );
            const columnList = columnPropertyNames.map((columnPropertyName) => `'${columnPropertyName}'`).join(", ");

            if (matchingKey === undefined)
            {
                throw new RepositoryDefinitionError(
                    repositoryName,
                    `a duplicateOf() names the columns ${columnList}, which no unique constraint, unique index or ` +
                    `primary key of table '${PersistedSubject.tableNameOf(table.$definition)}' covers exactly. ` +
                    `Declare that unique key on the table, or name the columns of one it has.`
                );
            }

            if (translationsByKeyName.has(matchingKey.name))
            {
                throw new RepositoryDefinitionError(
                    repositoryName,
                    `two duplicateOf() declarations name the unique key '${matchingKey.name}' (columns ` +
                    `${columnList}); declare one translation per key.`
                );
            }

            translationsByKeyName.set(matchingKey.name, translation);
        }

        return new DuplicateTranslator(table, mapping, translationsByKeyName);
    }

    /**
     * Whether the table inserts one row per statement, which it does when
     * any translation is declared: a violation of a multi-row INSERT
     * would not say which row caused it.
     */
    public get insertsOneRowPerStatement(): boolean
    {
        return this.translationsByKeyName.size > 0;
    }

    /**
     * The error to throw in place of `violation`, which writing
     * `writtenObject` raised: the application's own error, an
     * `UntrackedRowError`, or `violation` unchanged.
     */
    public translate(violation: UniqueViolationError, writtenObject: object, operation: "insert" | "update"): Error
    {
        const keyName = violation.constraintName;
        const translation = keyName === null ? undefined : this.translationsByKeyName.get(keyName);

        if (translation !== undefined)
        {
            return DuplicateTranslator.withCause(translation.translate(writtenObject), violation);
        }

        if (operation === "insert" && keyName !== null && keyName === this.table.$definition.primaryKeyName)
        {
            return new UntrackedRowError(
                "primary-key-collision",
                PersistedSubject.tableNameOf(this.table.$definition),
                PersistedSubject.entityNameOf(writtenObject, this.mapping),
                { cause: violation }
            );
        }

        return violation;
    }

    /**
     * The application's error with the violation as its `cause`, unless
     * the factory already gave it one.
     */
    private static withCause(translatedError: Error, violation: UniqueViolationError): Error
    {
        if (translatedError.cause === undefined)
        {
            Object.defineProperty(translatedError, "cause", {
                value: violation,
                writable: true,
                enumerable: false,
                configurable: true,
            });
        }

        return translatedError;
    }

    /**
     * A translation's columns by property name, each one of the table's
     * own columns.
     */
    private static ownColumnPropertyNames(
        repositoryName: string,
        table: AnyTable,
        translation: DuplicateTranslation<object>
    ): readonly string[]
    {
        return translation.columns.map((column) =>
        {
            if (ColumnOwnership.ownerOf(column) !== table)
            {
                throw new RepositoryDefinitionError(
                    repositoryName,
                    `a duplicateOf() names the column '${column.$table}.${column.$column}', which is not a column ` +
                    `of the repository's own table '${PersistedSubject.tableNameOf(table.$definition)}': a ` +
                    `translation names columns of the table the repository writes.`
                );
            }

            return column.$column;
        });
    }

    /**
     * The unique keys the table declares: its unique constraints, its
     * unique indexes over plain columns, and its primary key.
     */
    private static declaredUniqueKeysOf(table: AnyTable): readonly DeclaredUniqueKey[]
    {
        const definition = table.$definition;
        const declaredKeys: DeclaredUniqueKey[] = definition.uniqueConstraints.map((constraint) => ({
            name: constraint.name,
            columnPropertyNames: constraint.columns.map((column) => column.propertyName),
        }));

        for (const index of definition.indexes)
        {
            const indexColumnPropertyNames = index.items.flatMap((item) =>
                item.expression.kind === "column" ? [item.expression.property] : []
            );

            if (index.isUnique && indexColumnPropertyNames.length === index.items.length)
            {
                declaredKeys.push({ name: index.name, columnPropertyNames: indexColumnPropertyNames });
            }
        }

        if (definition.primaryKeyName !== null)
        {
            declaredKeys.push({ name: definition.primaryKeyName, columnPropertyNames: definition.primaryKey });
        }

        return declaredKeys;
    }
}
