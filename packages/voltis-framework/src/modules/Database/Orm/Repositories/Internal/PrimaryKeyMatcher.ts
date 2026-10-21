import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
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
 * are normalised to strings, so a key read as a string — a plain
 * `bigint()` — meets the same key read as a number. It also judges
 * whether the server can read a finder's key at all, so a key no row
 * can hold is reported missing without a query.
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
                `table's primaryKey setting for a composite key.`
            );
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

        return { cells: cells, normalised: this.normalise(cells) };
    }

    /**
     * The key of a row read from the table. Refused with
     * `RepositoryDefinitionError` when the row has no value in a key
     * column, naming only the empty columns: a table that has the key its
     * declaration names never stores such a row, so the two disagree.
     */
    public requireStoredRowKey(row: object): RecordedKey
    {
        const key = this.readKey(row);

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
     * loaded — changed or emptied — in key order, compared the way keys
     * are normalised, so a key read as a string still matches the same
     * key held as a number.
     */
    public changedKeyColumns(persistedObject: object, loadedKey: RecordedKey): readonly string[]
    {
        return this.keyPropertyNames.filter((keyPropertyName) =>
        {
            const cell = Reflect.get(persistedObject, keyPropertyName) as DatabaseValue | undefined;
            const loadedCell = loadedKey.cells[keyPropertyName];

            return cell === undefined
                || cell === null
                || loadedCell === undefined
                || PrimaryKeyMatcher.normaliseCell(cell) !== PrimaryKeyMatcher.normaliseCell(loadedCell);
        });
    }

    /**
     * A finder's key argument as a recorded key: the key column's value
     * for a one-column key, or an object naming every key column — and
     * nothing else — for a composite one. Refused with `QueryBuildError`
     * otherwise, naming the columns, never a value.
     */
    public keyFromArgument(key: unknown, operation: KeyFinderOperation): RecordedKey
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

            const cells = { [keyPropertyName]: key as DatabaseValue };

            return { cells: cells, normalised: this.normalise(cells) };
        }

        const namedColumns = PrimaryKeyMatcher.isPlainObject(key) ? Object.keys(key) : null;
        const recordedKey = namedColumns === null ? null : this.readKey(key as object);

        if (recordedKey === null || namedColumns === null || namedColumns.length !== this.keyPropertyNames.length)
        {
            throw new QueryBuildError(
                `${operation} takes an object naming every key column of ` +
                `'${PersistedSubject.tableNameOf(this.table.$definition)}' and nothing else: ` +
                `${this.keyPropertyNames.map((keyPropertyName) => `'${keyPropertyName}'`).join(", ")}`
            );
        }

        return recordedKey;
    }

    /**
     * Whether the server can read every cell of a finder's key as input
     * for its column. A cell it cannot — an integer out of its type's
     * range, or not an integer; a malformed uuid; text holding a NUL or
     * a lone surrogate — is one no row holds, and a lookup sent with it
     * would fail rather than find nothing. A cell is judged as written,
     * never rewritten, and one whose column type the judge does not
     * model counts as readable, so the server decides.
     */
    public isReadableKey(key: RecordedKey): boolean
    {
        return this.keyColumnTypes.every(
            (keyColumn) => ColumnValueDomain.judgeKeyInput(key.cells[keyColumn.propertyName], keyColumn.sqlType) !== "unreadable"
        );
    }

    /** The condition that selects the row with this key. */
    public whereKey(key: RecordedKey): BooleanExpression<string>
    {
        const conditions = this.keyPropertyNames.map(
            (keyPropertyName) => this.keyColumn(keyPropertyName).eq(key.cells[keyPropertyName] as NonNullable<DatabaseValue>)
        );

        return conditions.length === 1 ? conditions[0] as BooleanExpression<string> : and(...conditions);
    }

    /**
     * The condition that selects the rows with any of these keys: one array
     * bind for a one-column key.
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

    private keyColumn(keyPropertyName: string): Expression<DatabaseValue, string, boolean>
    {
        // A table reference carries one column object per declared
        // property, and the key names declared properties.
        return Reflect.get(this.table, keyPropertyName) as Expression<DatabaseValue, string, boolean>;
    }

    private normalise(cells: { readonly [keyPropertyName: string]: DatabaseValue }): string
    {
        const normalisedCells = this.keyPropertyNames.map(
            (keyPropertyName) => PrimaryKeyMatcher.normaliseCell(cells[keyPropertyName] as DatabaseValue)
        );

        return normalisedCells.length === 1 ? normalisedCells[0] as string : JSON.stringify(normalisedCells);
    }

    /**
     * A key cell's string form, which keys are matched by: a `Date` as
     * its ISO text, bytes as hex, anything else as `String()` gives it,
     * so the key `5` read as a number and `"5"` read as a string meet.
     */
    public static normaliseCell(cell: DatabaseValue): string
    {
        if (cell instanceof Date)
        {
            return cell.toISOString();
        }

        if (cell instanceof Uint8Array)
        {
            return Buffer.from(cell).toString("hex");
        }

        return String(cell);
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
