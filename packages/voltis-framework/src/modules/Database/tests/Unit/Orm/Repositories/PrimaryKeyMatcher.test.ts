import { describe, expect, test } from "bun:test";

import { DecodedServerText } from "#voltis/modules/Database/Drivers/DecodedServerText";
import { PrimaryKeyMatcher } from "#voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import { bytea } from "#voltis/modules/Database/Schema/Helpers/bytea";
import { date } from "#voltis/modules/Database/Schema/Helpers/date";
import { enumType } from "#voltis/modules/Database/Schema/Helpers/enumType";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";

const arrayKeys = table("array_keys", { id: text().array().primaryKey() });
const compositeKeys = table("composite_array_keys", { tenant: text(), id: text().array() }, { primaryKey: ["tenant", "id"] });
const integerKeys = table("integer_array_keys", { id: bigint().array().primaryKey() });
const uuidKeys = table("uuid_array_keys", { id: uuid().array().primaryKey() });
const documentKeys = table("document_array_keys", { id: jsonb<DatabaseValue>().array().primaryKey() });
const objectKeys = table("object_keys", { id: jsonb<DatabaseValue>().primaryKey() });
const binaryKeys = table("binary_keys", { id: bytea().primaryKey() });
const scalarIntegerKeys = table("integer_keys", { id: bigint().primaryKey() });
const scalarUuidKeys = table("uuid_keys", { id: uuid().primaryKey() });

describe("primary-key equality follows the column's SQL type", () => {
    test.each([
        ["a JSON number and string", objectKeys, 1, "1"],
        ["a JSON boolean and string", objectKeys, true, "true"],
        ["bytes and their hexadecimal display as bytea input", binaryKeys, new Uint8Array([0x31]), "31"],
        ["JSON array elements", documentKeys, [1], ["1"]],
    ] as const)("%s cannot share an identity, a returned-key match or an immutable-key comparison", (_reason, keyTable, first, second) => {
        const matcher = new PrimaryKeyMatcher(keyTable, "ScalarRepository");
        const firstKey = matcher.recordedKeyOf({ id: first });
        const secondKey = matcher.recordedKeyOf({ id: second });

        expect(firstKey.normalised).not.toBe(secondKey.normalised);
        expect(matcher.storedFormOf(firstKey)).not.toBe(matcher.storedFormOf(secondKey));
        expect(matcher.changedKeyColumns({ id: second }, firstKey)).toEqual(["id"]);
    });

    test.each([
        ["integer spellings", scalarIntegerKeys, "+005", 5],
        ["integer bigint input", scalarIntegerKeys, 5n, "5"],
        ["UUID spellings", scalarUuidKeys, "A0EEBC999C0B4EF8BB6D6BB9BD380A11", "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"],
        ["binary views", binaryKeys, Buffer.from([0x31]), new Uint8Array([0x31])],
        ["hexadecimal bytea input", binaryKeys, "\\x31", new Uint8Array([0x31])],
        ["escape bytea input", binaryKeys, "\\061", new Uint8Array([0x31])],
        ["literal bytea input", binaryKeys, "31", new Uint8Array([0x33, 0x31])],
        ["UTF-8 bytea input", binaryKeys, "é🙂", new Uint8Array(Buffer.from("é🙂", "utf8"))],
        ["escaped backslashes", binaryKeys, "\\\\", new Uint8Array([0x5c])],
        ["zero bytes", binaryKeys, "\\000", new Uint8Array([0])],
        ["empty bytea input", binaryKeys, "", new Uint8Array()],
        ["integer array spellings", integerKeys, ["+005", 9_007_199_254_740_993n, null], ["5", "9007199254740993", null]],
    ] as const)("%s preserve one identity through lookup and commit matching", (_reason, keyTable, input, stored) => {
        const matcher = new PrimaryKeyMatcher(keyTable, "ScalarRepository");
        const inputKey = matcher.recordedKeyOf({ id: input });
        const storedKey = matcher.recordedKeyOf({ id: stored });

        expect(inputKey.normalised).toBe(storedKey.normalised);
        expect(matcher.storedFormOf(inputKey)).toBe(matcher.storedFormOf(storedKey));
        expect(matcher.changedKeyColumns({ id: stored }, inputKey)).toEqual([]);
    });

    test.each(["\\x3", "\\xzz", "\\400", "\\9", "\\", "\u0000", "\ud800"])("unrecognised bytea spelling %p cannot become a cached byte value", (input) => {
        const matcher = new PrimaryKeyMatcher(binaryKeys, "BinaryRepository");

        expect(matcher.recordedKeyOf({ id: input }).normalised)
            .not.toBe(matcher.recordedKeyOf({ id: new Uint8Array(Buffer.from(input, "utf8")) }).normalised);
    });
});

const distinctCells: readonly (readonly [string, DatabaseValue, DatabaseValue])[] = [
    ["commas belong to their elements", ["a,b", "c"], ["a", "b,c"]],
    ["empty arrays have no element", [], [""]],
    ["null differs from an empty string", [null], [""]],
    ["null differs from its text", [null], ["null"]],
    ["nesting is part of the key", [["a", "b"]], ["a", "b"]],
    ["nested boundaries are retained", [["a,b", "c"]], [["a", "b,c"]]],
    ["array syntax in a scalar stays scalar", ["a"], '["array",[["string","a"]]]'],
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
        const matcher = new PrimaryKeyMatcher(scalarIntegerKeys, "IntegerRepository");

        expect(matcher.recordedKeyOf({ id: 5 }).normalised).toBe(matcher.recordedKeyOf({ id: "5" }).normalised);
        expect(matcher.recordedKeyOf({ id: 5n }).normalised).toBe(matcher.recordedKeyOf({ id: "5" }).normalised);
    });

    test("JSON key order does not create a second identity for the same document", () => {
        const matcher = new PrimaryKeyMatcher(objectKeys, "DocumentRepository");

        expect(matcher.recordedKeyOf({ id: [{ a: 1, b: 2 }] }).normalised)
            .toBe(matcher.recordedKeyOf({ id: [{ b: 2, a: 1 }] }).normalised);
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
        [[{ scope: "private" }], [{ scope: "public" }]],
    ] as const)("JSON array keys retain primitive types when matching RETURNING: %p differs from %p", (first, second) => {
        const matcher = new PrimaryKeyMatcher(documentKeys, "DocumentRepository");

        expect(matcher.recordedKeyOf({ id: first }).normalised).not.toBe(matcher.recordedKeyOf({ id: second }).normalised);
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
        ["a Date inside a JSON document", () =>
        {
            const date = new Date("2026-01-01T00:00:00.000Z");
            const row = { id: { at: date } };

            return { table: objectKeys, row: row, mutate: () => { date.setUTCFullYear(2027); } };
        }],
        ["a Date inside a document of a JSON array", () =>
        {
            const date = new Date("2026-01-01T00:00:00.000Z");
            const row = { id: [{ at: date }] };

            return { table: documentKeys, row: row, mutate: () => { date.setUTCFullYear(2027); } };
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

describe("a stored array key with explicit bounds stays a key of its own", () => {
    // What a read decodes from the server's '[0:0]={owner}': the
    // elements of '{owner}', with the server's text kept beside them.
    function boundedArray(elements: DatabaseValue[], serverText: string): DatabaseValue[]
    {
        DecodedServerText.record(elements, serverText);

        return elements;
    }

    test("the key binds and is identified by the server's text, while the object is compared by its elements", () => {
        const matcher = new PrimaryKeyMatcher(arrayKeys, "ArrayRepository");
        const key = matcher.requireStoredRowKey({ id: boundedArray(["owner"], "[0:0]={owner}") });
        const plainKey = matcher.requireStoredRowKey({ id: ["owner"] });

        expect(key.cells).toEqual({ id: "[0:0]={owner}" });
        expect(key.heldCells).toEqual({ id: ["owner"] });
        expect(key.normalised).not.toBe(plainKey.normalised);
        expect(matcher.storedFormOf(key)).toBe(key.normalised);
        expect(matcher.storedFormOf(key)).not.toBe(matcher.storedFormOf(plainKey));
    });

    test("readStoredKey() reads the bounds and readKey() does not, so an object's elements never name the stored row", () => {
        const matcher = new PrimaryKeyMatcher(arrayKeys, "ArrayRepository");
        const row = { id: boundedArray(["owner"], "[0:0]={owner}") };

        expect(matcher.readStoredKey(row)?.cells).toEqual({ id: "[0:0]={owner}" });
        expect(matcher.readKey(row)?.cells).toEqual({ id: ["owner"] });
        expect(matcher.readStoredKey({ id: null })).toBe(null);
    });

    test("a finder's argument is its elements, even an array a read decoded with bounds", () => {
        const matcher = new PrimaryKeyMatcher(arrayKeys, "ArrayRepository");
        const argumentKey = matcher.recordedKeyOf({ id: boundedArray(["owner"], "[0:0]={owner}") });

        expect(argumentKey.cells).toEqual({ id: ["owner"] });
        expect(argumentKey.normalised).toBe(matcher.recordedKeyOf({ id: ["owner"] }).normalised);
    });

    test("the server's text as a key argument meets the stored key, as the server reads it as that array", () => {
        const matcher = new PrimaryKeyMatcher(arrayKeys, "ArrayRepository");
        const key = matcher.requireStoredRowKey({ id: boundedArray(["owner"], "[0:0]={owner}") });

        expect(matcher.recordedKeyOf({ id: "[0:0]={owner}" }).normalised).toBe(key.normalised);
    });

    test("an object still holding the elements has no changed key column; editing them, or emptying the cell, does", () => {
        const matcher = new PrimaryKeyMatcher(arrayKeys, "ArrayRepository");
        const key = matcher.requireStoredRowKey({ id: boundedArray(["owner"], "[0:0]={owner}") });

        expect(matcher.changedKeyColumns({ id: ["owner"] }, key)).toEqual([]);
        expect(matcher.changedKeyColumns({ id: ["victim"] }, key)).toEqual(["id"]);
        expect(matcher.changedKeyColumns({ id: null }, key)).toEqual(["id"]);
    });

    test("multidimensional bounds and an array inside a composite key keep their text, beside the scalar cells", () => {
        const matcher = new PrimaryKeyMatcher(compositeKeys, "CompositeRepository");
        const key = matcher.requireStoredRowKey({ tenant: "one", id: boundedArray([["a", "b"]], "[0:0][1:2]={{a,b}}") });

        expect(key.cells).toEqual({ tenant: "one", id: "[0:0][1:2]={{a,b}}" });
        expect(key.heldCells).toEqual({ tenant: "one", id: [["a", "b"]] });
        expect(key.normalised).not.toBe(matcher.requireStoredRowKey({ tenant: "one", id: [["a", "b"]] }).normalised);
    });
});

describe("a stored JSON key the decoder stripped a key from stays a key of its own", () => {
    const pollutedText = '{"scope": "safe", "__proto__": {"role": "admin"}}';

    // What a read decodes from the server's pollutedText: the document
    // without its `__proto__` key, with the server's text kept beside it.
    function strippedDocument(): DatabaseValue
    {
        const decodedDocument = { scope: "safe" };

        DecodedServerText.record(decodedDocument, pollutedText);

        return decodedDocument;
    }

    test("the key binds and is identified by the document as stored, while the object is compared as it was handed out", () => {
        const matcher = new PrimaryKeyMatcher(objectKeys, "DocumentRepository");
        const key = matcher.requireStoredRowKey({ id: strippedDocument() });
        const plainKey = matcher.requireStoredRowKey({ id: { scope: "safe" } });

        expect(Object.hasOwn(key.cells["id"] as object, "__proto__")).toBe(true);
        expect(JSON.stringify(key.cells["id"])).toBe(JSON.stringify(JSON.parse(pollutedText)));
        expect(key.heldCells).toEqual({ id: { scope: "safe" } });
        expect(Object.hasOwn(key.heldCells["id"] as object, "__proto__")).toBe(false);
        expect(key.normalised).not.toBe(plainKey.normalised);
        expect(matcher.changedKeyColumns({ id: { scope: "safe" } }, key)).toEqual([]);
        expect(matcher.changedKeyColumns({ id: { scope: "other" } }, key)).toEqual(["id"]);
    });

    test("the application's own document holding the key meets the stored key, as an INSERT's returned key must", () => {
        const matcher = new PrimaryKeyMatcher(objectKeys, "DocumentRepository");
        const storedKey = matcher.requireStoredRowKey({ id: strippedDocument() });
        const heldKey = matcher.recordedKeyOf({ id: JSON.parse(pollutedText) as DatabaseValue });

        expect(matcher.storedFormOf(heldKey)).toBe(matcher.storedFormOf(storedKey));
    });

    test("each read parses the document afresh, so no key shares an object with another", () => {
        const matcher = new PrimaryKeyMatcher(objectKeys, "DocumentRepository");
        const row = { id: strippedDocument() };

        expect(matcher.requireStoredRowKey(row).cells["id"]).not.toBe(matcher.requireStoredRowKey(row).cells["id"]);
    });
});

describe("a stored JSON key holding a number a JavaScript number cannot hold stays a key of its own", () => {
    const preciseText = '{"n": 12345678901234567890}';

    test("the key binds the number as stored and is told apart from the key it decodes to", () => {
        const matcher = new PrimaryKeyMatcher(objectKeys, "NumberRepository");
        const decodedDocument = { n: 12345678901234567000 };

        DecodedServerText.record(decodedDocument, preciseText);

        const key = matcher.requireStoredRowKey({ id: decodedDocument });
        const roundedKey = matcher.requireStoredRowKey({ id: { n: 12345678901234567000 } });

        expect(JSON.stringify(key.cells["id"])).toBe('{"n":12345678901234567890}');
        expect(key.heldCells).toEqual({ id: { n: 12345678901234567000 } });
        expect(key.normalised).not.toBe(roundedKey.normalised);
        expect(matcher.changedKeyColumns({ id: { n: 12345678901234567000 } }, key)).toEqual([]);
    });
});

describe("date and enum keys", () => {
    const dayKeys = table("day_keys", { day: date().primaryKey() });
    const statusKeys = table("status_keys", { status: enumType("key_status", ["active", "Active"]).primaryKey() });

    test("each date is a key of its own, and two equal dates are one key", () => {
        const matcher = new PrimaryKeyMatcher(dayKeys, "DayRepository");

        expect(matcher.recordedKeyOf({ day: LocalDate.of(2026, 1, 1) }).normalised).toBe(matcher.recordedKeyOf({ day: LocalDate.of(2026, 1, 1) }).normalised);
        expect(matcher.recordedKeyOf({ day: LocalDate.of(2026, 1, 1) }).normalised).not.toBe(matcher.recordedKeyOf({ day: LocalDate.of(2026, 1, 2) }).normalised);
        expect(matcher.changedKeyColumns({ day: LocalDate.of(2026, 1, 1) }, matcher.requireStoredRowKey({ day: LocalDate.of(2026, 1, 1) }))).toEqual([]);
        expect(matcher.changedKeyColumns({ day: LocalDate.of(2026, 1, 2) }, matcher.requireStoredRowKey({ day: LocalDate.of(2026, 1, 1) }))).toEqual(["day"]);
    });

    test("each enum label is a key of its own, case included", () => {
        const matcher = new PrimaryKeyMatcher(statusKeys, "StatusRepository");

        expect(matcher.recordedKeyOf({ status: "active" }).normalised).not.toBe(matcher.recordedKeyOf({ status: "Active" }).normalised);
        expect(matcher.recordedKeyOf({ status: "Active" }).normalised).toBe(matcher.requireStoredRowKey({ status: "Active" }).normalised);
    });
});

