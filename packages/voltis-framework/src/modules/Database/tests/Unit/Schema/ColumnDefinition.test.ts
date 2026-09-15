import { describe, expect, test } from "bun:test";

import { BooleanColumnDefinition } from "@voltis/modules/Database/Schema/Columns/BooleanColumnDefinition";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { bigserial } from "@voltis/modules/Database/Schema/Helpers/bigserial";
import { boolean } from "@voltis/modules/Database/Schema/Helpers/boolean";
import { bytea } from "@voltis/modules/Database/Schema/Helpers/bytea";
import { citext } from "@voltis/modules/Database/Schema/Helpers/citext";
import { date } from "@voltis/modules/Database/Schema/Helpers/date";
import { doublePrecision } from "@voltis/modules/Database/Schema/Helpers/doublePrecision";
import { enumType } from "@voltis/modules/Database/Schema/Helpers/enumType";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { json } from "@voltis/modules/Database/Schema/Helpers/json";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { now } from "@voltis/modules/Database/Query/Helpers/now";
import { numeric } from "@voltis/modules/Database/Schema/Helpers/numeric";
import { real } from "@voltis/modules/Database/Schema/Helpers/real";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { smallint } from "@voltis/modules/Database/Schema/Helpers/smallint";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { time } from "@voltis/modules/Database/Schema/Helpers/time";
import { timestamp } from "@voltis/modules/Database/Schema/Helpers/timestamp";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import { tsvector } from "@voltis/modules/Database/Schema/Helpers/tsvector";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { varchar } from "@voltis/modules/Database/Schema/Helpers/varchar";
import { vector } from "@voltis/modules/Database/Schema/Helpers/vector";
import { teams } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/**
 * A column declaration is immutable: every modifier clones and returns
 * the clone, so a declaration shared between tables can never be
 * mutated by one of them. The `.array()` allow-list is here too — it
 * refuses the element types whose ARRAY would arrive as something
 * other than the type the declaration promises.
 */

type AnyColumnDefinition = ColumnDefinition<ColumnState, ColumnFamily, string>;

function captureSchemaDefinitionError(work: () => unknown): SchemaDefinitionError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(SchemaDefinitionError);

        return thrown as SchemaDefinitionError;
    }

    throw new Error("expected the declaration to throw SchemaDefinitionError, but it returned");
}

describe("ColumnDefinition", () => {
    describe("every modifier clones — the receiver is never mutated", () => {
        test.each([
            ["nullable", (definition: AnyColumnDefinition): AnyColumnDefinition => definition.nullable()],
            ["default", (definition: AnyColumnDefinition): AnyColumnDefinition => definition.default("x" as never)],
            ["primaryKey", (definition: AnyColumnDefinition): AnyColumnDefinition => definition.primaryKey()],
            ["references", (definition: AnyColumnDefinition): AnyColumnDefinition => definition.references(() => teams.id)],
        ])("%s() returns a NEW declaration", (_modifierName, applyModifier) => {
            const base = text();
            const modified = applyModifier(base);

            expect(modified).not.toBe(base);
        });

        test("a boolean declaration clones into its own class under a modifier, keeping its family and SQL type", () => {
            const modified = boolean().nullable().default(true);

            expect(modified).toBeInstanceOf(BooleanColumnDefinition);
            expect(modified.family).toBe(ColumnFamily.Boolean);
            expect(modified.sqlType).toBe("boolean");
            expect(modified.isNullable).toBe(true);
        });

        test("the original's fields are unchanged after each modifier runs over it", () => {
            const base = text("email_address");

            base.nullable();
            base.default("nobody@example.com");
            base.primaryKey();
            base.references(() => teams.id);

            expect(base.isNullable).toBe(false);
            expect(base.defaultValue).toBeNull();
            expect(base.isPrimary).toBe(false);
            expect(base.referencedColumn).toBeNull();
        });

        test("a clone carries the column-name override forward through every modifier", () => {
            expect(text("legacy").nullable().columnName).toBe("legacy");
            expect(text("legacy").default("x").columnName).toBe("legacy");
            expect(text("legacy").primaryKey().columnName).toBe("legacy");
            expect(text("legacy").references(() => teams.id).columnName).toBe("legacy");
        });

        test("a declaration with no override records null, so the table's naming rule decides", () => {
            expect(text().columnName).toBeNull();
        });
    });

    describe("default()", () => {
        test("a plain value is recorded as a value default — never applied client-side", () => {
            expect(integer().default(5).defaultValue).toEqual({ kind: "value", value: 5 });
        });

        test("an expression default is recorded as its node, so the database evaluates it per row", () => {
            expect(timestamptz().default(now()).defaultValue).toEqual({
                kind: "expression",
                expression: { kind: "function", name: "now", arguments: [] },
            });
        });

        test("null is a legal default value and is recorded as one", () => {
            expect(integer().nullable().default(null as never).defaultValue).toEqual({ kind: "value", value: null });
        });
    });

    describe("primaryKey() and references()", () => {
        test("primaryKey() implies not-null, and overrides a nullable() chained before it", () => {
            expect(integer().primaryKey().isNullable).toBe(false);
            expect(integer().nullable().primaryKey().isNullable).toBe(false);
        });

        test("Regression: nullable() chained AFTER primaryKey() is refused at declaration — it used to re-widen the key to nullable", () => {
            expect(() => (integer().primaryKey() as unknown as { nullable(): unknown }).nullable()).toThrow(SchemaDefinitionError);
            expect(() => (serial().primaryKey() as unknown as { nullable(): unknown }).nullable())
                .toThrow("a primary key column cannot be nullable — primaryKey() implies not-null, so drop the nullable() modifier");
        });

        test("references() stores the thunk UNCALLED, so mutually referencing tables declare cleanly", () => {
            let thunkCalls = 0;
            const target = (): { readonly $table: string; readonly $column: string } => {
                thunkCalls += 1;

                return teams.id;
            };

            const declaration = integer().references(target);

            expect(declaration.referencedColumn).toBe(target);
            expect(thunkCalls).toBe(0);
        });
    });

    describe("the declared decode is an int8 affair", () => {
        test("bigint() and bigserial() accept both decodes", () => {
            expect(bigint().asNumber().declaredDecode).toBe(DeclaredDecode.Number);
            expect(bigint().asBigInt().declaredDecode).toBe(DeclaredDecode.BigInt);
            expect(bigserial().asNumber().declaredDecode).toBe(DeclaredDecode.Number);
        });

        test("an undeclared decode is None, never absent", () => {
            expect(integer().declaredDecode).toBe(DeclaredDecode.None);
        });

        test("the vector family carries its decode from the declaration itself, not from a modifier", () => {
            expect(vector(3).declaredDecode).toBe(DeclaredDecode.Vector);
        });
    });

    describe("array()", () => {
        test("lifts the element into the array family, with the element's SQL type plus []", () => {
            const declaration = integer().array();

            expect(declaration.family).toBe(ColumnFamily.Array);
            expect(declaration.sqlType).toBe("int4[]");
            expect(declaration.elementDefinition.sqlType).toBe("int4");
        });

        test("the array declaration starts fresh: not nullable, no default, no key", () => {
            const declaration = integer().array();

            expect(declaration.isNullable).toBe(false);
            expect(declaration.defaultValue).toBeNull();
            expect(declaration.isPrimary).toBe(false);
        });

        test("nullability and defaults are declared on the ARRAY, and apply to the array cell", () => {
            expect(integer().array().nullable().isNullable).toBe(true);
        });

        test("Regression: the element's column-name override travels onto the array declaration", () => {
            // Losing it silently renamed the column to its property
            // name, so every statement over the table named a column
            // the database does not have.
            expect(integer("legacy_ids").array().columnName).toBe("legacy_ids");
        });

        test.each([
            ["boolean", (): AnyColumnDefinition => boolean().array()],
            ["smallint", (): AnyColumnDefinition => smallint().array()],
            ["integer", (): AnyColumnDefinition => integer().array()],
            ["bigint", (): AnyColumnDefinition => bigint().array()],
            ["real", (): AnyColumnDefinition => real().array()],
            ["doublePrecision", (): AnyColumnDefinition => doublePrecision().array()],
            ["text", (): AnyColumnDefinition => text().array()],
            ["varchar", (): AnyColumnDefinition => varchar().array()],
            ["uuid", (): AnyColumnDefinition => uuid().array()],
            ["bytea", (): AnyColumnDefinition => bytea().array()],
            ["json", (): AnyColumnDefinition => json().array()],
            ["jsonb", (): AnyColumnDefinition => jsonb().array()],
            ["date", (): AnyColumnDefinition => date().array()],
            ["time", (): AnyColumnDefinition => time().array()],
            ["timestamp", (): AnyColumnDefinition => timestamp().array()],
            ["timestamptz", (): AnyColumnDefinition => timestamptz().array()],
        ])("an array of %s is allowed — the driver parses that array type", (_elementName, buildArray) => {
            expect(buildArray().family).toBe(ColumnFamily.Array);
        });

        test.each([
            ["numeric", "numeric", (): unknown => numeric().array()],
            ["citext", "citext", (): unknown => citext().array()],
            ["an enum", "role", (): unknown => enumType("role", ["admin"]).array()],
            ["a vector", "vector", (): unknown => vector(3).array()],
            ["tsvector", "tsvector", (): unknown => tsvector().array()],
            ["serial", "serial", (): unknown => serial().array()],
        ])("an array of %s is refused — its cells would not read back as the declared type", (_label, sqlType, buildArray) => {
            const error = captureSchemaDefinitionError(buildArray);

            expect(error.message).toContain(`an array of '${sqlType}' would not read back as the type it declares`);
            expect(error.message).toContain("the driver parses the built-in array types only");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("the enum refusal names the working stand-in, so the fix is in the message", () => {
            const error = captureSchemaDefinitionError(() => enumType("role", ["admin"]).array());

            expect(error.message).toContain("text().oneOf([...])");
        });

        test.each([
            ["asNumber", DeclaredDecode.Number, (): unknown => bigint().asNumber().array()],
            ["asBigInt", DeclaredDecode.BigInt, (): unknown => bigint().asBigInt().array()],
        ])("an element carrying the %s decode is refused — a declared decode converts one cell, not each element", (_label, decode, buildArray) => {
            const error = captureSchemaDefinitionError(buildArray);

            expect(error.message).toContain(`an array element cannot carry the '${decode}' decode`);
        });

        test("a plain bigint element is allowed — its cells arrive as exact strings, which is what the type says", () => {
            expect(bigint().array().sqlType).toBe("int8[]");
        });
    });
});
