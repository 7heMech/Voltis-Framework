import { describe, expect, test } from "bun:test";

import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";

describe("ConnectionSide", () => {
    describe("as-const shape", () => {
        test("the two sides carry their routing-vocabulary literals", () => {
            expect(ConnectionSide.Read).toBe("read");
            expect(ConnectionSide.Write).toBe("write");
        });

        test("the surface is locked at exactly two sides — every pool, pin and error renders one of them", () => {
            // These literals appear inside error messages
            // (`'primary' (read)`) and log fields; a third member or a
            // respelling changes user-visible output everywhere.
            expect(Object.keys(ConnectionSide).sort()).toEqual(["Read", "Write"]);
        });
    });

    describe("derived-union runtime values", () => {
        test("the enum-style reference and the bare string literal narrow to the same union and compare equal", () => {
            const fromConst: ConnectionSide = ConnectionSide.Read;
            const fromLiteral: ConnectionSide = "read";

            expect(fromConst).toBe(fromLiteral);
        });
    });
});
