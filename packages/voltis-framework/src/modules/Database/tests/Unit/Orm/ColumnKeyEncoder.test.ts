import { describe, expect, test } from "bun:test";

import { ColumnKeyEncoder } from "@voltis/modules/Database/Orm/Internal/ColumnKeyEncoder";

describe("column key encoding respects SQL equality", () => {
    test("integer coercion never spreads into JSON primitives or text spelling", () => {
        expect(ColumnKeyEncoder.normalise("01", "int8")).toBe(ColumnKeyEncoder.normalise(1, "int8"));
        expect(ColumnKeyEncoder.normalise("01", "text")).not.toBe(ColumnKeyEncoder.normalise("1", "text"));
        expect(ColumnKeyEncoder.normalise("1", "jsonb")).not.toBe(ColumnKeyEncoder.normalise(1, "jsonb"));
        expect(ColumnKeyEncoder.normalise("true", "jsonb")).not.toBe(ColumnKeyEncoder.normalise(true, "jsonb"));
    });

    test("SQL arrays use their element type while JSON arrays retain primitive types", () => {
        expect(ColumnKeyEncoder.normalise(["01", 2n], "int8[]")).toBe(ColumnKeyEncoder.normalise([1, "2"], "int8[]"));
        expect(ColumnKeyEncoder.normalise(["1"], "jsonb")).not.toBe(ColumnKeyEncoder.normalise([1], "jsonb"));
        expect(ColumnKeyEncoder.normalise(["1"], "jsonb[]")).not.toBe(ColumnKeyEncoder.normalise([1], "jsonb[]"));
    });

    test.each([
        ["\\x 31\tAB\n", [0x31, 0xab]],
        ["\\377\\000", [255, 0]],
        ["a\\134b", [97, 92, 98]],
    ] as const)("bytea spelling %p names the same stored bytes", (spelling, bytes) => {
        expect(ColumnKeyEncoder.normalise(spelling, "bytea")).toBe(ColumnKeyEncoder.normalise(new Uint8Array(bytes), "bytea"));
    });

    test.each(["\\x3 1", "\\x31\v", "\\x31\u00a0", "\\x31z", "\\40", "\\400", "\\٣١١"])("unrecognised bytea spelling %p cannot alias a held binary key", (spelling) => {
        expect(ColumnKeyEncoder.normalise(spelling, "bytea")).not.toBe(ColumnKeyEncoder.normalise(new Uint8Array([0x31]), "bytea"));
    });

    test("JSON objects retain nested primitive types but disregard property order", () => {
        const numeric = { tenant: "one", value: 1 };
        const textual = { value: "1", tenant: "one" };

        expect(ColumnKeyEncoder.normalise(numeric, "jsonb")).not.toBe(ColumnKeyEncoder.normalise(textual, "jsonb"));
        expect(ColumnKeyEncoder.normalise(numeric, "jsonb")).toBe(ColumnKeyEncoder.normalise({ value: 1, tenant: "one" }, "jsonb"));
    });
});
