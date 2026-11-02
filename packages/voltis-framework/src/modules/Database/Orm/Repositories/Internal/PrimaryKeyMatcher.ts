import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import { ColumnKeyEncoder } from "@voltis/modules/Database/Orm/Internal/ColumnKeyEncoder";
import { KeyColumnTypes } from "@voltis/modules/Database/Orm/Internal/KeyColumnTypes";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { StoredCellForm } from "@voltis/modules/Database/Orm/Internal/StoredCellForm";
import { WriteShapeSnapshot } from "@voltis/modules/Database/Orm/UnitOfWork/WriteShapeSnapshot";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { KeyFinderOperation } from "@voltis/modules/Database/Orm/Types/KeyFinderOperation";
import type { RecordedKey } from "@voltis/modules/Database/Orm/Types/RecordedKey";
import { and } from "@voltis/modules/Database/Query/Helpers/and";
import { or } from "@voltis/modules/Database/Query/Helpers/or";
import type { BooleanExpression, Expression, OrderExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { ColumnValueDomain } from "@voltis/modules/Database/Schema/ColumnValueDomain";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * A repository's view of its table's primary key: reading the key an
 * object holds, turning a finder's key argument into the same form, and
 * building the conditions and ordering that select rows by key. Keys
 * are encoded under their columns' SQL types, so JSON primitives stay
 * distinct while equivalent integer and UUID spellings meet. It also judges
 * whether a finder looks a key up at all, so a key the finders do not
 * look up is reported missing without a query, and gives a key in the
 * form the server stores it, so the key an INSERT returns, or a key an
 * object re-spells, meets the key as the object or its record holds it.
 * A key read off a stored row keeps what the driver could not decode
 * whole — an array's explicit bounds, a JSON document's stripped keys
 * (`StoredCellForm`) — in its identity and in every condition that
 * finds the row again.
 */
export class PrimaryKeyMatcher
{
    public static readonly displayName: string = "PrimaryKeyMatcher";

    /**
     * Whether the database generates the key, so only a row it returned can
     * hold one.
     */
    public readonly isDatabaseGenerated: boolean;

    /** The key's columns, by property name, in key order. */
    public readonly keyPropertyNames: readonly string[];

    private readonly table: AnyTable;
    private readonly repositoryName: string;

    /** Each key column with its SQL type, in key order, which the key judge reads a finder's key against. */
    private readonly keyColumnTypes: readonly { readonly propertyName: string; readonly sqlType: string }[];

    public constructor(table: AnyTable, repositoryName: string)
    {
        const definition = table.$definition;

        if (definition.primaryKey.length === 0)
        {
            throw new RepositoryDefinitionError(
                repositoryName,
                `the table '${PersistedSubject.tableNameOf(definition)}' declares no primary key, and a repository ` +
                `finds, tracks and writes rows by their key. Declare one with .primaryKey() on a column, or the ` +
                `table's primaryKey option for a composite key.`
            );
        }

        for (const keyPropertyName of definition.primaryKey)
        {
            const keyColumn = definition.column(keyPropertyName).definition;

            if (KeyColumnTypes.isSupported(keyColumn) === false)
            {
                throw new RepositoryDefinitionError(repositoryName, KeyColumnTypes.unsupportedKeyProblem(
                    `the primary-key column '${keyPropertyName}' of table '${PersistedSubject.tableNameOf(definition)}'`,
                    keyColumn.sqlType
                ));
            }
        }

        this.table = table;
        this.repositoryName = repositoryName;
        this.keyPropertyNames = definition.primaryKey;
        this.isDatabaseGenerated = definition.columns.some(
            (column) => definition.primaryKey.includes(column.propertyName) && column.definition.isGenerated
        );
        this.keyColumnTypes = definition.primaryKey.map((keyPropertyName) => ({
            propertyName: keyPropertyName,
            sqlType: definition.column(keyPropertyName).definition.sqlType,
        }));
    }

    /**
     * The key an object holds, or `null` when any key column is absent or
     * null — a new object whose key the database will generate.
     */
    public readKey(persistedObject: object): RecordedKey | null
    {
        const cells = this.readCells(persistedObject);

        return cells === null ? null : this.recordedKeyOf(cells);
    }

    /**
     * The key a row the table returned holds, or `null` when any key
     * column is empty. Read before the row is handed on, so a cell the
     * driver could not decode whole still has the server's text.
     */
    public readStoredKey(storedRow: object): RecordedKey | null
    {
        const cells = this.readCells(storedRow);

        if (cells === null)
        {
            return null;
        }

        const key = this.recordedKeyOf(cells);
        const boundCells = Object.fromEntries(this.keyColumnTypes.map((keyColumn) => [
            keyColumn.propertyName,
            StoredCellForm.exactFormOf(cells[keyColumn.propertyName] as DatabaseValue, keyColumn.sqlType)
                ?? key.heldCells[keyColumn.propertyName] as DatabaseValue,
        ]));

        return { cells: boundCells, heldCells: key.heldCells, normalised: this.normalise(boundCells) };
    }

    /**
     * An independent snapshot of a key's cells, as an object or a
     * finder's argument holds them, with their normalised form. An edit
     * inside a row's mutable key must change neither the immutable-key
     * check's original nor a later write's WHERE clause.
     */
    public recordedKeyOf(cells: RecordedKey["cells"]): RecordedKey
    {
        const snapshot = WriteShapeSnapshot.capture(cells);

        return { cells: snapshot, heldCells: snapshot, normalised: this.normalise(snapshot) };
    }

    /**
     * The key of a row read from the table. Refused with
     * `RepositoryDefinitionError` when the row has no value in a key
     * column, naming only the empty columns: a table that has the key its
     * declaration names never stores such a row, so the two disagree.
     */
    public requireStoredRowKey(row: object): RecordedKey
    {
        const key = this.readStoredKey(row);

        if (key === null)
        {
            const emptyColumns = this.keyPropertyNames
                .filter((keyPropertyName) =>
                {
                    const cell = Reflect.get(row, keyPropertyName) as DatabaseValue | undefined;

                    return cell === undefined || cell === null;
                })
                .map((columnPropertyName) => `'${columnPropertyName}'`);

            throw new RepositoryDefinitionError(
                this.repositoryName,
                `a row read from table '${PersistedSubject.tableNameOf(this.table.$definition)}' has no value in its ` +
                `primary-key ${emptyColumns.length === 1 ? "column" : "columns"} ${emptyColumns.join(", ")}, so the ` +
                `table in the database does not have the primary key its declaration names. A repository finds and ` +
                `tracks rows by their key: declare the key the table really has, or give the table that key in the ` +
                `database.`
            );
        }

        return key;
    }

    /**
     * The key columns whose value an object no longer holds as it was
     * loaded — changed or emptied — in key order, compared in the form
     * the server stores them: a key read as a string still matches the
     * same key held as a number, and an entity that holds its id spelled
     * another way the server reads — an uppercase uuid — still holds the
     * key its row was stored under. A cell the driver could not decode
     * whole is compared as the object was handed it.
     */
    public changedKeyColumns(persistedObject: object, loadedKey: RecordedKey): readonly string[]
    {
        return this.keyPropertyNames.filter((keyPropertyName) =>
        {
            const cell = Reflect.get(persistedObject, keyPropertyName) as DatabaseValue | undefined;
            const loadedCell = loadedKey.heldCells[keyPropertyName];

            // TODO(VOLT-609): decide whether a key the application re-spells
            // the server's way stays the same key, as here, or is refused
            // as a change, or is written back in the stored form.
            return cell === undefined
                || cell === null
                || loadedCell === undefined
                || this.storedFormOfCell(keyPropertyName, cell) !== this.storedFormOfCell(keyPropertyName, loadedCell);
        });
    }

    /**
     * The same column-aware identity used for lookup and key-change
     * checks. A commit matches an INSERT's returned keys with it, so
     * equivalent input spellings meet without collapsing distinct JSON
     * primitives or binary values.
     */
    public storedFormOf(key: RecordedKey): string
    {
        return this.normalise(key.cells);
    }

    /**
     * A finder's key argument as its key's cells, as given and not yet
     * normalised: the key column's value for a one-column key, or the
     * cells of an object naming every key column — and nothing else —
     * for a composite one. Refused with `QueryBuildError` otherwise,
     * naming the columns, never a value. On a table type that shows no
     * key, a finder's type takes both forms (`RepositoryKey`), so this is
     * what refuses the wrong one there. The judge reads the cells before
     * `recordedKeyOf()` takes their string forms, since a cell the
     * finders do not look up may have none.
     */
    public keyCellsFromArgument(key: unknown, operation: KeyFinderOperation): RecordedKey["cells"]
    {
        if (this.keyPropertyNames.length === 1)
        {
            const [keyPropertyName] = this.keyPropertyNames as readonly [string];

            if (key === null || key === undefined || PrimaryKeyMatcher.isPlainObject(key))
            {
                throw new QueryBuildError(
                    `${operation} takes the value of the key column '${keyPropertyName}' of ` +
                    `'${PersistedSubject.tableNameOf(this.table.$definition)}'`
                );
            }

            return { [keyPropertyName]: key as DatabaseValue };
        }

        const namedColumns = PrimaryKeyMatcher.isPlainObject(key) ? Object.keys(key) : null;
        const cells = namedColumns === null ? null : this.readCells(key as object);

        if (cells === null || namedColumns === null || namedColumns.length !== this.keyPropertyNames.length)
        {
            throw new QueryBuildError(
                `${operation} takes an object naming every key column of ` +
                `'${PersistedSubject.tableNameOf(this.table.$definition)}' and nothing else: ` +
                `${this.keyPropertyNames.map((keyPropertyName) => `'${keyPropertyName}'`).join(", ")}`
            );
        }

        return cells;
    }

    /**
     * Whether a finder looks a key up: whether the key judge reads every
     * cell as a key of its column. It does not read an integer out of
     * its type's range, or not an integer, a malformed uuid, or text
     * holding a NUL or a lone surrogate — none of which the server can
     * read as its column's type — nor, on any of these types, a cell
     * that is not a string, a number, a bigint or a boolean, such as an
     * array, a `Date` or bytes, which the finders take as no key of such
     * a column. A cell is judged as given, before the finder takes its
     * string form, and never rewritten; one whose column type the judge
     * does not model counts as readable, so the query builder's value
     * checks and the server decide.
     */
    public isReadableKey(cells: RecordedKey["cells"]): boolean
    {
        return this.keyColumnTypes.every(
            (keyColumn) => ColumnValueDomain.judgeKeyInput(cells[keyColumn.propertyName], keyColumn.sqlType) !== "unreadable"
        );
    }

    /**
     * Key cells to build a lookup's statement text over, for the
     * not-found error of a lookup the key judge ended before any SQL.
     * The text holds a placeholder for each cell, never its value, so
     * every cell is the empty string, which a column of each type the ORM
     * keys rows by (`KeyColumnTypes`) compares with, while the cell
     * itself the builder may refuse to bind, such as a promise or a
     * lone surrogate, or splice as an expression, such as a column.
     */
    public placeholderCells(): RecordedKey["cells"]
    {
        return Object.fromEntries(this.keyPropertyNames.map((keyPropertyName) => [keyPropertyName, ""]));
    }

    /** The condition that selects the row with this key. */
    public whereKey(key: Pick<RecordedKey, "cells">): BooleanExpression<string>
    {
        const conditions = this.keyPropertyNames.map(
            (keyPropertyName) => this.keyColumn(keyPropertyName).eq(key.cells[keyPropertyName] as NonNullable<DatabaseValue>)
        );

        return conditions.length === 1 ? conditions[0] as BooleanExpression<string> : and(...conditions);
    }

    /**
     * The condition that selects the rows with any of these keys: one
     * array bind for a scalar one-column key, or a comparison per key
     * when the cell itself is an array.
     */
    public whereAnyKey(keys: readonly RecordedKey[]): BooleanExpression<string>
    {
        if (this.keyPropertyNames.length === 1)
        {
            const [keyPropertyName] = this.keyPropertyNames as readonly [string];

            return this.keyColumn(keyPropertyName).in(keys.map((key) => key.cells[keyPropertyName] as DatabaseValue));
        }

        return or(...keys.map((key) => this.whereKey(key)));
    }

    /** Ascending order by the key, column by column. */
    public orderByKey(): readonly OrderExpression<string>[]
    {
        return this.keyPropertyNames.map((keyPropertyName) => this.keyColumn(keyPropertyName).asc());
    }

    /**
     * A key cell as the server would store it, worked out in memory: no
     * SQL runs. The cell's column type comes from the table declaration,
     * and the key judge rewrites the cell the way the server writes that
     * type out — a uuid lowercased and regrouped, an integer read by the
     * server's input rules and printed in plain decimal, text as given.
     * A cell the judge finds unreadable, or one of a type it does not
     * model, is normalised as given instead.
     */
    private storedFormOfCell(keyPropertyName: string, cell: DatabaseValue): string
    {
        const sqlType = this.table.$definition.column(keyPropertyName).definition.sqlType;

        return ColumnKeyEncoder.normalise(cell, sqlType);
    }

    /**
     * The cells an object holds in the key columns, or `null` when any is
     * absent or null.
     */
    private readCells(persistedObject: object): RecordedKey["cells"] | null
    {
        const cells: Record<string, DatabaseValue> = {};

        for (const keyPropertyName of this.keyPropertyNames)
        {
            const cell = Reflect.get(persistedObject, keyPropertyName) as DatabaseValue | undefined;

            if (cell === undefined || cell === null)
            {
                return null;
            }

            cells[keyPropertyName] = cell;
        }

        return cells;
    }

    private keyColumn(keyPropertyName: string): Expression<DatabaseValue, string, boolean>
    {
        // A table reference carries one column object per declared
        // property, and the key names declared properties.
        return Reflect.get(this.table, keyPropertyName) as Expression<DatabaseValue, string, boolean>;
    }

    private normalise(cells: { readonly [keyPropertyName: string]: DatabaseValue }): string
    {
        const normalisedCells = this.keyColumnTypes.map(
            (keyColumn) => ColumnKeyEncoder.normalise(cells[keyColumn.propertyName] as DatabaseValue, keyColumn.sqlType)
        );

        return normalisedCells.length === 1 ? normalisedCells[0] as string : JSON.stringify(normalisedCells);
    }

    private static isPlainObject(value: unknown): value is Record<string, unknown>
    {
        if (typeof value !== "object" || value === null)
        {
            return false;
        }

        const prototype: unknown = Object.getPrototypeOf(value);

        return prototype === Object.prototype || prototype === null;
    }
}
