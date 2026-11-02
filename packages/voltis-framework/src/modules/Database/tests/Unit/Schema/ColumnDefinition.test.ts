import { describe, expect, test } from "bun:test";

import { BigintColumnDefinition } from "@voltis/modules/Database/Schema/Columns/BigintColumnDefinition";
import { BooleanColumnDefinition } from "@voltis/modules/Database/Schema/Columns/BooleanColumnDefinition";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { EncryptedColumnDefinition } from "@voltis/modules/Database/Schema/Columns/EncryptedColumnDefinition";
import { NumericColumnDefinition } from "@voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import { TextColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TextColumnDefinition";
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
import type { GeneratedExpression } from "@voltis/modules/Database/Schema/Types/GeneratedExpression";

/**
 * A column declaration is immutable: every modifier clones and returns
 * the clone, so a declaration shared between tables can never be
 * mutated by one of them. The `.array()` allow-list is here too — it
 * refuses the element types whose ARRAY would arrive as something
 * other than the type the declaration promises.
 *
 * The fact modifiers (`unique()`, `index()`, `comment()`,
 * `references()` with its options, `generatedAs()`) and the base's
 * refusals over an identity column are pinned here as well. The
 * family classes' own modifiers appear only as clones here: their
 * domains and refusals (`collate()`, `identity()`, the numeric-first
 * lengths and precisions, the encrypted combinations) are pinned in
 * `ColumnDefinitions.test.ts`.
 */

type AnyColumnDefinition = ColumnDefinition<ColumnState, ColumnFamily, string>;

/** A receiver and the clone one modifier built from it. */
type ClonePair = { readonly base: AnyColumnDefinition; readonly modified: AnyColumnDefinition };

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

/**
 * A generation expression over ANOTHER table's column — stored
 * uncalled by `generatedAs()`, so the body never runs at declaration
 * and the column it names need not belong to the declaring table.
 */
function lowerTeamName(): GeneratedExpression<string>
{
    return teams.name.lower();
}

function teamIdPlusOne(): GeneratedExpression<number>
{
    return teams.id.plus(1);
}

describe("ColumnDefinition", () => {
    describe("every modifier clones — the receiver is never mutated", () => {
        test.each([
            ["nullable", (definition: AnyColumnDefinition): AnyColumnDefinition => definition.nullable()],
            ["default", (definition: AnyColumnDefinition): AnyColumnDefinition => definition.default("x" as never)],
            ["primaryKey", (definition: AnyColumnDefinition): AnyColumnDefinition => definition.primaryKey()],
            ["references", (definition: AnyColumnDefinition): AnyColumnDefinition => definition.references(() => teams.name)],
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
            base.references(() => teams.name);

            expect(base.isNullable).toBe(false);
            expect(base.defaultValue).toBeNull();
            expect(base.isPrimary).toBe(false);
            expect(base.reference).toBeNull();
        });

        test("a clone carries the column-name override forward through every modifier", () => {
            expect(text("legacy").nullable().columnName).toBe("legacy");
            expect(text("legacy").default("x").columnName).toBe("legacy");
            expect(text("legacy").primaryKey().columnName).toBe("legacy");
            expect(text("legacy").references(() => teams.name).columnName).toBe("legacy");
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

            expect(declaration.reference?.target).toBe(target);
            expect(thunkCalls).toBe(0);
        });

        test.each([
            ["a string", "teams.id", "string"],
            ["a plain object", {}, "object"],
            ["a number", 42, "number"],
            ["undefined", undefined, "undefined"],
            ["null", null, "null"],
        ])("%s in place of the target thunk is refused at declaration, naming what arrived", (_label, target, description) => {
            const error = captureSchemaDefinitionError(() => integer().references(target as never));

            expect(error.message).toContain(`references() takes a thunk returning the referenced column — received ${description}`);
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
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

    describe("the fact modifiers and the families' own modifiers clone the same way", () => {
        test.each([
            ["unique", (): ClonePair => {
                const base = text();

                return { base, modified: base.unique() };
            }],
            ["index", (): ClonePair => {
                const base = text();

                return { base, modified: base.index() };
            }],
            ["comment", (): ClonePair => {
                const base = text();

                return { base, modified: base.comment("x") };
            }],
            ["generatedAs", (): ClonePair => {
                const base = text();

                return { base, modified: base.generatedAs(lowerTeamName) };
            }],
            ["identity", (): ClonePair => {
                const base = integer();

                return { base, modified: base.identity() };
            }],
            ["collate", (): ClonePair => {
                const base = text();

                return { base, modified: base.collate("C") };
            }],
        ])("%s() returns a NEW declaration", (_modifierName, buildPair) => {
            const { base, modified } = buildPair();

            expect(modified).not.toBe(base);
        });

        test("the receiver's facts are unchanged after each modifier runs over it", () => {
            const textBase = text("legacy");
            const integerBase = integer("legacy_count");

            textBase.unique();
            textBase.index();
            textBase.comment("x");
            textBase.generatedAs(lowerTeamName);
            textBase.collate("C");
            integerBase.identity();

            expect(textBase.isUnique).toBe(false);
            expect(textBase.isIndexed).toBe(false);
            expect(textBase.commentText).toBeNull();
            expect(textBase.generation).toBeNull();
            expect(textBase.isGenerated).toBe(false);
            expect(textBase.collation).toBeNull();
            expect(integerBase.identityGeneration).toBeNull();
            expect(integerBase.isGenerated).toBe(false);
        });

        test("a clone carries the column-name override forward through every fact modifier", () => {
            expect(text("legacy").unique().columnName).toBe("legacy");
            expect(text("legacy").index().columnName).toBe("legacy");
            expect(text("legacy").comment("x").columnName).toBe("legacy");
            expect(text("legacy").generatedAs(lowerTeamName).columnName).toBe("legacy");
            expect(text("legacy").collate("C").columnName).toBe("legacy");
            expect(integer("legacy").identity().columnName).toBe("legacy");
        });

        test("a fact modifier keeps the receiver's family class — it rewrites no phantom and lifts nothing", () => {
            expect(integer().unique()).toBeInstanceOf(NumericColumnDefinition);
            expect(integer().index()).toBeInstanceOf(NumericColumnDefinition);
            expect(integer().comment("x")).toBeInstanceOf(NumericColumnDefinition);
            expect(integer().references(() => teams.id)).toBeInstanceOf(NumericColumnDefinition);
            expect(bigint().asNumber().unique()).toBeInstanceOf(BigintColumnDefinition);
            expect(text().unique().index().comment("x")).toBeInstanceOf(TextColumnDefinition);
            expect(text().encrypted().comment("x")).toBeInstanceOf(EncryptedColumnDefinition);
        });
    });

    describe("unique(), index() and comment()", () => {
        test("a fresh declaration carries no unique constraint, no index and no comment", () => {
            const declaration = text();

            expect(declaration.isUnique).toBe(false);
            expect(declaration.isIndexed).toBe(false);
            expect(declaration.commentText).toBeNull();
        });

        test("unique() and index() each record their own flag and leave the other alone", () => {
            expect(text().unique().isUnique).toBe(true);
            expect(text().unique().isIndexed).toBe(false);
            expect(text().index().isIndexed).toBe(true);
            expect(text().index().isUnique).toBe(false);
            expect(text().unique().index()).toMatchObject({ isUnique: true, isIndexed: true });
        });

        test("comment() records the text as given", () => {
            expect(text().comment("the customer's preferred name").commentText).toBe("the customer's preferred name");
        });

        test("an emoji comment is stored verbatim — a comment is text, not an identifier", () => {
            expect(text().comment("🙂 preferred contact").commentText).toBe("🙂 preferred contact");
        });

        test("an empty comment is refused", () => {
            const error = captureSchemaDefinitionError(() => text().comment(""));

            expect(error.message).toContain("comment() takes a non-empty comment without NUL characters");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("a comment holding NUL is refused by the same guard", () => {
            const error = captureSchemaDefinitionError(() => text().comment("a\x00b"));

            expect(error.message).toContain("comment() takes a non-empty comment without NUL characters");
            expect("a\x00b".charCodeAt(1)).toBe(0);
        });
    });

    describe("references() options — the actions and the deferrability", () => {
        test("omitted options record null for every action and for the deferrability — the server's own defaults", () => {
            const target = (): typeof teams.id => teams.id;
            const declaration = integer().references(target);

            expect(declaration.reference).toEqual({ target, onDelete: null, onUpdate: null, deferrable: null });
            expect(declaration.reference?.target).toBe(target);
        });

        test("given options are recorded as declared, and the thunk is still uncalled", () => {
            let thunkCalls = 0;
            const target = (): typeof teams.id => {
                thunkCalls += 1;

                return teams.id;
            };

            const declaration = integer().references(target, {
                onDelete: "cascade",
                onUpdate: "restrict",
                deferrable: "initially deferred",
            });

            expect(declaration.reference).toEqual({ target, onDelete: "cascade", onUpdate: "restrict", deferrable: "initially deferred" });
            expect(declaration.reference?.target).toBe(target);
            expect(thunkCalls).toBe(0);
        });

        test("an action outside the vocabulary is refused, echoing the vocabulary and the value", () => {
            const error = captureSchemaDefinitionError(() => integer().references(() => teams.id, { onDelete: "bogus" as never }));

            expect(error.message).toContain(
                "references() takes onDelete and onUpdate of 'cascade', 'restrict', 'set null', 'set default' or 'no action' — received 'bogus'"
            );
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("a deferrability outside the vocabulary is refused by its own guard", () => {
            const error = captureSchemaDefinitionError(() => integer().references(() => teams.id, { deferrable: "later" as never }));

            expect(error.message).toContain("references() takes deferrable of 'initially immediate' or 'initially deferred' — received 'later'");
        });

        test("null is not 'omitted' — only undefined is; a null action is refused as the value 'null'", () => {
            const error = captureSchemaDefinitionError(() => integer().references(() => teams.id, { onDelete: null as never }));

            expect(error.message).toContain("received 'null'");
        });

        test("the vocabulary is case-sensitive — 'CASCADE' is not 'cascade'", () => {
            const error = captureSchemaDefinitionError(() => integer().references(() => teams.id, { onDelete: "CASCADE" as never }));

            expect(error.message).toContain("received 'CASCADE'");
        });
    });

    describe("generatedAs()", () => {
        test("records the thunk UNCALLED and a virtual column when stored is omitted", () => {
            let thunkCalls = 0;
            const expression = (): GeneratedExpression<string> => {
                thunkCalls += 1;

                return teams.name.lower();
            };

            const declaration = text().generatedAs(expression);

            expect(declaration.generation).toEqual({ expression, isStored: false });
            expect(declaration.generation?.expression).toBe(expression);
            expect(declaration.isGenerated).toBe(true);
            expect(thunkCalls).toBe(0);
        });

        test("{ stored: true } records a stored column", () => {
            const declaration = text().generatedAs(lowerTeamName, { stored: true });

            expect(declaration.generation?.isStored).toBe(true);
            expect(declaration.isGenerated).toBe(true);
        });

        test("nullable() after generatedAs() is allowed — the expression may compute NULL", () => {
            const declaration = text().generatedAs(lowerTeamName).nullable();

            expect(declaration.isNullable).toBe(true);
            expect(declaration.isGenerated).toBe(true);
        });

        test.each([
            ["a string", "x", "string"],
            ["undefined", undefined, "undefined"],
            ["a plain object", {}, "object"],
        ])("%s in place of the thunk is refused, naming what arrived by its typeof", (_label, expression, typeofExpression) => {
            const error = captureSchemaDefinitionError(() => text().generatedAs(expression as never));

            expect(error.message).toContain(`generatedAs() takes a thunk returning the generation expression — received ${typeofExpression}`);
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        /*
         * `typeof null` is `"object"`, so a guard that echoes the typeof
         * alone would describe null as an object — the one non-thunk the
         * caller could not tell apart from a real object by that report.
         * The guard names null outright; a real object still reads
         * `received object` in the table above.
         */
        test("Regression: null in place of the thunk is refused as null, not as the object its typeof reports", () => {
            const error = captureSchemaDefinitionError(() => text().generatedAs(null as never));

            expect(error.message).toContain("generatedAs() takes a thunk returning the generation expression — received null");
            expect(error.message).not.toContain("received object");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test.each([
            ["the string 'yes'", "yes"],
            ["the number 1", 1],
        ])("stored given %s is refused, echoing the value", (_label, stored) => {
            const error = captureSchemaDefinitionError(() => text().generatedAs(lowerTeamName, { stored: stored as never }));

            expect(error.message).toContain(`generatedAs() takes stored as a boolean — received ${String(stored)}`);
        });

        test("{ stored: undefined } is omitted, not a bad boolean — the column is virtual", () => {
            expect(text().generatedAs(lowerTeamName, { stored: undefined as never }).generation?.isStored).toBe(false);
        });

        test("a second generatedAs() is refused — a column has one generation expression", () => {
            const error = captureSchemaDefinitionError(() => text().generatedAs(lowerTeamName).generatedAs(lowerTeamName));

            expect(error.message).toContain("generatedAs() is declared twice — a column has one generation expression");
        });

        test.each([
            ["default() before generatedAs()", (): unknown => text().default("x").generatedAs(lowerTeamName)],
            ["generatedAs() before default()", (): unknown => text().generatedAs(lowerTeamName).default("x")],
        ])("%s is refused — the two sites share one phrase, so the order of the calls does not matter", (_label, declare) => {
            const error = captureSchemaDefinitionError(declare);

            expect(error.message).toContain("a generated column cannot carry a default — the database computes its value; drop default()");
        });

        test.each([
            [
                "a bad thunk with a bad stored option reports the thunk",
                (): unknown => text().generatedAs("x" as never, { stored: "yes" as never }),
                "generatedAs() takes a thunk returning the generation expression",
            ],
            [
                "a bad stored option on an identity column reports the stored option",
                (): unknown => integer().identity().generatedAs(teamIdPlusOne, { stored: "yes" as never }),
                "generatedAs() takes stored as a boolean",
            ],
            [
                "a second generatedAs() with a bad thunk reports the thunk",
                (): unknown => text().generatedAs(lowerTeamName).generatedAs("x" as never),
                "generatedAs() takes a thunk returning the generation expression",
            ],
            [
                "a bad stored option on a defaulted column reports the stored option",
                (): unknown => text().default("x").generatedAs(lowerTeamName, { stored: "yes" as never }),
                "generatedAs() takes stored as a boolean",
            ],
        ])("the checks run thunk → stored → identity → twice → default: %s", (_label, declare, expectedPhrase) => {
            expect(captureSchemaDefinitionError(declare).message).toContain(expectedPhrase);
        });
    });

    describe("the shared modifiers over an identity column", () => {
        test("nullable() after identity() is refused — identity() implies not-null", () => {
            const error = captureSchemaDefinitionError(() => integer().identity().nullable());

            expect(error.message).toContain("an identity column cannot be nullable — identity() implies not-null, so drop the nullable() modifier");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("default() after identity() is refused — the sequence is the default", () => {
            const error = captureSchemaDefinitionError(() => integer().identity().default(1));

            expect(error.message).toContain("an identity column cannot carry a default — its sequence is the default; drop default()");
        });

        test("generatedAs() after identity() is refused — a column is one or the other", () => {
            const error = captureSchemaDefinitionError(() => integer().identity().generatedAs(teamIdPlusOne));

            expect(error.message).toContain("a column cannot be both an identity and generated — drop one of identity() and generatedAs()");
        });
    });

    describe("isGenerated is derived from the identity generation and the generation expression, never declared", () => {
        test.each([
            ["identity()", true, (): AnyColumnDefinition => integer().identity()],
            ["identity({ generation: 'always' })", true, (): AnyColumnDefinition => integer().identity({ generation: "always" })],
            ["identity({ generation: 'by default' })", false, (): AnyColumnDefinition => integer().identity({ generation: "by default" })],
            ["generatedAs(thunk)", true, (): AnyColumnDefinition => text().generatedAs(lowerTeamName)],
            ["serial()", false, (): AnyColumnDefinition => serial()],
            ["a plain integer()", false, (): AnyColumnDefinition => integer()],
        ])("%s derives isGenerated %s", (_label, expectedIsGenerated, declare) => {
            expect(declare().isGenerated).toBe(expectedIsGenerated);
        });

        test("a by-default identity is an identity that is not generated — a supplied value wins, so the write path may name it", () => {
            const declaration = integer().identity({ generation: "by default" });

            expect(declaration.identityGeneration).toBe("by default");
            expect(declaration.isGenerated).toBe(false);
        });
    });

    describe("isFilledByDatabase says whether an INSERT that leaves the column out still gives it a value", () => {
        // The unit of work reads this fact to judge a pending id and a
        // version column, so a serial() key or version, whose sequence
        // carries no declared default, must still count as filled.
        test.each([
            ["default(1)", true, (): AnyColumnDefinition => integer().default(1)],
            ["default(now())", true, (): AnyColumnDefinition => timestamptz(3).default(now())],
            ["identity()", true, (): AnyColumnDefinition => integer().identity()],
            ["identity({ generation: 'by default' })", true, (): AnyColumnDefinition => integer().identity({ generation: "by default" })],
            ["generatedAs(thunk)", true, (): AnyColumnDefinition => text().generatedAs(lowerTeamName)],
            ["serial()", true, (): AnyColumnDefinition => serial()],
            ["bigserial()", true, (): AnyColumnDefinition => bigserial()],
            ["a plain integer()", false, (): AnyColumnDefinition => integer()],
            ["a nullable text(), which an INSERT leaves NULL", false, (): AnyColumnDefinition => text().nullable()],
        ])("%s derives isFilledByDatabase %s", (_label, expectedIsFilledByDatabase, declare) => {
            expect(declare().isFilledByDatabase).toBe(expectedIsFilledByDatabase);
        });
    });

    describe("the declared decode guard", () => {
        test("a BigintColumnDefinition constructed over a non-int8 type refuses the decode — direct construction is the only route, since bigint() and bigserial() always pass int8 or bigserial", () => {
            const error = captureSchemaDefinitionError(() => new BigintColumnDefinition("int4").asNumber());

            expect(error.message).toContain("a declared decode applies to bigint() and bigserial() only — received a 'int4' column");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });
    });

    describe("array() lifts a BARE element", () => {
        test("an identity element is refused — an array of identities has no sequence", () => {
            const error = captureSchemaDefinitionError(() => integer().identity().array());

            expect(error.message).toContain(
                "array() cannot lift an identity column — an identity is one integer column with its own sequence, and an array of them has none"
            );
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test.each([
            ["nullable()", (): unknown => text().nullable().array()],
            ["default()", (): unknown => text().default("x").array()],
            ["primaryKey()", (): unknown => text().primaryKey().array()],
            ["references()", (): unknown => integer().references(() => teams.id).array()],
            ["unique()", (): unknown => text().unique().array()],
            ["index()", (): unknown => text().index().array()],
            ["comment()", (): unknown => text().comment("x").array()],
            ["generatedAs()", (): unknown => text().generatedAs(lowerTeamName).array()],
        ])("an element carrying %s is refused, naming the modifier and where it belongs", (modifierName, buildArray) => {
            const error = captureSchemaDefinitionError(buildArray);

            expect(error.message).toContain(`array() lifts a bare element — '${modifierName}' was declared on the element`);
            expect(error.message).toContain("and generatedAs() on the array, after array()");
        });

        test("an element carrying two facts names the FIRST in the documented order — unique() then nullable() reports nullable()", () => {
            const error = captureSchemaDefinitionError(() => text().unique().nullable().array());

            expect(error.message).toContain("'nullable()' was declared on the element");
            expect(error.message).not.toContain("'unique()' was declared");
        });

        test("the identity refusal precedes the bare-element one — an identity element carrying a comment reports the identity", () => {
            const error = captureSchemaDefinitionError(() => integer().comment("x").identity().array());

            expect(error.message).toContain("array() cannot lift an identity column");
            expect(error.message).not.toContain("lifts a bare element");
        });
    });
});
