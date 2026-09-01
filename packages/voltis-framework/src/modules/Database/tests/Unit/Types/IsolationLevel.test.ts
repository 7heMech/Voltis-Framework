import { describe, expect, test } from "bun:test";

import { IsolationLevel } from "@voltis/modules/Database/Types/IsolationLevel";

describe("IsolationLevel", () => {
    describe("as-const shape", () => {
        test("every isolation level has a member whose value IS the Postgres keyword text", () => {
            // The dialect splices these values into `begin isolation
            // level …` verbatim — the union being the keyword text is
            // what keeps the one unbindable statement free of any
            // mapping layer.
            expect(IsolationLevel.ReadCommitted).toBe("read committed");
            expect(IsolationLevel.RepeatableRead).toBe("repeatable read");
            expect(IsolationLevel.Serializable).toBe("serializable");
        });

        test("the surface is locked to the honest Postgres set — READ UNCOMMITTED is deliberately absent", () => {
            // Postgres accepts the READ UNCOMMITTED phrase but silently
            // runs READ COMMITTED; an option that lies about its
            // semantics has no member here, and widening this union is
            // a deliberate change, never an accidental one.
            expect(Object.keys(IsolationLevel).sort()).toEqual(["ReadCommitted", "RepeatableRead", "Serializable"]);
        });

        test("Object.values enumerates the levels weakest first — the order option-validation messages list them in", () => {
            expect(Object.values(IsolationLevel)).toEqual(["read committed", "repeatable read", "serializable"]);
        });
    });

    describe("derived-union runtime values", () => {
        test("the enum-style reference and the bare string literal narrow to the same union and compare equal", () => {
            const fromConst: IsolationLevel = IsolationLevel.Serializable;
            const fromLiteral: IsolationLevel = "serializable";

            expect(fromConst).toBe(fromLiteral);
        });
    });
});
