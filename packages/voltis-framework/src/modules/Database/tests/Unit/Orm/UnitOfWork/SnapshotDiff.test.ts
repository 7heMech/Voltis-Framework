import { describe, expect, test } from "bun:test";

import { SnapshotDiff } from "#voltis/modules/Database/Orm/UnitOfWork/SnapshotDiff";
import { Instant } from "#voltis/modules/DateTime/Instant";
import type { ManagedColumns } from "#voltis/modules/Database/Orm/Types/ManagedColumns";
import type { WriteShape } from "#voltis/modules/Database/Orm/Types/WriteShape";

/**
 * The comparison behind a commit's UPDATE and the request-end report:
 * an object's write shape now against its snapshot, column by column,
 * by value, a `Date` by the time it holds. A column only the snapshot
 * holds is one the object no longer holds, so it counts as changed —
 * except a versioned table's version, which an entity's mapping never
 * returns and its snapshot keeps only for the commit's version check.
 */

const UNMANAGED: ManagedColumns = { version: null, createdAt: null, updatedAt: null, softDelete: null };
const VERSIONED: ManagedColumns = { ...UNMANAGED, version: { columnPropertyName: "version", repositoryName: "OrderRepository" } };

/** The changed columns between two write shapes, their cells untyped as the cases plant them. */
function changedColumnsOf(writeShape: Record<string, unknown>, snapshot: Record<string, unknown>, managedColumns: ManagedColumns = UNMANAGED): readonly string[]
{
    return SnapshotDiff.changedColumns(writeShape as WriteShape, snapshot as WriteShape, managedColumns);
}

/** A schedule document holding a date nested in an object and a date in an array, at the times given. */
function scheduleOf(windowStartTime: number, remindAtTime: number): Record<string, unknown>
{
    return { window: { start: new Date(windowStartTime) }, remindAt: [new Date(remindAtTime)] };
}

describe("SnapshotDiff.changedColumns()", () => {
    test("names only the columns whose value differs, in the write shape's order", () => {
        expect(changedColumnsOf({ title: "Edited", body: "Same", status: "published" }, { title: "Draft", body: "Same", status: "draft" })).toEqual([
            "title",
            "status",
        ]);
    });

    test("names nothing when every column holds the value it was loaded with", () => {
        expect(changedColumnsOf({ title: "Draft", count: 3, flag: false, note: null }, { title: "Draft", count: 3, flag: false, note: null })).toEqual([]);
    });

    test("compares by value, not identity: an equal document, an equal array and the same bytes in another byte array count as unchanged", () => {
        const snapshot = { meta: { labels: ["a"] }, tags: [1, 2], bytes: new Uint8Array([1, 2]) };
        const writeShape = { meta: { labels: ["a"] }, tags: [1, 2], bytes: Buffer.from([1, 2]) };

        expect(changedColumnsOf(writeShape, snapshot)).toEqual([]);
    });

    test("an edit inside a document counts as a change of its column", () => {
        expect(changedColumnsOf({ meta: { labels: ["a", "b"] } }, { meta: { labels: ["a"] } })).toEqual(["meta"]);
    });

    test("a datetime primitive compares by its own equals(): the same instant is unchanged, another is a change", () => {
        const loadedAt = Instant.fromEpochMilliseconds(1_000);

        expect(changedColumnsOf({ at: Instant.fromEpochMilliseconds(1_000) }, { at: loadedAt })).toEqual([]);
        expect(changedColumnsOf({ at: Instant.fromEpochMilliseconds(2_000) }, { at: loadedAt })).toEqual(["at"]);
    });

    // Regression: a Date was compared by identity, so a snapshot could
    // not hold a copy of one, and a date edited in place inside a document
    // was never seen as a change.
    test("a Date compares by the time it holds, as the cell, nested in a document or in an array inside one: another Date of that time is unchanged, another time is a change", () => {
        const snapshot = { at: new Date(1_000), schedule: scheduleOf(1_000, 1_000) };

        expect(changedColumnsOf({ at: new Date(1_000), schedule: scheduleOf(1_000, 1_000) }, snapshot)).toEqual([]);
        expect(changedColumnsOf({ at: new Date(2_000), schedule: scheduleOf(1_000, 1_000) }, snapshot)).toEqual(["at"]);
        expect(changedColumnsOf({ at: new Date(1_000), schedule: scheduleOf(2_000, 1_000) }, snapshot)).toEqual(["schedule"]);
        expect(changedColumnsOf({ at: new Date(1_000), schedule: scheduleOf(1_000, 2_000) }, snapshot)).toEqual(["schedule"]);
    });

    test("a Date never equals the ISO text JSON writes it as, nor a datetime primitive holding its time", () => {
        expect(changedColumnsOf({ schedule: { at: new Date(0) } }, { schedule: { at: "1970-01-01T00:00:00.000Z" } })).toEqual(["schedule"]);
        expect(changedColumnsOf({ at: new Date(0) }, { at: Instant.fromEpochMilliseconds(0) })).toEqual(["at"]);
    });

    test("a column holding SQL NULL now, or no longer, counts as a change", () => {
        expect(changedColumnsOf({ note: null }, { note: "kept" })).toEqual(["note"]);
        expect(changedColumnsOf({ note: "added" }, { note: null })).toEqual(["note"]);
    });

    test("a column only the snapshot holds counts as changed: the object no longer holds a column its row has", () => {
        expect(changedColumnsOf({ title: "Draft" }, { title: "Draft", body: "Gone from the object" })).toEqual(["body"]);
    });

    test("a column only the write shape holds counts as changed too", () => {
        expect(changedColumnsOf({ title: "Draft", body: "New" }, { title: "Draft" })).toEqual(["body"]);
    });

    test("a versioned table's version, absent from the write shape, is not a change: the mapping never returns it", () => {
        expect(changedColumnsOf({ reference: "R-1" }, { reference: "R-1", version: "4" }, VERSIONED)).toEqual([]);
    });

    test("a version the write shape holds is compared like any column, so a version changed by hand is named for the commit to refuse", () => {
        expect(changedColumnsOf({ reference: "R-1", version: "5" }, { reference: "R-1", version: "4" }, VERSIONED)).toEqual(["version"]);
        expect(changedColumnsOf({ reference: "R-1", version: "4" }, { reference: "R-1", version: "4" }, VERSIONED)).toEqual([]);
    });

    test("only the version is spared: another column the write shape lacks still counts on a versioned table", () => {
        expect(changedColumnsOf({ version: "4" }, { reference: "R-1", version: "4" }, VERSIONED)).toEqual(["reference"]);
    });
});
