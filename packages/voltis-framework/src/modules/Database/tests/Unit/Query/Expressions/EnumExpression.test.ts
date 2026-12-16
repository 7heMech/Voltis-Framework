import { describe, expect, test } from "bun:test";

import { enumType } from "#voltis/modules/Database/Schema/Helpers/enumType";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";

/**
 * An enum is a TYPE of its own, not text — so every value compared
 * against one carries the enum's cast. Without it the server compares
 * the column against `unknown` and, for a list, cannot resolve the
 * operator at all.
 */

const qualified = table("qualified", { role: enumType("app.role", ["admin", "member"]) });

describe("EnumExpression", () => {
    describe("the cast a comparand carries", () => {
        test("a single value is cast to the declared type, marked user-defined", () => {
            expect(users.plan.eq("free").node).toMatchObject({
                right: {
                    kind: "bind",
                    value: "free",
                    castTo: { kind: "sql_type", typeName: "plan", schemaName: null, isUserDefined: true, isArray: false },
                },
            });
        });

        test("a schema-qualified enum carries both halves of its name", () => {
            expect(qualified.role.eq("admin").node).toMatchObject({
                right: { castTo: { typeName: "role", schemaName: "app", isUserDefined: true } },
            });
        });

        test("a LIST binds as one array cast to the enum's array type", () => {
            expect(users.plan.in(["free", "pro"]).node).toMatchObject({
                list: {
                    kind: "bind",
                    value: ["free", "pro"],
                    castTo: { typeName: "plan", isUserDefined: true, isArray: true },
                },
            });
        });

        test("notIn() carries the same array cast", () => {
            expect(users.plan.notIn(["free"]).node).toMatchObject({ negated: true, list: { castTo: { isArray: true } } });
        });
    });

    describe("the type identity the column carries", () => {
        test("is parsed once at declaration and read from the column reference", () => {
            expect((users.plan as never as { readonly enumType: unknown }).enumType).toEqual({ typeName: "plan", schemaName: null });
            expect((qualified.role as never as { readonly enumType: unknown }).enumType).toEqual({ typeName: "role", schemaName: "app" });
        });
    });

    describe("ordering", () => {
        test("an enum orders by its DECLARATION order, so asc() needs no special shape", () => {
            expect(users.plan.asc().node).toMatchObject({ direction: "asc", temporalKind: null });
        });
    });
});
