import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * Takes the snapshot a tracked object's write shape is later compared
 * against: a copy sharing nothing the object can change in place. A
 * JSON document, an array or a byte array held by reference would change
 * along with the object, so an edit made inside the cell would compare
 * equal to its own snapshot and never be written. A commit's plan copies
 * the values it writes the same way, so an edit made while the commit
 * runs cannot change them.
 *
 * It copies what `StructuralEquality` compares by content — arrays,
 * plain objects and `Uint8Array`s — so an unchanged copy still compares
 * equal to the cell it came from. Every other cell is either immutable
 * (a string, a number, a datetime primitive) or compared by identity (a
 * `Date`), and is kept as it is: a `Date` replaced counts as a change,
 * one edited in place does not.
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
     * A copy of one cell's mutable parts. An object met twice is copied
     * once, so a shared reference stays shared in the copy and a cycle
     * ends instead of recursing.
     */
    private static copyCell(cell: DatabaseValue, copiesMade: Map<object, DatabaseValue>): DatabaseValue
    {
        if (typeof cell !== "object" || cell === null)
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
