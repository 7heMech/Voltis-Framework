import { describe, expect, test } from "bun:test";

import { PrimaryKeyMatcher } from "@voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { bytea } from "@voltis/modules/Database/Schema/Helpers/bytea";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

const arrayKeys = table("array_keys", { id: text().array().primaryKey() });
const compositeKeys = table("composite_array_keys", { tenant: text(), id: text().array() }, { primaryKey: ["tenant", "id"] });
const integerKeys = table("integer_array_keys", { id: bigint().array().primaryKey() });
const uuidKeys = table("uuid_array_keys", { id: uuid().array().primaryKey() });
const documentKeys = table("document_array_keys", { id: jsonb<DatabaseValue>().array().primaryKey() });
const objectKeys = table("object_keys", { id: jsonb<DatabaseValue>().primaryKey() });
const binaryKeys = table("binary_keys", { id: bytea().primaryKey() });
const dateKeys = table("date_keys", { id: timestamptz().primaryKey() });
const dateArrayKeys = table("date_array_keys", { id: timestamptz().array().primaryKey() });

const distinctCells: readonly (readonly [string, DatabaseValue, DatabaseValue])[] = [
    ["commas belong to their elements", ["a,b", "c"], ["a", "b,c"]],
    ["empty arrays have no element", [], [""]],
    ["null differs from an empty string", [null], [""]],
    ["null differs from its text", [null], ["null"]],
    ["nesting is part of the key", [["a", "b"]], ["a", "b"]],
    ["nested boundaries are retained", [["a,b", "c"]], [["a", "b,c"]]],
    ["array syntax in a scalar stays scalar", ["a"], '["array",[["string","a"]]]'],
    ["JSON numbers differ from strings", [1], ["1"]],
    ["JSON booleans differ from strings", [true], ["true"]],
    ["JSON object fields retain their values", [{ scope: "private" }], [{ scope: "public" }]],
    ["JSON object values retain their types", [{ scope: 1 }], [{ scope: "1" }]],
    ["bytes retain element boundaries", [new Uint8Array([1]), new Uint8Array([2])], [new Uint8Array([1, 2])]],
    ["large integers retain every digit", [9_007_199_254_740_992n], [9_007_199_254_740_993n]],
];

describe("PrimaryKeyMatcher array identities", () => {
    test.each(distinctCells)("%s, so a lookup cannot return a different held row", (_reason, first, second) => {
        const matcher = new PrimaryKeyMatcher(arrayKeys, "ArrayRepository");
        const compositeMatcher = new PrimaryKeyMatcher(compositeKeys, "CompositeRepository");

        expect(matcher.recordedKeyOf({ id: first }).normalised).not.toBe(matcher.recordedKeyOf({ id: second }).normalised);
        expect(compositeMatcher.recordedKeyOf({ tenant: "one", id: first }).normalised)
            .not.toBe(compositeMatcher.recordedKeyOf({ tenant: "one", id: second }).normalised);
    });

    test.each(distinctCells.slice(0, 6))("%s also keeps stored text-array keys separate during commit matching", (_reason, first, second) => {
        const matcher = new PrimaryKeyMatcher(arrayKeys, "ArrayRepository");

        expect(matcher.storedFormOf(matcher.recordedKeyOf({ id: first })))
            .not.toBe(matcher.storedFormOf(matcher.recordedKeyOf({ id: second })));
    });

    test("scalar numbers, bigints and their digit strings still identify the same row", () => {
        expect(PrimaryKeyMatcher.normaliseCell(5)).toBe(PrimaryKeyMatcher.normaliseCell("5"));
        expect(PrimaryKeyMatcher.normaliseCell(5n)).toBe(PrimaryKeyMatcher.normaliseCell("5"));
    });

    test("JSON key order does not create a second identity for the same document", () => {
        expect(PrimaryKeyMatcher.normaliseCell([{ a: 1, b: 2 }])).toBe(PrimaryKeyMatcher.normaliseCell([{ b: 2, a: 1 }]));
    });

    test.each([
        ["integer elements", integerKeys, ["+005", 9_007_199_254_740_993n, null], ["5", "9007199254740993", null]],
        ["UUID elements", uuidKeys, ["A0EEBC999C0B4EF8BB6D6BB9BD380A11"], ["a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"]],
    ] as const)("%s match RETURNING by their stored form, without treating a server spelling as a key change", (_reason, keyTable, input, stored) => {
        const matcher = new PrimaryKeyMatcher(keyTable, "ArrayRepository");
        const inputKey = matcher.recordedKeyOf({ id: input });
        const storedKey = matcher.recordedKeyOf({ id: stored });

        expect(matcher.storedFormOf(inputKey)).toBe(matcher.storedFormOf(storedKey));
        expect(matcher.changedKeyColumns({ id: stored }, inputKey)).toEqual([]);
    });

    test("replacing an array with a previously colliding key is refused as an identity change", () => {
        const matcher = new PrimaryKeyMatcher(arrayKeys, "ArrayRepository");

        expect(matcher.changedKeyColumns({ id: ["a", "b,c"] }, matcher.recordedKeyOf({ id: ["a,b", "c"] }))).toEqual(["id"]);
    });

    test.each([
        [[1], ["1"]],
        [[true], ["true"]],
        [[{ role: 1 }], [{ role: "1" }]],
    ] as const)("JSON array keys retain primitive types when matching RETURNING: %p differs from %p", (first, second) => {
        const matcher = new PrimaryKeyMatcher(documentKeys, "DocumentRepository");

        expect(matcher.storedFormOf(matcher.recordedKeyOf({ id: first })))
            .not.toBe(matcher.storedFormOf(matcher.recordedKeyOf({ id: second })));
    });
});

describe("PrimaryKeyMatcher recorded key snapshots", () => {
    test.each([
        ["an array element", () =>
        {
            const row = { id: ["owner"] };

            return { table: arrayKeys, row: row, mutate: () => { row.id[0] = "victim"; } };
        }],
        ["a nested array element", () =>
        {
            const nested = ["owner"];
            const row = { id: [nested] };

            return { table: arrayKeys, row: row, mutate: () => { nested[0] = "victim"; } };
        }],
        ["a document inside an array", () =>
        {
            const account = { name: "owner" };
            const row = { id: [{ account: account }] };

            return { table: documentKeys, row: row, mutate: () => { account.name = "victim"; } };
        }],
        ["a JSON document", () =>
        {
            const row = { id: { account: { name: "owner" } } };

            return { table: objectKeys, row: row, mutate: () => { row.id.account.name = "victim"; } };
        }],
        ["a byte array", () =>
        {
            const row = { id: new Uint8Array([1, 2]) };

            return { table: binaryKeys, row: row, mutate: () => { row.id[0] = 3; } };
        }],
        ["a Buffer's backing storage", () =>
        {
            const backing = Buffer.from([1, 2]);
            const row = { id: backing.subarray(0) };

            return { table: binaryKeys, row: row, mutate: () => { backing[0] = 3; } };
        }],
        ["a Date", () =>
        {
            const row = { id: new Date("2026-01-01T00:00:00.000Z") };

            return { table: dateKeys, row: row, mutate: () => { row.id.setUTCFullYear(2027); } };
        }],
        ["a Date nested inside an array", () =>
        {
            const date = new Date("2026-01-01T00:00:00.000Z");
            const row = { id: [date] };

            return { table: dateArrayKeys, row: row, mutate: () => { date.setUTCFullYear(2027); } };
        }],
    ] as const)("editing %s never changes the recorded key or bypasses the immutable-key check", (_description, createCase) => {
        const { table: keyTable, row, mutate } = createCase();
        const matcher = new PrimaryKeyMatcher(keyTable, "MutableKeyRepository");
        const key = matcher.requireStoredRowKey(row);
        const originalStoredForm = matcher.storedFormOf(key);

        mutate();

        expect(matcher.storedFormOf(key)).toBe(originalStoredForm);
        expect(matcher.changedKeyColumns(row, key)).toEqual(["id"]);
        expect(matcher.recordedKeyOf(key.cells).normalised).toBe(key.normalised);
    });

    test("replacing a caller's cell cannot rewrite a recorded lookup key", () => {
        const matcher = new PrimaryKeyMatcher(arrayKeys, "ArrayRepository");
        const cells = { id: ["owner"] };
        const key = matcher.recordedKeyOf(cells);

        cells.id = ["victim"];

        expect(key.cells["id"]).toEqual(["owner"]);
        expect(matcher.recordedKeyOf(key.cells).normalised).toBe(key.normalised);
    });

    test("every mutable cell of a composite key is independent of the loaded row", () => {
        const matcher = new PrimaryKeyMatcher(compositeKeys, "CompositeRepository");
        const row = { tenant: "one", id: ["owner"] };
        const key = matcher.requireStoredRowKey(row);

        row.id[0] = "victim";

        expect(key.cells).toEqual({ tenant: "one", id: ["owner"] });
        expect(matcher.changedKeyColumns(row, key)).toEqual(["id"]);
    });
});
