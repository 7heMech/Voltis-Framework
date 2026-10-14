import { RowNotPersistedError } from "@voltis/modules/Database/Errors/RowNotPersistedError";
import { getGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { DomainBridge } from "@voltis/modules/Database/Orm/Internal/DomainBridge";
import { RepositoryCore } from "@voltis/modules/Database/Orm/Repositories/RepositoryCore";
import { RowWriteShape } from "@voltis/modules/Database/Orm/Repositories/Internal/RowWriteShape";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { AppliedInsertedRow } from "@voltis/modules/Database/Orm/Types/AppliedInsertedRow";
import type { MutableRow } from "@voltis/modules/Database/Orm/Types/MutableRow";
import type { NewRow } from "@voltis/modules/Database/Orm/Types/NewRow";
import type { PersistenceMapping } from "@voltis/modules/Database/Orm/Types/PersistenceMapping";
import type { ObjectBinding } from "@voltis/modules/Database/Orm/Types/ObjectBinding";
import type { RepositoryReadOperation } from "@voltis/modules/Database/Orm/Types/RepositoryReadOperation";
import type { StageableRow } from "@voltis/modules/Database/Orm/Types/StageableRow";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * A repository organised around its table's rows: it hands out the
 * table's rows, writable, so a row is changed and staged as the same
 * object; its new rows come from `make()`. Every tier-1 path to a table
 * — any table repository over it, and relation loads — tracks the
 * table's rows as one mapping, so a row reaches the same object however
 * it was read.
 *
 * ```ts
 * export class TagRepository extends TableRepository<typeof tags>
 * {
 *     protected readonly table = tags;
 * }
 * ```
 */
export abstract class TableRepository<TableType extends AnyTable>
    extends RepositoryCore<TableType, MutableRow<TableType>, StageableRow<TableType>>
{
    public static override readonly displayName: string = "TableRepository";

    // Worked out on first use rather than in the constructor, since a
    // subclass sets `table` after this constructor has run; `null`
    // until then.
    private defaultedUuidKeyMemo: { readonly keyPropertyName: string | null } | null = null;

    /**
     * A new row: the values given, and a UUIDv7 key when the table's
     * defaulted uuid key was left out. Nothing is written until it is
     * staged and committed; columns the database fills stay absent until
     * then, and `persisted(row)` hands the row back typed in full after.
     * A key the table does not write — a generated column, an unknown
     * property — is a compile error.
     */
    public make<Values extends InferInsert<TableType>>(
        values: Values & { readonly [ColumnPropertyName in Exclude<keyof Values, keyof InferInsert<TableType>>]: never }
    ): NewRow<TableType, Values>
    {
        const row: Record<string, unknown> = { ...values };
        const defaultedUuidKeyName = this.defaultedUuidKeyName;

        if (defaultedUuidKeyName !== null && row[defaultedUuidKeyName] === undefined)
        {
            row[defaultedUuidKeyName] = Bun.randomUUIDv7();
        }

        return row as NewRow<TableType, Values>;
    }

    /**
     * The same row, typed as the full stored row, once the unit of work
     * holds a record of it: after the commit that inserted it, or for a
     * row a repository loaded in a request. Any other row is refused
     * with `RowNotPersistedError` — one made with `make()` before its
     * commit, or one read with the query builder or outside any request
     * scope — since its stored columns are not known.
     */
    public persisted(row: StageableRow<TableType>): MutableRow<TableType>
    {
        if (getGlobalUnitOfWorkEngine().isTracked(row) === false)
        {
            throw new RowNotPersistedError(this.tableName);
        }

        // A row the unit of work holds a record of carries every stored
        // column, so the cast is honest: a repository reads rows in full,
        // and a committed insert is recorded only once refreshed from what
        // the INSERT returned.
        return row as MutableRow<TableType>;
    }

    protected override get persistenceMapping(): PersistenceMapping
    {
        return "row";
    }

    protected override async hydrateRows(
        rows: readonly DatabaseRow[],
        operation: RepositoryReadOperation
    ): Promise<readonly MutableRow<TableType>[]>
    {
        const state = getGlobalUnitOfWorkEngine().stateForReading(operation);

        // The builder builds each row afresh and keeps no reference to it,
        // so the repository adopts it as the row it hands out.
        return rows.map((row) => this.hydrateRow(row, state, () => row as MutableRow<TableType>));
    }

    /**
     * How the unit of work reads and updates this repository's rows: a
     * row's write shape is its declared columns, its key is read off the
     * row itself, no new row is refused here, an inserted row takes the
     * columns the database filled, and a row owns no parts.
     */
    protected override buildObjectBinding(): ObjectBinding
    {
        const keyMatcher = this.keyMatcher;

        return {
            readWriteShape: (persistedObject) => this.readWriteShape(persistedObject),
            readKey: (persistedObject) => keyMatcher.readKey(persistedObject),
            changedKeyColumns: (persistedObject, loadedKey) => keyMatcher.changedKeyColumns(persistedObject, loadedKey),
            requireInsertable: () => undefined,
            applyInsertedRow: (persistedObject, storedRow, plannedWriteShape) =>
                this.applyInsertedRow(persistedObject, storedRow, plannedWriteShape),
            ownedParts: [],
        };
    }

    private readWriteShape(persistedObject: object): WriteShape
    {
        return RowWriteShape.read(this.table.$definition, persistedObject);
    }

    /**
     * A new row takes the columns its INSERT returned — the key and
     * defaults the database filled, and generated columns — apart from a
     * column changed on the row since its INSERT was planned, which keeps
     * the change. The snapshot is the row as stored, so the next commit
     * sees that change: it writes it, or refuses it as for any loaded
     * row when it is a key.
     *
     * Putting it back restores exactly the properties it took: one the
     * row did not have goes again, one it had takes its old value back,
     * so a rolled-back INSERT leaves no database-assigned key behind.
     */
    private applyInsertedRow(persistedObject: object, storedRow: DatabaseRow, plannedWriteShape: WriteShape): AppliedInsertedRow
    {
        const takenPropertyNames = Object.keys(storedRow).filter((columnPropertyName) =>
            TableRepository.isUnchangedSincePlanned(persistedObject, plannedWriteShape, columnPropertyName)
        );
        const previousProperties = takenPropertyNames.map((columnPropertyName) => ({
            columnPropertyName: columnPropertyName,
            wasHeld: Object.hasOwn(persistedObject, columnPropertyName),
            previousValue: Reflect.get(persistedObject, columnPropertyName) as unknown,
        }));

        for (const columnPropertyName of takenPropertyNames)
        {
            Reflect.set(persistedObject, columnPropertyName, storedRow[columnPropertyName]);
        }

        return {
            undo: () =>
            {
                for (const { columnPropertyName, wasHeld, previousValue } of previousProperties)
                {
                    if (wasHeld)
                    {
                        Reflect.set(persistedObject, columnPropertyName, previousValue);
                    }
                    else
                    {
                        Reflect.deleteProperty(persistedObject, columnPropertyName);
                    }
                }
            },
            storedWriteShape: this.readWriteShape(storedRow),
        };
    }

    /**
     * Whether a row still holds a column as it did when its INSERT was
     * planned: the value its write shape held then — what the INSERT
     * sent — or, for a column it did not hold, still nothing.
     */
    private static isUnchangedSincePlanned(
        persistedObject: object,
        plannedWriteShape: WriteShape,
        columnPropertyName: string
    ): boolean
    {
        const isHeldNow = Object.hasOwn(persistedObject, columnPropertyName);

        if (Object.hasOwn(plannedWriteShape, columnPropertyName) === false)
        {
            return isHeldNow === false;
        }

        return isHeldNow
            && DomainBridge.valuesEqual(Reflect.get(persistedObject, columnPropertyName), plannedWriteShape[columnPropertyName]);
    }

    /**
     * Which key `make()` generates when the caller leaves it out, as its
     * property name (`"id"`), or `null` when `make()` generates none.
     *
     * `make()` generates a key only when the table's primary key is one
     * uuid column the database would otherwise fill from its default,
     * such as `uuidPrimaryKey()`: making the UUIDv7 in the app gives the
     * new row its key before it is committed. Every other key is left
     * alone — for example a numeric key the database assigns on INSERT
     * (`idPrimaryKey()`, `serial()`), a uuid key with no default, which
     * the caller must give, or a composite key.
     */
    private get defaultedUuidKeyName(): string | null
    {
        if (this.defaultedUuidKeyMemo === null)
        {
            const definition = this.table.$definition;
            const [onlyKeyName] = definition.primaryKey;
            const keyColumn = definition.columns.find((column) => column.propertyName === onlyKeyName);

            const isDefaultedUuidKey = definition.primaryKey.length === 1
                && keyColumn !== undefined
                && keyColumn.definition.sqlType === "uuid"
                && keyColumn.definition.defaultValue !== null
                && keyColumn.definition.isGenerated === false;

            this.defaultedUuidKeyMemo = { keyPropertyName: isDefaultedUuidKey ? keyColumn.propertyName : null };
        }

        return this.defaultedUuidKeyMemo.keyPropertyName;
    }
}
