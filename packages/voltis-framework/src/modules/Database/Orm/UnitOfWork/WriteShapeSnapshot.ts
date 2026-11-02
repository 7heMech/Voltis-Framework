import { DecodedServerText } from "@voltis/modules/Database/Drivers/DecodedServerText";
import { DomainBridge } from "@voltis/modules/Database/Orm/Internal/DomainBridge";
import { JsonNumberText } from "@voltis/modules/Database/Drivers/JsonNumberText";
import { OwnedValueCopier } from "@voltis/modules/Database/Orm/UnitOfWork/OwnedValueCopier";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * Takes the snapshot a tracked object's write shape is later compared
 * against: a copy sharing nothing the object can change in place. A
 * JSON document, an array, a byte array or a `Date` held by reference
 * would change along with the object, so an edit made inside the cell
 * would compare equal to its own snapshot and never be written. A
 * commit's plan copies the values it writes the same way, so an edit
 * made while the commit runs cannot change them. Recorded primary keys
 * use this copy too, so a changed cell cannot redirect a later write.
 *
 * It copies arrays, plain objects and `Uint8Array`s, which the unit of
 * work compares by content, and every `Date`, at any depth, which it
 * compares by its class and the time it holds
 * (`DomainBridge.valuesEqual()`), so an unchanged copy still compares
 * equal to the cell it came from. A date is copied with its class
 * (`OwnedValueCopier.copyOfDate()`). Every other value a column holds —
 * a string, a number, a datetime primitive — is immutable, and is kept
 * as it is.
 */
export class WriteShapeSnapshot
{
    public static capture(writeShape: WriteShape): WriteShape
    {
        const copiesMade = new Map<object, DatabaseValue>();
        const snapshot: Record<string, DatabaseValue> = {};

        for (const [columnPropertyName, cell] of Object.entries(writeShape))
        {
            snapshot[columnPropertyName] = WriteShapeSnapshot.copyCell(cell, copiesMade);
        }

        return snapshot;
    }

    /**
     * `capture()` of a write shape read off a row the database stores as
     * `storedRow` holds it: each copied array or document that holds
     * what a stored cell the driver could not decode whole holds keeps
     * that cell's server text (`DecodedServerText`), so the record still
     * says which row a relation load should find. `storedRow` is a row the table just returned, or the
     * snapshot of the row a commit leaves as it was.
     */
    public static captureStored(writeShape: WriteShape, storedRow: object): WriteShape
    {
        const snapshot = WriteShapeSnapshot.capture(writeShape);

        for (const [columnPropertyName, snapshotCell] of Object.entries(snapshot))
        {
            const storedCell: unknown = Reflect.get(storedRow, columnPropertyName);

            if (typeof snapshotCell === "object" && snapshotCell !== null && DomainBridge.valuesEqual(snapshotCell, storedCell))
            {
                DecodedServerText.carry(storedCell as object, snapshotCell);
            }
        }

        return snapshot;
    }

    /**
     * A copy of one cell's mutable parts. An object met twice is copied
     * once, so a shared reference stays shared in the copy and a cycle
     * ends instead of recursing.
     */
    private static copyCell(cell: DatabaseValue, copiesMade: Map<object, DatabaseValue>): DatabaseValue
    {
        // A raw JSON number is frozen, so it is kept as it is.
        if (typeof cell !== "object" || cell === null || JsonNumberText.rawNumberTextOf(cell) !== null)
        {
            return cell;
        }

        const madeCopy = copiesMade.get(cell);

        if (madeCopy !== undefined)
        {
            return madeCopy;
        }

        if (cell instanceof Uint8Array)
        {
            const bytesCopy = new Uint8Array(cell);
            copiesMade.set(cell, bytesCopy);

            return bytesCopy;
        }

        if (cell instanceof Date)
        {
            const dateCopy = OwnedValueCopier.copyOfDate(cell);
            copiesMade.set(cell, dateCopy);

            return dateCopy;
        }

        if (WriteShapeSnapshot.isArrayCell(cell))
        {
            const arrayCopy: DatabaseValue[] = [];
            copiesMade.set(cell, arrayCopy);

            for (const element of cell)
            {
                arrayCopy.push(WriteShapeSnapshot.copyCell(element, copiesMade));
            }

            return arrayCopy;
        }

        if (WriteShapeSnapshot.isPlainObject(cell))
        {
            const objectCopy: Record<string, DatabaseValue> = {};
            copiesMade.set(cell, objectCopy);

            for (const [key, value] of Object.entries(cell))
            {
                // Defined rather than assigned, so a key named `__proto__`
                // stays a key instead of replacing the copy's prototype.
                Object.defineProperty(objectCopy, key, {
                    value: WriteShapeSnapshot.copyCell(value, copiesMade),
                    enumerable: true,
                    writable: true,
                    configurable: true,
                });
            }

            return objectCopy;
        }

        return cell;
    }

    private static isArrayCell(cell: object): cell is readonly DatabaseValue[]
    {
        return Array.isArray(cell);
    }

    /**
     * The shape JSON decodes to: an object whose prototype is
     * `Object.prototype` or `null`.
     */
    private static isPlainObject(cell: object): cell is { readonly [key: string]: DatabaseValue }
    {
        const prototype: unknown = Object.getPrototypeOf(cell);

        return prototype === Object.prototype || prototype === null;
    }
}
