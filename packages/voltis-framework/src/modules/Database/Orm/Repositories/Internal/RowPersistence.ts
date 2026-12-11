import { DomainBridge } from "#voltis/modules/Database/Orm/Internal/DomainBridge";
import { DuplicateTranslator } from "#voltis/modules/Database/Orm/Repositories/Internal/DuplicateTranslator";
import { ManagedColumnResolver } from "#voltis/modules/Database/Orm/Repositories/Internal/ManagedColumnResolver";
import { PersistenceBindingAssembler } from "#voltis/modules/Database/Orm/Repositories/Internal/PersistenceBindingAssembler";
import type { PrimaryKeyMatcher } from "#voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import { RowWriteShape } from "#voltis/modules/Database/Orm/Repositories/Internal/RowWriteShape";
import type { AnyTable } from "#voltis/modules/Database/Orm/Types/AnyTable";
import type { AppliedStoredValues } from "#voltis/modules/Database/Orm/Types/AppliedStoredValues";
import type { ObjectBinding } from "#voltis/modules/Database/Orm/Types/ObjectBinding";
import type { PersistenceBinding } from "#voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { WriteShape } from "#voltis/modules/Database/Orm/Types/WriteShape";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";

/**
 * How the unit of work reads and updates one table's rows, for every
 * tier-1 path to the table: a table repository's rows and the rows a
 * relation loads are tracked the same way, so a row reaches the same
 * object however it was read.
 *
 * - A row's write shape is its declared columns, and its key is read
 *   off the row itself.
 * - No new row is refused before its INSERT.
 * - An inserted row takes the columns the database filled, and an
 *   updated one the values its commit wrote itself.
 * - A row owns no parts.
 */
export class RowPersistence
{
    public static readonly displayName: string = "RowPersistence";

    private readonly table: AnyTable;
    private readonly keyMatcher: PrimaryKeyMatcher;

    public constructor(table: AnyTable, keyMatcher: PrimaryKeyMatcher)
    {
        this.table = table;
        this.keyMatcher = keyMatcher;
    }

    /**
     * The whole binding the rows a relation loads are tracked under. It
     * names the same place as any table repository's binding over the
     * table, so a row a relation loaded and the same row read through
     * that repository are one object. Staging it through the repository
     * writes it as usual, with the repository's own duplicate
     * translations, since a commit uses the binding a row is staged
     * with.
     */
    public static bindingFor(table: AnyTable, keyMatcher: PrimaryKeyMatcher): PersistenceBinding
    {
        return PersistenceBindingAssembler.assemble(
            table,
            "row",
            keyMatcher,
            DuplicateTranslator.forPrimaryKeyOnly(table, "row"),
            ManagedColumnResolver.forReadOnlyRows(table),
            new RowPersistence(table, keyMatcher).objectBinding()
        );
    }

    /** The half of the binding that is particular to rows. */
    public objectBinding(): ObjectBinding
    {
        const keyMatcher = this.keyMatcher;

        return {
            readWriteShape: (row) => this.readWriteShape(row),
            readKey: (row) => keyMatcher.readKey(row),
            changedKeyColumns: (row, loadedKey) => keyMatcher.changedKeyColumns(row, loadedKey),
            requireInsertable: () => undefined,
            applyInsertedRow: (row, storedRow, plannedWriteShape) => this.applyInsertedRow(row, storedRow, plannedWriteShape),
            applyUpdatedRow: (row, writtenManagedValues, plannedWriteShape) =>
                RowPersistence.takeStoredValues(row, writtenManagedValues, plannedWriteShape),
            ownedParts: [],
        };
    }

    private readWriteShape(row: object): WriteShape
    {
        return RowWriteShape.read(this.table.$definition, row);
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
    private applyInsertedRow(row: object, storedRow: DatabaseRow, plannedWriteShape: WriteShape): AppliedStoredValues
    {
        return {
            undo: RowPersistence.takeCells(row, storedRow, plannedWriteShape),
            storedWriteShape: this.readWriteShape(storedRow),
        };
    }

    /**
     * An updated row takes the values its UPDATE wrote beside its own
     * changes — the stamped update time, the soft-delete column, the next
     * version — apart from one changed on the row since the UPDATE was
     * planned, and its snapshot becomes the planned write shape with
     * those values. Putting it back restores what it took.
     */
    private static takeStoredValues(row: object, writtenManagedValues: WriteShape, plannedWriteShape: WriteShape): AppliedStoredValues
    {
        return {
            undo: RowPersistence.takeCells(row, writtenManagedValues, plannedWriteShape),
            storedWriteShape: { ...plannedWriteShape, ...writtenManagedValues },
        };
    }

    /**
     * Sets each of `storedCells` on the row, apart from a column changed
     * on the row since its write was planned, and returns the undo, which
     * restores exactly the properties it set: one the row did not have
     * goes again, one it had takes its old value back.
     */
    private static takeCells(row: object, storedCells: WriteShape, plannedWriteShape: WriteShape): () => void
    {
        const takenPropertyNames = Object.keys(storedCells).filter((columnPropertyName) =>
            RowPersistence.isUnchangedSincePlanned(row, plannedWriteShape, columnPropertyName)
        );
        const previousProperties = takenPropertyNames.map((columnPropertyName) => ({
            columnPropertyName: columnPropertyName,
            wasHeld: Object.hasOwn(row, columnPropertyName),
            previousValue: Reflect.get(row, columnPropertyName) as unknown,
        }));

        for (const columnPropertyName of takenPropertyNames)
        {
            Reflect.set(row, columnPropertyName, storedCells[columnPropertyName]);
        }

        return () =>
        {
            for (const { columnPropertyName, wasHeld, previousValue } of previousProperties)
            {
                if (wasHeld)
                {
                    Reflect.set(row, columnPropertyName, previousValue);
                }
                else
                {
                    Reflect.deleteProperty(row, columnPropertyName);
                }
            }
        };
    }

    /**
     * Whether a row still holds a column as it did when its INSERT was
     * planned: the value its write shape held then — what the INSERT
     * sent — or, for a column it did not hold, still nothing.
     */
    private static isUnchangedSincePlanned(row: object, plannedWriteShape: WriteShape, columnPropertyName: string): boolean
    {
        const isHeldNow = Object.hasOwn(row, columnPropertyName);

        if (Object.hasOwn(plannedWriteShape, columnPropertyName) === false)
        {
            return isHeldNow === false;
        }

        return isHeldNow && DomainBridge.valuesEqual(Reflect.get(row, columnPropertyName), plannedWriteShape[columnPropertyName]);
    }
}
