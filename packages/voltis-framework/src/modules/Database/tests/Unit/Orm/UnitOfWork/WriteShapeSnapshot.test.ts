import { describe, expect, test } from "bun:test";

import { DomainBridge } from "@voltis/modules/Database/Orm/Internal/DomainBridge";
import { WriteShapeSnapshot } from "@voltis/modules/Database/Orm/UnitOfWork/WriteShapeSnapshot";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * The snapshot a tracked object's write shape is later compared against.
 *
 * Regression: a snapshot that held a JSON document, an array or a byte
 * array by reference changed along with the row, so an edit made inside
 * the cell compared equal to its own snapshot and was never seen as a
 * change. Every case compares through `DomainBridge`, the judge the unit
 * of work itself uses, in both directions: an untouched cell must still
 * compare equal, or every commit would rewrite it, and an edited one
 * must not.
 */

function expectInPlaceEditSeen<CellType extends DatabaseValue>(
    cell: CellType,
    editInPlace: (cell: CellType) => void
): void
{
    const snapshot = WriteShapeSnapshot.capture({ column: cell });

    expect(DomainBridge.valuesEqual(cell, snapshot["column"])).toBe(true);

    editInPlace(cell);

    expect(DomainBridge.valuesEqual(cell, snapshot["column"])).toBe(false);
}

describe("WriteShapeSnapshot", () => {
    describe("an edit made in place inside a mutable cell counts as a change, and the untouched cell does not", () => {
        test("a field changed inside a JSON document", () => {
            expectInPlaceEditSeen({ status: "draft", review: { revision: 1 } }, (document) => {
                document.review.revision = 2;
            });
        });

        test("an element pushed onto an array", () => {
            expectInPlaceEditSeen(["draft"], (labels) => {
                labels.push("published");
            });
        });

        test("an element changed inside an array nested in a JSON document — the copy goes all the way down", () => {
            expectInPlaceEditSeen({ history: [{ revision: 1 }] }, (document) => {
                document.history[0]!.revision = 2;
            });
        });

        test("a byte changed in a Buffer, the shape the driver returns for bytea — its copy compares by bytes", () => {
            expectInPlaceEditSeen(Buffer.from([1, 2, 3]), (bytes) => {
                bytes[0] = 9;
            });
        });
    });
});
