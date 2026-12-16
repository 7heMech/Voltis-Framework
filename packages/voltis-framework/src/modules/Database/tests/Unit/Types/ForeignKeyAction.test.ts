import { describe, expect, test } from "bun:test";

import { ForeignKeyAction } from "#voltis/modules/Database/Types/ForeignKeyAction";

/**
 * What a foreign key does when the row it references is deleted or
 * has its key updated. The members carry Postgres's own referential
 * action words in lower case, and `references()` — on a column and on
 * a table-level `foreignKey(...)` — accepts exactly this set, so a
 * respelling of any member is a change to userland declarations and
 * to the vocabulary every `references()` refusal names, not an
 * internal detail.
 */

describe("ForeignKeyAction", () => {
    describe("as-const shape", () => {
        test("the five actions carry Postgres's referential action words in lower case", () => {
            expect(ForeignKeyAction.Cascade).toBe("cascade");
            expect(ForeignKeyAction.Restrict).toBe("restrict");
            expect(ForeignKeyAction.SetNull).toBe("set null");
            expect(ForeignKeyAction.SetDefault).toBe("set default");
            expect(ForeignKeyAction.NoAction).toBe("no action");
        });

        test("the surface is locked at exactly the five actions Postgres offers", () => {
            expect(Object.keys(ForeignKeyAction).sort()).toEqual(["Cascade", "NoAction", "Restrict", "SetDefault", "SetNull"]);
        });
    });

    describe("derived-union runtime values", () => {
        test("the reference and the bare literal narrow to the same union", () => {
            const fromConst: ForeignKeyAction = ForeignKeyAction.SetNull;
            const fromLiteral: ForeignKeyAction = "set null";

            expect(fromConst).toBe(fromLiteral);
        });
    });
});
