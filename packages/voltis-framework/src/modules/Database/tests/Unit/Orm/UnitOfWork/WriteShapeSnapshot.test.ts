import { describe, expect, test } from "bun:test";

import { DomainBridge } from "@voltis/modules/Database/Orm/Internal/DomainBridge";
import { WriteShapeSnapshot } from "@voltis/modules/Database/Orm/UnitOfWork/WriteShapeSnapshot";
import { Instant } from "@voltis/modules/DateTime/Instant";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * The snapshot a tracked object's write shape is later compared against.
 *
 * Regression: a snapshot that held a JSON document, an array or a byte
 * array by reference changed along with the row, so an edit made inside
 * the cell compared equal to its own snapshot and was never seen as a
 * change. The in-place edit cases compare through `DomainBridge`, the
 * judge the unit of work itself uses, in both directions: an untouched
 * cell must still compare equal, or every commit would rewrite it, and
 * an edited one must not. The rest pin what the copy is — where it
 * shares, what it keeps as it was — beside what the judge makes of it.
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

/** The snapshot of a write shape whose cells a case reads back by column, untyped as the cells it plants are. */
function captureCells(cells: Record<string, unknown>): Record<string, unknown>
{
    return WriteShapeSnapshot.capture(cells as WriteShape) as Record<string, unknown>;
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

    describe("the copy keeps the cell's shape and shares nothing the cell can change", () => {
        test("a JSON document holding itself is copied as a copy holding itself, and the copy ends", () => {
            const document: Record<string, unknown> = { revision: 1 };

            document["self"] = document;

            const copy = captureCells({ column: document })["column"] as Record<string, unknown>;

            expect(copy).not.toBe(document);
            expect(copy["self"]).toBe(copy);
            expect(DomainBridge.valuesEqual(document, copy)).toBe(true);
        });

        test("an object a cell holds twice is copied once, and so is one two cells share: the copy shares where the cells did", () => {
            const shared = { revision: 1 };
            const snapshot = captureCells({ history: [shared, shared], current: shared });
            const [firstCopy, secondCopy] = snapshot["history"] as readonly unknown[];

            expect(firstCopy).not.toBe(shared);
            expect(secondCopy).toBe(firstCopy);
            expect(snapshot["current"]).toBe(firstCopy);
        });

        // Regression: a byte array was copied each time it was met, so a
        // copy no longer shared where its cell did.
        test("a byte array a cell holds twice, and one two cells share, is copied once, as an object is", () => {
            const bytes = new Uint8Array([1, 2, 3]);
            const snapshot = captureCells({ attachments: [bytes, bytes], thumbnail: bytes });
            const [firstCopy, secondCopy] = snapshot["attachments"] as readonly Uint8Array[];

            expect(firstCopy).not.toBe(bytes);
            expect(secondCopy).toBe(firstCopy);
            expect(snapshot["thumbnail"]).toBe(firstCopy);
            expect(DomainBridge.valuesEqual(bytes, firstCopy)).toBe(true);
        });

        test("arrays nested in arrays are copied all the way down, so an edit to an inner one counts as a change", () => {
            const grid = [[1, 2], [3]];
            const snapshot = captureCells({ column: grid });

            grid[1]!.push(4);

            expect(DomainBridge.valuesEqual(grid, snapshot["column"])).toBe(false);
        });

        test("a byte array viewing part of a larger buffer is copied as its own bytes alone, into memory of its own", () => {
            const backingBuffer = new ArrayBuffer(16);
            const view = new Uint8Array(backingBuffer, 4, 5);

            view.set([1, 2, 3, 4, 5]);

            const copy = captureCells({ column: view })["column"] as Uint8Array;

            expect(copy.buffer).not.toBe(backingBuffer);
            expect([copy.byteOffset, copy.byteLength]).toEqual([0, 5]);
            expect([...copy]).toEqual([1, 2, 3, 4, 5]);

            view[0] = 9;

            expect(copy[0]).toBe(1);
        });

        test("a Buffer is copied as a Uint8Array of the same bytes, which compares equal to it", () => {
            const bytes = Buffer.from([7, 8, 9]);
            const copy = captureCells({ column: bytes })["column"];

            expect(copy).not.toBe(bytes);
            expect(DomainBridge.valuesEqual(bytes, copy)).toBe(true);
        });

        test("a null-prototype object is copied, and its copy compares equal to it", () => {
            const document = Object.create(null) as Record<string, unknown>;

            document["status"] = "draft";

            const copy = captureCells({ column: document })["column"];

            expect(copy).not.toBe(document);
            expect(DomainBridge.valuesEqual(document, copy)).toBe(true);
        });

        // The shape a jsonb cell parses to when its document holds such a key.
        test("an own __proto__ key stays an own key in the copy, and Object.prototype is left as it was", () => {
            const document = JSON.parse('{"__proto__": {"polluted": true}, "status": "draft"}') as Record<string, unknown>;
            const copy = captureCells({ column: document })["column"] as Record<string, unknown>;

            expect(Object.hasOwn(copy, "__proto__")).toBe(true);
            expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
            expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
            expect(DomainBridge.valuesEqual(document, copy)).toBe(true);
        });

        // A hole reads as undefined wherever an element is read, and the
        // equality judge reads it so too.
        test("an array hole is copied as the undefined it reads as, and the copy compares equal to the array", () => {
            const sparse: number[] = [];

            sparse[0] = 1;
            sparse[2] = 3;

            const copy = captureCells({ column: sparse })["column"] as readonly unknown[];

            expect(Object.hasOwn(sparse, 1)).toBe(false);
            expect(copy).toHaveLength(3);
            expect(copy[1]).toBeUndefined();
            expect(DomainBridge.valuesEqual(sparse, copy)).toBe(true);
        });
    });

    describe("a cell compared by identity or never changed in place is kept as it is", () => {
        test("a datetime primitive, which is immutable, is the same object in the snapshot", () => {
            const createdAt = Instant.fromEpochMilliseconds(0);

            expect(captureCells({ column: createdAt })["column"]).toBe(createdAt);
        });

        test("a Date is kept as it is: one replaced counts as a change, the same instant included, and one edited in place does not", () => {
            const occurredAt = new Date(0);
            const snapshot = captureCells({ column: occurredAt });

            expect(snapshot["column"]).toBe(occurredAt);
            expect(DomainBridge.valuesEqual(new Date(0), snapshot["column"])).toBe(false);

            occurredAt.setTime(86_400_000);

            // The documented limit: the snapshot holds the edited Date itself.
            expect(DomainBridge.valuesEqual(occurredAt, snapshot["column"])).toBe(true);
        });
    });
});
