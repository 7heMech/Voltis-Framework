import { describe, expect, test } from "bun:test";

import { DecodedServerText } from "@voltis/modules/Database/Drivers/DecodedServerText";
import { JsonNumberText } from "@voltis/modules/Database/Drivers/JsonNumberText";
import { DomainBridge } from "@voltis/modules/Database/Orm/Internal/DomainBridge";
import { WriteShapeSnapshot } from "@voltis/modules/Database/Orm/UnitOfWork/WriteShapeSnapshot";
import { Instant } from "@voltis/modules/DateTime/Instant";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * The snapshot a tracked object's write shape is later compared against.
 *
 * Regression: a snapshot that held a JSON document, an array, a byte
 * array or a `Date` by reference changed along with the row, so an edit
 * made inside the cell compared equal to its own snapshot and was never
 * seen as a change. The in-place edit cases compare through
 * `DomainBridge`, the judge the unit of work itself uses, in both
 * directions: an untouched cell must still compare equal, or every
 * commit would rewrite it, and an edited one must not. The rest pin what
 * the copy is — where it shares, what it keeps as it was — beside what
 * the judge makes of it.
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

/** A `Date` of a class of the application's own. */
class Deadline extends Date
{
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

        test("a Date that is the whole cell, as a jsonb<Date> document is: its copy compares by time", () => {
            expectInPlaceEditSeen(new Date(Date.UTC(2026, 9, 1, 10)), (occurredAt) => {
                occurredAt.setUTCHours(15);
            });
        });

        test("a Date at the top of a JSON document", () => {
            expectInPlaceEditSeen({ at: new Date(Date.UTC(2026, 9, 1, 10)) }, (document) => {
                document.at.setUTCHours(15);
            });
        });

        test("a Date nested in an object inside a JSON document", () => {
            expectInPlaceEditSeen({ window: { start: new Date(Date.UTC(2026, 9, 1, 9)) } }, (document) => {
                document.window.start.setUTCMinutes(30);
            });
        });

        test("a Date in an array inside a JSON document", () => {
            expectInPlaceEditSeen({ remindAt: [new Date(Date.UTC(2026, 9, 1, 9, 45))] }, (document) => {
                document.remindAt[0]!.setUTCDate(2);
            });
        });

        test("a Date edited by one millisecond", () => {
            expectInPlaceEditSeen({ at: new Date(Date.UTC(2026, 9, 1, 10)) }, (document) => {
                document.at.setUTCMilliseconds(1);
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

        test("a Date is copied as a Date holding the same time, which compares equal to it, as another Date of that time does, while one a millisecond later does not", () => {
            const occurredAt = new Date(Date.UTC(2026, 9, 1, 10));
            const copy = captureCells({ column: occurredAt })["column"] as Date;

            expect(copy).not.toBe(occurredAt);
            expect(Object.getPrototypeOf(copy)).toBe(Date.prototype);
            expect(copy.getTime()).toBe(occurredAt.getTime());
            expect(DomainBridge.valuesEqual(occurredAt, copy)).toBe(true);
            expect(DomainBridge.valuesEqual(new Date(occurredAt.getTime()), copy)).toBe(true);
            expect(DomainBridge.valuesEqual(new Date(occurredAt.getTime() + 1), copy)).toBe(false);
        });

        test("a Date a cell holds twice, and one two cells share, is copied once, as an object is", () => {
            const occurredAt = new Date(0);
            const snapshot = captureCells({ history: [occurredAt, occurredAt], current: { at: occurredAt } });
            const [firstCopy, secondCopy] = snapshot["history"] as readonly Date[];

            expect(firstCopy).not.toBe(occurredAt);
            expect(secondCopy).toBe(firstCopy);
            expect((snapshot["current"] as { readonly at: Date }).at).toBe(firstCopy);
        });

        test("a Date of a class of the application's own is copied as one of that class, which compares equal to it", () => {
            const deadline = new Deadline(Date.UTC(2026, 9, 1));
            const copy = captureCells({ column: deadline })["column"];

            expect(copy).not.toBe(deadline);
            expect(copy).toBeInstanceOf(Deadline);
            expect(DomainBridge.valuesEqual(deadline, copy)).toBe(true);
        });

        test.each([
            ["a Date at the epoch itself", 0],
            ["a Date before the epoch", -86_400_000],
            ["a Date at the latest time one can hold", 8.64e15],
            ["a Date at the earliest time one can hold", -8.64e15],
            ["an invalid Date, which holds no time", Number.NaN],
        ])("%s is copied holding the same time, and its copy compares equal to it", (_description, time) => {
            const occurredAt = new Date(time);
            const copy = captureCells({ column: occurredAt })["column"] as Date;

            expect(copy).not.toBe(occurredAt);
            expect(Object.is(copy.getTime(), occurredAt.getTime())).toBe(true);
            expect(DomainBridge.valuesEqual(occurredAt, copy)).toBe(true);
        });
    });

    describe("an immutable cell is kept as it is", () => {
        test("a datetime primitive is the same object in the snapshot", () => {
            const createdAt = Instant.fromEpochMilliseconds(0);

            expect(captureCells({ column: createdAt })["column"]).toBe(createdAt);
        });
    });
});

describe("captureStored() keeps the bounds of an array the stored row holds", () => {
    // The stored array is the one a read decoded from '[0:0]={owner}';
    // the write shape is what the object hands out, its elements alone.
    function storedRowWithBoundedKey(): { readonly id: string[]; readonly tags: string[] }
    {
        const storedRow = { id: ["owner"], tags: ["owner"] };

        DecodedServerText.record(storedRow.id, "[0:0]={owner}");

        return storedRow;
    }

    test("a copied array holding the stored array's elements carries its text", () => {
        const snapshot = WriteShapeSnapshot.captureStored({ id: ["owner"], tags: ["owner"] }, storedRowWithBoundedKey());

        expect(DecodedServerText.serverTextOf(snapshot["id"])).toBe("[0:0]={owner}");
        expect(DecodedServerText.serverTextOf(snapshot["tags"])).toBe(null);
        expect(snapshot["id"]).toEqual(["owner"]);
    });

    test("a copied array holding other elements carries nothing, so an edit is never sent as the stored text", () => {
        const snapshot = WriteShapeSnapshot.captureStored({ id: ["victim"], tags: ["owner"] }, storedRowWithBoundedKey());

        expect(DecodedServerText.serverTextOf(snapshot["id"])).toBe(null);
    });

    test("a column the stored row lacks carries nothing", () => {
        const snapshot = WriteShapeSnapshot.captureStored({ other: ["owner"] }, storedRowWithBoundedKey());

        expect(DecodedServerText.serverTextOf(snapshot["other"])).toBe(null);
    });

    test("an earlier snapshot's carried text passes on to the next one for an array a commit left as it was", () => {
        const loadedSnapshot = WriteShapeSnapshot.captureStored({ id: ["owner"], tags: ["owner"] }, storedRowWithBoundedKey());
        const nextSnapshot = WriteShapeSnapshot.captureStored({ id: ["owner"], tags: ["edited"] }, loadedSnapshot);

        expect(DecodedServerText.serverTextOf(nextSnapshot["id"])).toBe("[0:0]={owner}");
    });
});

describe("captureStored() keeps the text of a document the decoder stripped a key from", () => {
    test("a copied document holding what the stored document holds carries its text; one edited since carries nothing", () => {
        const storedDocument = { scope: "safe" };

        DecodedServerText.record(storedDocument, '{"scope": "safe", "__proto__": {}}');

        const unchanged = WriteShapeSnapshot.captureStored({ id: { scope: "safe" } }, { id: storedDocument });
        const edited = WriteShapeSnapshot.captureStored({ id: { scope: "other" } }, { id: storedDocument });

        expect(DecodedServerText.serverTextOf(unchanged["id"])).toBe('{"scope": "safe", "__proto__": {}}');
        expect(DecodedServerText.serverTextOf(edited["id"])).toBe(null);
    });
});

describe("a raw JSON number in a key's exact form", () => {
    test("is kept as it is, so the copy still writes out the stored number", () => {
        const exactDocument = JsonNumberText.parseExactly('{"n": 12345678901234567890}') as { readonly n: unknown };
        const snapshot = WriteShapeSnapshot.capture({ id: exactDocument as never });

        expect((snapshot["id"] as { readonly n: unknown }).n).toBe(exactDocument.n);
        expect(JSON.stringify(snapshot["id"])).toBe('{"n":12345678901234567890}');
    });
});
