import { describe, expect, test } from "bun:test";

import { BigintColumnDefinition } from "#voltis/modules/Database/Schema/Columns/BigintColumnDefinition";
import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DecimalColumnDefinition } from "#voltis/modules/Database/Schema/Columns/DecimalColumnDefinition";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { EncryptedColumnDefinition } from "#voltis/modules/Database/Schema/Columns/EncryptedColumnDefinition";
import { EncryptedPlaintextKind } from "#voltis/modules/Database/Types/ColumnEncryption";
import { EnumColumnDefinition } from "#voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import { IdentityGeneration } from "#voltis/modules/Database/Types/IdentityGeneration";
import { NumericColumnDefinition } from "#voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import { SchemaDefinitionError } from "#voltis/modules/Database/Errors/SchemaDefinitionError";
import { TemporalColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import { TemporalKind } from "#voltis/modules/Database/Schema/Types/TemporalKind";
import { TextColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import { TsVectorColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TsVectorColumnDefinition";
import { VectorColumnDefinition } from "#voltis/modules/Database/Schema/Columns/VectorColumnDefinition";
import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import { bigserial } from "#voltis/modules/Database/Schema/Helpers/bigserial";
import { boolean } from "#voltis/modules/Database/Schema/Helpers/boolean";
import { bytea } from "#voltis/modules/Database/Schema/Helpers/bytea";
import { citext } from "#voltis/modules/Database/Schema/Helpers/citext";
import { date } from "#voltis/modules/Database/Schema/Helpers/date";
import { enumType } from "#voltis/modules/Database/Schema/Helpers/enumType";
import { doublePrecision } from "#voltis/modules/Database/Schema/Helpers/doublePrecision";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { json } from "#voltis/modules/Database/Schema/Helpers/json";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { now } from "#voltis/modules/Database/Query/Helpers/now";
import { numeric } from "#voltis/modules/Database/Schema/Helpers/numeric";
import { real } from "#voltis/modules/Database/Schema/Helpers/real";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { smallint } from "#voltis/modules/Database/Schema/Helpers/smallint";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { time } from "#voltis/modules/Database/Schema/Helpers/time";
import { timestamp } from "#voltis/modules/Database/Schema/Helpers/timestamp";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import { tsvector } from "#voltis/modules/Database/Schema/Helpers/tsvector";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";
import { varchar } from "#voltis/modules/Database/Schema/Helpers/varchar";
import { teams } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { vector } from "#voltis/modules/Database/Schema/Helpers/vector";
import type { ColumnDefinition } from "#voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";
import type { GeneratedExpression } from "#voltis/modules/Database/Schema/Types/GeneratedExpression";

/**
 * The per-family declaration classes: the facts each carries beyond
 * its family literal, and the refusals that belong to the family
 * rather than to the table. Each refusal is pinned by a phrase only
 * its own guard emits — several of these classes run three or four
 * checks over one declaration.
 */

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
 * Generation thunks over ANOTHER table's columns — what a
 * `generatedAs()` argument looks like when it needs no return
 * annotation. Every declaration stores its thunk uncalled, so nothing
 * in this file evaluates either of them.
 */
const lowerTeamName = (): GeneratedExpression<string> => teams.name.lower();
const teamIdPlusOne = (): GeneratedExpression<number> => teams.id.plus(1);

/**
 * The empty and NUL-bearing names the shared name guards refuse; the
 * NUL is written as an escape and pinned as the byte it is beside the
 * cases that use it.
 */
const NAMES_REFUSED_BY_THE_NAME_GUARD: readonly (readonly [string, string])[] = [
    ["an empty name", ""],
    ["a name holding NUL", "a\x00b"],
];

type TemporalPrecisionBuilder = (precision: number) => { precision: number | null };

/** The three temporal helpers that take a precision; `date()` takes none. */
const TEMPORAL_PRECISION_HELPERS: readonly (readonly [string, TemporalPrecisionBuilder])[] = [
    ["timestamptz", (precision) => timestamptz(precision)],
    ["timestamp", (precision) => timestamp(precision)],
    ["time", (precision) => time(precision)],
];

/**
 * One past each boundary of 0..6 plus the values off the integer line,
 * crossed with every precision-taking helper — so each helper's own
 * name is pinned in its own refusal.
 */
const TEMPORAL_PRECISION_REFUSALS: readonly (readonly [string, number, TemporalPrecisionBuilder])[] = TEMPORAL_PRECISION_HELPERS.flatMap(
    ([helperName, build]) => [-1, 7, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53].map(
        (precision): readonly [string, number, TemporalPrecisionBuilder] => [helperName, precision, build]
    )
);

describe("the column declaration classes", () => {
    describe("the text family", () => {
        test.each([
            ["text", true, (): boolean => text().hasPatternOperators],
            ["varchar", true, (): boolean => varchar().hasPatternOperators],
            ["citext", true, (): boolean => citext().hasPatternOperators],
            ["uuid", false, (): boolean => uuid().hasPatternOperators],
        ])("%s declares hasPatternOperators = %p", (_label, expected, read) => {
            expect(read()).toBe(expected);
        });

        test("oneOf() records the allowed values in declaration order and keeps the pattern flag", () => {
            const declaration = uuid().oneOf(["b", "a"]);

            expect(declaration.allowedValues).toEqual(["b", "a"]);
            expect(declaration.hasPatternOperators).toBe(false);
        });

        test("an unrefined text column records no allowed values, never an empty list", () => {
            expect(text().allowedValues).toBeNull();
        });

        test("oneOf([]) is refused — an empty refinement would admit nothing", () => {
            expect(captureSchemaDefinitionError(() => text().oneOf([])).message).toContain("oneOf() needs at least one value");
        });

        test("oneOf() with a repeated value is refused by the distinctness guard, not the empty one", () => {
            expect(captureSchemaDefinitionError(() => text().oneOf(["a", "a"])).message).toContain("oneOf() values must be distinct");
        });

        test("oneOf() and encrypted() cannot combine — a check constraint over ciphertext checks nothing", () => {
            const error = captureSchemaDefinitionError(() => text().oneOf(["a"]).encrypted());

            expect(error.message).toContain("oneOf() and encrypted() cannot combine");
        });

        test("encrypted() carries forward what the text declaration already recorded", () => {
            const declaration = text("secret_note").encrypted();

            expect(declaration.plaintextKind).toBe(EncryptedPlaintextKind.Text);
            expect(declaration.columnName).toBe("secret_note");
        });

        describe("collate() — the collation a text column compares and sorts under", () => {
            test.each([
                ["text", (): TextColumnDefinition<ColumnState, string> => text()],
                ["varchar", (): TextColumnDefinition<ColumnState, string> => varchar()],
                ["citext", (): TextColumnDefinition<ColumnState, string> => citext()],
            ])("%s().collate('C') records the collation and leaves the pattern flag and the (absent) refinement as they were", (_label, build) => {
                const declaration = build().collate("C");

                expect(declaration.collation).toBe("C");
                expect(declaration.hasPatternOperators).toBe(true);
                expect(declaration.allowedValues).toBeNull();
            });

            test("a bare text column records no collation — the database's default applies", () => {
                expect(text().collation).toBeNull();
            });

            test("collate() and nullable() chain in either order, and the collation survives both", () => {
                expect(text().collate("C").nullable().collation).toBe("C");
                expect(text().nullable().collate("C").collation).toBe("C");
            });

            test("collate() and oneOf() chain in either order — the clone keeps the collation AND the allowed values", () => {
                const refinedThenCollated = text().oneOf(["a", "b"]).collate("C");
                const collatedThenRefined = text().collate("C").oneOf(["a", "b"]);

                expect(refinedThenCollated.collation).toBe("C");
                expect(refinedThenCollated.allowedValues).toEqual(["a", "b"]);
                expect(collatedThenRefined.collation).toBe("C");
                expect(collatedThenRefined.allowedValues).toEqual(["a", "b"]);
            });

            test("uuid().collate() is refused — a uuid is compared bytewise and has no collation", () => {
                const error = captureSchemaDefinitionError(() => uuid().collate("C"));

                expect(error.message).toContain("collate() applies to text(), varchar() and citext() columns only — received a 'uuid' column");
            });

            test("uuid().collate('') is refused by the uuid guard, not the empty-name one — the SQL type is judged first", () => {
                const error = captureSchemaDefinitionError(() => uuid().collate(""));

                expect(error.message).toContain("collate() applies to text(), varchar() and citext() columns only");
                expect(error.message).not.toContain("non-empty collation name");
            });

            test.each(NAMES_REFUSED_BY_THE_NAME_GUARD)("%s is refused by the collation-name guard", (_label, collation) => {
                const error = captureSchemaDefinitionError(() => text().collate(collation));

                expect(error.message).toContain("collate() takes a non-empty collation name without NUL characters");
            });

            test("the NUL the collation-name guard refuses is the byte itself, not a printable escape", () => {
                expect("a\x00b".charCodeAt(1)).toBe(0);
                expect("a\x00b").toHaveLength(3);
            });

            test.each([
                ["a surrogate pair", "🙂", 2],
                ["a combining sequence", "é", 2],
                ["a collation with a locale tag", "en-US-x-icu", 11],
            ])("%s is stored verbatim — the guard judges emptiness and NUL only, never the name's shape", (_label, collation, codeUnits) => {
                const declaration = text().collate(collation);

                expect(declaration.collation).toBe(collation);
                expect(declaration.collation).toHaveLength(codeUnits);
            });

            test("collate() and encrypted() cannot combine — a collation over ciphertext orders nothing", () => {
                const error = captureSchemaDefinitionError(() => text().collate("C").encrypted());

                expect(error.message).toContain("collate() and encrypted() cannot combine — ciphertext is random per write, so a collation over it orders nothing");
            });
        });

        describe("the varchar length", () => {
            test.each([
                ["the lower boundary", 1],
                ["the upper boundary — Postgres's own varchar ceiling", 10_485_760],
            ])("%s is accepted and recorded", (_label, length) => {
                expect(varchar(length).maximumLength).toBe(length);
            });

            test.each([
                ["zero", 0],
                ["a negative length", -1],
                ["a fraction", 1.5],
                ["NaN", Number.NaN],
                ["Infinity", Number.POSITIVE_INFINITY],
                ["negative Infinity", Number.NEGATIVE_INFINITY],
                ["a length that stringifies in exponent form", 1e21],
                ["a length past the safe-integer ceiling", 2 ** 53],
                ["one past the upper boundary", 10_485_761],
            ])("%s is refused by the length guard, echoing the value received", (_label, length) => {
                const error = captureSchemaDefinitionError(() => varchar(length));

                expect(error.message).toContain("varchar() takes a length between 1 and 10485760 — received ");
                expect(error.message).toContain(`received ${String(length)}`);
            });

            test("-0 is refused as a length below 1, and echoes as 0 — String(-0) carries no sign", () => {
                const error = captureSchemaDefinitionError(() => varchar(-0));

                expect(error.message).toContain("varchar() takes a length between 1 and 10485760 — received 0");
            });

            test.each([
                ["text", "text", true],
                ["uuid", "uuid", false],
            ])("a length on a %s declaration is refused by the constructor — no helper reaches this guard, so it is pinned by direct construction", (_label, sqlType, hasPatternOperators) => {
                const error = captureSchemaDefinitionError(
                    () => new TextColumnDefinition(sqlType, { hasPatternOperators, allowedValues: null, collation: null, maximumLength: 5 })
                );

                expect(error.message).toContain(`a length applies to varchar() only — received a '${sqlType}' column`);
            });

            test("the length survives nullable() and collate() — the clone carries every text fact", () => {
                expect(varchar(255).nullable().maximumLength).toBe(255);
                expect(varchar(255).collate("C").maximumLength).toBe(255);
                expect(varchar(255).collate("C").collation).toBe("C");
            });

            test("varchar(n).encrypted() is refused, naming the length — the stored token is longer than any plaintext the length would bound", () => {
                const error = captureSchemaDefinitionError(() => varchar(255).encrypted());

                expect(error.message).toContain(
                    "varchar(255) and encrypted() cannot combine — the stored column is text holding a token longer than any plaintext; declare text().encrypted() instead"
                );
            });

            test("an unbounded varchar().encrypted() is allowed — there is no length to lie about", () => {
                expect(varchar().encrypted()).toBeInstanceOf(EncryptedColumnDefinition);
            });

            test("encrypted() judges oneOf() before collate() — a refined AND collated column reports the refinement", () => {
                const error = captureSchemaDefinitionError(() => text().oneOf(["a"]).collate("C").encrypted());

                expect(error.message).toContain("oneOf() and encrypted() cannot combine");
                expect(error.message).not.toContain("collate()");
            });

            test("encrypted() judges collate() before the length — a bounded AND collated varchar reports the collation", () => {
                const error = captureSchemaDefinitionError(() => varchar(255).collate("C").encrypted());

                expect(error.message).toContain("collate() and encrypted() cannot combine");
                expect(error.message).not.toContain("varchar(255)");
            });
        });
    });

    describe("the enum family", () => {
        test("a bare type name parses with no schema", () => {
            expect(enumType("role", ["admin"]).enumType).toEqual({ typeName: "role", schemaName: null });
        });

        test("a schema-qualified type name parses into both halves", () => {
            expect(enumType("app.role", ["admin"]).enumType).toEqual({ typeName: "role", schemaName: "app" });
        });

        test("the declared name IS the SQL type, so every cast the grammar emits names it", () => {
            expect(enumType("app.role", ["admin"]).sqlType).toBe("app.role");
            expect(enumType("role", ["admin"]).family).toBe(ColumnFamily.Enum);
        });

        test.each([
            ["a name that is not an identifier", "1bad"],
            ["a schema that is not an identifier", "1s.role"],
            ["a name with two separators", "a.b.c"],
            ["an empty name", ""],
        ])("%s is refused by the type-name guard", (_label, typeName) => {
            const error = captureSchemaDefinitionError(() => enumType(typeName, ["admin"]));

            expect(error.message).toContain(`the enum type name '${typeName}' must be an identifier, optionally schema-qualified as 'schema.name'`);
        });

        test("the values are kept in declaration order — the enum's own ordering", () => {
            expect(enumType("role", ["pro", "free"]).values).toEqual(["pro", "free"]);
        });

        test("an enum with no values is refused", () => {
            expect(captureSchemaDefinitionError(() => enumType("role", [])).message).toContain("an enum needs at least one value");
        });

        test.each([
            ["an empty value", ""],
            ["a value holding NUL", "a\x00b"],
        ])("%s is refused by the value guard", (_label, value) => {
            const error = captureSchemaDefinitionError(() => enumType("role", [value]));

            expect(error.message).toContain("an enum value must be a non-empty string without NUL characters");
        });

        test("repeated values are refused by the distinctness guard", () => {
            expect(captureSchemaDefinitionError(() => enumType("role", ["a", "a"])).message).toContain("enum values must be distinct");
        });

        test("a default outside the declared values is refused, naming the value and the type", () => {
            const error = captureSchemaDefinitionError(() => enumType("role", ["free"]).default("gold" as never));

            expect(error.message).toContain("the default 'gold' is not one of the enum 'role' values");
        });

        test("an EXPRESSION default skips the membership check — the database computes it, not the declaration", () => {
            expect(enumType("role", ["free"]).default(now() as never).defaultValue).toMatchObject({ kind: "expression" });
        });

        test("a clone keeps the parsed type identity — the common modifiers return the base type, the facts survive on the clone", () => {
            const cloned = enumType("app.role", ["free"]).nullable();

            expect(cloned).toBeInstanceOf(EnumColumnDefinition);
            expect(cloned instanceof EnumColumnDefinition && cloned.enumType).toEqual({ typeName: "role", schemaName: "app" });
        });
    });

    describe("the vector family", () => {
        test.each([
            ["zero", 0],
            ["a negative count", -1],
            ["a fraction", 1.5],
            ["NaN", Number.NaN],
            ["Infinity", Number.POSITIVE_INFINITY],
            ["a count past the safe-integer ceiling", 2 ** 53],
        ])("%s dimensions is refused, echoing the value received", (_label, dimensions) => {
            const error = captureSchemaDefinitionError(() => vector(dimensions));

            expect(error.message).toContain("vector() needs a positive integer dimension count — received");
            expect(error.message).toContain(String(dimensions));
        });

        test("the vector decode is the family's own — every cell arrives as pgvector's text form", () => {
            expect(vector(3).declaredDecode).toBe(DeclaredDecode.Vector);
        });

        test("a clone keeps the dimension count", () => {
            const cloned = vector(3).nullable();

            expect(cloned instanceof VectorColumnDefinition && cloned.dimensions).toBe(3);
        });
    });

    describe("the numeric and int8 families", () => {
        test.each([
            ["smallint", "int2", (): ColumnDefinition<ColumnState, ColumnFamily, string> => smallint()],
            ["integer", "int4", (): ColumnDefinition<ColumnState, ColumnFamily, string> => integer()],
            ["real", "float4", (): ColumnDefinition<ColumnState, ColumnFamily, string> => real()],
            ["doublePrecision", "float8", (): ColumnDefinition<ColumnState, ColumnFamily, string> => doublePrecision()],
            ["numeric", "numeric", (): ColumnDefinition<ColumnState, ColumnFamily, string> => numeric()],
            ["serial", "serial", (): ColumnDefinition<ColumnState, ColumnFamily, string> => serial()],
            ["bigint", "int8", (): ColumnDefinition<ColumnState, ColumnFamily, string> => bigint()],
            ["bigserial", "bigserial", (): ColumnDefinition<ColumnState, ColumnFamily, string> => bigserial()],
        ])("%s declares the SQL type %p in the numeric family", (_label, sqlType, build) => {
            const declaration = build();

            expect(declaration.family).toBe(ColumnFamily.Numeric);
            expect(declaration.sqlType).toBe(sqlType);
        });

        test("asNumber() and asBigInt() declare the decode without changing the SQL type", () => {
            expect(bigint().asNumber().sqlType).toBe("int8");
            expect(bigint().asBigInt().declaredDecode).toBe(DeclaredDecode.BigInt);
        });

        describe("numeric() — the precision and scale a decimal declaration carries", () => {
            test("the declaration records both facts, and an unconstrained numeric records neither", () => {
                const constrained = new DecimalColumnDefinition({ precision: 10, scale: 2 });
                const unconstrained = new DecimalColumnDefinition({ precision: null, scale: null });

                expect(constrained.precision).toBe(10);
                expect(constrained.scale).toBe(2);
                expect(unconstrained.precision).toBeNull();
                expect(unconstrained.scale).toBeNull();
            });

            test.each([
                ["a precision without a scale", { precision: 10, scale: null }],
                ["a scale without a precision", { precision: null, scale: 2 }],
            ])("%s is refused — the two facts come together or not at all (direct construction; every helper form supplies both)", (_label, options) => {
                const error = captureSchemaDefinitionError(() => new DecimalColumnDefinition(options));

                expect(error.message).toContain(
                    "numeric() takes a precision and a scale together — declare numeric(precision, scale), or numeric(precision) for a scale of 0"
                );
            });

            test.each([
                ["the lower boundary", 1],
                ["the upper boundary", 1000],
            ])("a precision at %s is accepted", (_label, precision) => {
                expect(numeric(precision, 0).precision).toBe(precision);
            });

            test.each([
                ["zero", 0],
                ["one past the upper boundary", 1001],
                ["a negative precision", -1],
                ["a fraction", 1.5],
                ["NaN", Number.NaN],
                ["Infinity", Number.POSITIVE_INFINITY],
                ["a precision past the safe-integer ceiling", 2 ** 53],
            ])("%s is refused by the precision guard, echoing the value received", (_label, precision) => {
                const error = captureSchemaDefinitionError(() => numeric(precision, 0));

                expect(error.message).toContain("numeric() takes a precision between 1 and 1000 — received ");
                expect(error.message).toContain(`received ${String(precision)}`);
            });

            test.each([
                ["the negative boundary — a negative scale is legal; Postgres rounds left of the decimal point", -1000],
                ["zero", 0],
                ["the positive boundary", 1000],
            ])("a scale at %s is accepted", (_label, scale) => {
                expect(numeric(10, scale).scale).toBe(scale);
            });

            test.each([
                ["one past the positive boundary", 1001],
                ["one past the negative boundary", -1001],
                ["a fraction", 0.5],
                ["NaN", Number.NaN],
                ["Infinity", Number.POSITIVE_INFINITY],
                ["a scale past the safe-integer ceiling", 2 ** 53],
            ])("%s is refused by the scale guard, echoing the value received", (_label, scale) => {
                const error = captureSchemaDefinitionError(() => numeric(10, scale));

                expect(error.message).toContain("numeric() takes a scale between -1000 and 1000 — received ");
                expect(error.message).toContain(`received ${String(scale)}`);
            });

            test("the precision is judged before the scale — a declaration wrong on both reports the precision", () => {
                const error = captureSchemaDefinitionError(() => numeric(0, 5000));

                expect(error.message).toContain("numeric() takes a precision between 1 and 1000 — received 0");
                expect(error.message).not.toContain("scale between");
            });

            test("the facts survive nullable() and default(), and the clone stays a decimal declaration", () => {
                const nullable = numeric(10, 2).nullable();
                const defaulted = numeric(10, 2).default("1.00");

                expect(nullable).toBeInstanceOf(DecimalColumnDefinition);
                expect(nullable.precision).toBe(10);
                expect(nullable.scale).toBe(2);
                expect(defaulted).toBeInstanceOf(DecimalColumnDefinition);
                expect(defaulted.precision).toBe(10);
                expect(defaulted.scale).toBe(2);
                expect(defaulted.defaultValue).toEqual({ kind: "value", value: "1.00" });
            });
        });

        describe("identity() — the integer types' own sequence", () => {
            test.each([
                ["smallint", (): ColumnDefinition<ColumnState, ColumnFamily, string> => smallint().identity()],
                ["integer", (): ColumnDefinition<ColumnState, ColumnFamily, string> => integer().identity()],
                ["bigint", (): ColumnDefinition<ColumnState, ColumnFamily, string> => bigint().identity()],
            ])("%s().identity() records generation 'always' and implies not-null", (_label, build) => {
                const declaration = build();

                expect(declaration.identityGeneration).toBe(IdentityGeneration.Always);
                expect(declaration.isNullable).toBe(false);
            });

            test("a bare integer column records no identity", () => {
                expect(integer().identityGeneration).toBeNull();
            });

            test("{ generation: 'by default' } records the by-default form, as a literal or through the union object", () => {
                expect(integer().identity({ generation: "by default" }).identityGeneration).toBe(IdentityGeneration.ByDefault);
                expect(integer().identity({ generation: IdentityGeneration.ByDefault }).identityGeneration).toBe("by default");
            });

            test("{ generation: undefined } is an omitted option — the column is generated always", () => {
                expect(integer().identity({ generation: undefined } as never).identityGeneration).toBe(IdentityGeneration.Always);
            });

            test("null is not 'omitted' — only undefined is; a null generation is refused through the vocabulary guard as the value 'null', as references() treats it", () => {
                const error = captureSchemaDefinitionError(() => integer().identity({ generation: null as never }));

                expect(error.message).toContain("identity() takes generation 'always' or 'by default' — received 'null'");
            });

            test("nullable().identity() ends not-null — identity() overrides the earlier modifier, as primaryKey() does", () => {
                expect(integer().nullable().identity().isNullable).toBe(false);
            });

            test.each([
                ["serial", "serial", (): unknown => serial().identity()],
                ["bigserial", "bigserial", (): unknown => bigserial().identity()],
                ["real", "float4", (): unknown => real().identity()],
                ["doublePrecision", "float8", (): unknown => doublePrecision().identity()],
                ["numeric", "numeric", (): unknown => numeric().identity()],
            ])("%s().identity() is refused, naming the SQL type %p — only the three integer types take an identity", (_label, sqlType, work) => {
                const error = captureSchemaDefinitionError(work);

                expect(error.message).toContain(`identity() applies to smallint(), integer() and bigint() columns only — received a '${sqlType}' column`);
            });

            test("a generation outside the vocabulary is refused, echoing the value received", () => {
                const error = captureSchemaDefinitionError(() => integer().identity({ generation: "sometimes" } as never));

                expect(error.message).toContain("identity() takes generation 'always' or 'by default' — received 'sometimes'");
            });

            test("the vocabulary is case-sensitive — 'ALWAYS' is refused", () => {
                const error = captureSchemaDefinitionError(() => integer().identity({ generation: "ALWAYS" } as never));

                expect(error.message).toContain("received 'ALWAYS'");
            });

            test("identity() twice is refused — a column has one identity", () => {
                const error = captureSchemaDefinitionError(() => integer().identity().identity());

                expect(error.message).toContain("identity() is declared twice — a column has one identity");
            });

            test("generatedAs(thunk).identity() is refused — a column is an identity or generated, never both", () => {
                const error = captureSchemaDefinitionError(() => integer().generatedAs(teamIdPlusOne).identity());

                expect(error.message).toContain("a column cannot be both an identity and generated — drop one of identity() and generatedAs()");
            });

            test("default(1).identity() is refused — the sequence is the default", () => {
                const error = captureSchemaDefinitionError(() => integer().default(1).identity());

                expect(error.message).toContain("an identity column cannot carry a default — its sequence is the default; drop default()");
            });

            test("the SQL type is judged before the default — serial().default(1).identity() names serial", () => {
                const error = captureSchemaDefinitionError(() => serial().default(1).identity());

                expect(error.message).toContain("received a 'serial' column");
                expect(error.message).not.toContain("cannot carry a default");
            });

            test("the SQL type is judged before the generation vocabulary", () => {
                const error = captureSchemaDefinitionError(() => serial().identity({ generation: "sometimes" } as never));

                expect(error.message).toContain("received a 'serial' column");
                expect(error.message).not.toContain("received 'sometimes'");
            });

            test("the generation vocabulary is judged before the twice check", () => {
                const error = captureSchemaDefinitionError(() => integer().identity().identity({ generation: "sometimes" } as never));

                expect(error.message).toContain("received 'sometimes'");
                expect(error.message).not.toContain("declared twice");
            });

            test("the twice check is judged before the generated one — pinned by direct construction, since no chain records both facts", () => {
                const declaration = new NumericColumnDefinition("int4", {
                    identityGeneration: IdentityGeneration.Always,
                    generation: { expression: teamIdPlusOne, isStored: false },
                });
                const error = captureSchemaDefinitionError(() => declaration.identity());

                expect(error.message).toContain("identity() is declared twice");
                expect(error.message).not.toContain("both an identity and generated");
            });

            test("the generated check is judged before the default one — pinned by direct construction, since no chain records both facts", () => {
                const declaration = new NumericColumnDefinition("int4", {
                    generation: { expression: teamIdPlusOne, isStored: false },
                    defaultValue: { kind: "value", value: 1 },
                });
                const error = captureSchemaDefinitionError(() => declaration.identity());

                expect(error.message).toContain("both an identity and generated");
                expect(error.message).not.toContain("cannot carry a default");
            });

            test("bigint().asNumber().identity() keeps the declared decode and the int8 class — the surrogate-key chain", () => {
                const declaration = bigint().asNumber().identity();

                expect(declaration).toBeInstanceOf(BigintColumnDefinition);
                expect(declaration.declaredDecode).toBe(DeclaredDecode.Number);
                expect(declaration.identityGeneration).toBe(IdentityGeneration.Always);
            });
        });
    });

    describe("the JSON family", () => {
        test("json() and jsonb() share the family and differ by SQL type — the operator surface is decided from that", () => {
            expect(json().family).toBe(ColumnFamily.Jsonb);
            expect(jsonb().family).toBe(ColumnFamily.Jsonb);
            expect(json().sqlType).toBe("json");
            expect(jsonb().sqlType).toBe("jsonb");
        });

        test("encrypted() over a JSON declaration declares the json plaintext kind", () => {
            expect(jsonb().encrypted().plaintextKind).toBe(EncryptedPlaintextKind.Json);
        });
    });

    describe("the temporal family", () => {
        test.each([
            ["timestamptz", TemporalKind.Instant, (): TemporalKind => timestamptz().temporalKind],
            ["timestamp", TemporalKind.LocalDateTime, (): TemporalKind => timestamp().temporalKind],
            ["date", TemporalKind.LocalDate, (): TemporalKind => date().temporalKind],
            ["time", TemporalKind.LocalTime, (): TemporalKind => time().temporalKind],
        ])("%s carries the %s kind — the primitive the driver hands back", (_label, expected, read) => {
            expect(read()).toBe(expected);
        });

        describe("the fractional-seconds precision", () => {
            test.each([
                ["timestamptz", 3, (): { precision: number | null } => timestamptz(3)],
                ["timestamp", 6, (): { precision: number | null } => timestamp(6)],
                ["time", 0, (): { precision: number | null } => time(0)],
            ])("%s(%p) records the precision", (_label, precision, build) => {
                expect(build().precision).toBe(precision);
            });

            test.each(TEMPORAL_PRECISION_HELPERS)("%s() accepts both boundaries — 0 and 6, the range Postgres allows", (_label, build) => {
                expect(build(0).precision).toBe(0);
                expect(build(6).precision).toBe(6);
            });

            test.each(TEMPORAL_PRECISION_REFUSALS)("%s(%p) is refused by the precision guard, naming its own helper and echoing the value received", (label, precision, build) => {
                const error = captureSchemaDefinitionError(() => build(precision));

                expect(error.message).toContain(`${label}() takes a fractional-seconds precision between 0 and 6 — received ${String(precision)}`);
            });

            test("a precision on a date declaration is refused — a calendar date has no fractional seconds (direct construction; date() takes no precision)", () => {
                const error = captureSchemaDefinitionError(() => new TemporalColumnDefinition("date", { precision: 3 }));

                expect(error.message).toContain("date() takes no precision — a calendar date has no fractional seconds");
            });

            test("the date refusal fires before the range guard — an out-of-range precision on a date still reports the date phrase", () => {
                const error = captureSchemaDefinitionError(() => new TemporalColumnDefinition("date", { precision: 99 }));

                expect(error.message).toContain("date() takes no precision");
                expect(error.message).not.toContain("between 0 and 6");
            });

            test("the precision survives nullable() — the clone carries the temporal fact", () => {
                const cloned = timestamptz(3).nullable();

                expect(cloned).toBeInstanceOf(TemporalColumnDefinition);
                expect(cloned.precision).toBe(3);
                expect(cloned.temporalKind).toBe(TemporalKind.Instant);
            });
        });
    });

    describe("the full-text family", () => {
        test("a bare declaration pins no configuration, so a search parses under the session's default", () => {
            expect(tsvector().textSearchConfiguration).toBeNull();
        });

        test("configuration() pins the configuration every search over the column parses under", () => {
            expect(tsvector().configuration("english").textSearchConfiguration).toBe("english");
        });

        test.each([
            ["an empty name", ""],
            ["a name holding NUL", "eng\x00lish"],
        ])("%s is refused", (_label, name) => {
            const error = captureSchemaDefinitionError(() => tsvector().configuration(name));

            expect(error.message).toContain("configuration() takes a non-empty text search configuration name without NUL characters");
        });

        test("the configuration survives a later modifier, and the column-name override survives configuration()", () => {
            const cloned = tsvector("body_search").configuration("english").nullable();

            expect(cloned instanceof TsVectorColumnDefinition && cloned.textSearchConfiguration).toBe("english");
            expect(tsvector("body_search").configuration("english").columnName).toBe("body_search");
        });
    });

    describe("the encrypted family", () => {
        test("the stored column is text in the encrypted family — the token, whatever the plaintext was", () => {
            expect(jsonb().encrypted().sqlType).toBe("text");
            expect(jsonb().encrypted().family).toBe(ColumnFamily.Encrypted);
        });

        test.each([
            ["an empty purpose", ""],
            ["a purpose holding NUL", "a\x00b"],
        ])("%s is refused", (_label, purpose) => {
            const error = captureSchemaDefinitionError(() => text().encrypted({ purpose }));

            expect(error.message).toContain("encrypted({ purpose }) needs a non-empty purpose without NUL characters");
        });

        test.each([
            ["a default", "a default — the database would store that plaintext in the clear", (): unknown => text().encrypted().default("x" as never)],
            ["a primary key", "a primary key — ciphertext is random per write and identifies nothing", (): unknown => text().encrypted().primaryKey()],
            ["a reference", "a reference — ciphertext is random per write and matches nothing", (): unknown => text().encrypted().references(() => teams.id)],
            ["a unique constraint", "a unique constraint — ciphertext is random per write, so equal plaintexts never collide and the constraint constrains nothing", (): unknown => text().encrypted().unique()],
            ["an index", "an index — ciphertext is random per write, so an index over it serves no lookup", (): unknown => text().encrypted().index()],
            ["a generation expression", "a generation expression — the database would compute and store its value in the clear", (): unknown => text().encrypted().generatedAs(lowerTeamName)],
        ])("%s declared AFTER encrypted() is refused", (_label, phrase, work) => {
            expect(captureSchemaDefinitionError(work).message).toContain(`an encrypted column cannot carry ${phrase}`);
        });

        test.each([
            ["a default", "a default — the database would store that plaintext in the clear", (): unknown => new EncryptedColumnDefinition({ plaintextKind: EncryptedPlaintextKind.Text, purpose: null }, { defaultValue: { kind: "value", value: "x" } })],
            ["a primary key", "a primary key — ciphertext is random per write and identifies nothing", (): unknown => new EncryptedColumnDefinition({ plaintextKind: EncryptedPlaintextKind.Text, purpose: null }, { isPrimary: true })],
            ["a reference", "a reference — ciphertext is random per write and matches nothing", (): unknown => new EncryptedColumnDefinition({ plaintextKind: EncryptedPlaintextKind.Text, purpose: null }, { reference: { target: () => teams.id, onDelete: null, onUpdate: null, deferrable: null } })],
            ["a unique constraint declared BEFORE encrypted()", "a unique constraint — ciphertext is random per write, so equal plaintexts never collide and the constraint constrains nothing", (): unknown => text().unique().encrypted()],
            ["an index declared BEFORE encrypted()", "an index — ciphertext is random per write, so an index over it serves no lookup", (): unknown => text().index().encrypted()],
            ["a generation expression declared BEFORE encrypted()", "a generation expression — the database would compute and store its value in the clear", (): unknown => text().generatedAs(lowerTeamName).encrypted()],
        ])("%s already recorded on the patch is refused by the CONSTRUCTOR — no chain order can smuggle it past", (_label, phrase, work) => {
            expect(captureSchemaDefinitionError(work).message).toContain(`an encrypted column cannot carry ${phrase}`);
        });

        test.each([
            ["before", (): string | null => text().comment("the one fact ciphertext carries").encrypted().commentText],
            ["after", (): string | null => text().encrypted().comment("the one fact ciphertext carries").commentText],
        ])("a comment declared %s encrypted() is allowed and kept — a comment describes the column, not its plaintext", (_label, read) => {
            expect(read()).toBe("the one fact ciphertext carries");
        });

        test.each([
            ["a default and a primary key", "a default", "a primary key", { defaultValue: { kind: "value", value: "x" }, isPrimary: true }],
            ["a primary key and a reference", "a primary key", "a reference", { isPrimary: true, reference: { target: () => teams.id, onDelete: null, onUpdate: null, deferrable: null } }],
            ["a reference and a unique constraint", "a reference", "a unique constraint", { reference: { target: () => teams.id, onDelete: null, onUpdate: null, deferrable: null }, isUnique: true }],
            ["a unique constraint and an index", "a unique constraint", "an index", { isUnique: true, isIndexed: true }],
            ["an index and a generation expression", "an index", "a generation expression", { isIndexed: true, generation: { expression: lowerTeamName, isStored: false } }],
            ["a unique constraint and a generation expression", "a unique constraint", "a generation expression", { isUnique: true, generation: { expression: lowerTeamName, isStored: false } }],
        ] as const)("a patch carrying %s reports the earlier fact — the constructor judges default, primary key, reference, unique, index, generation in that order", (_label, reported, notReported, patch) => {
            const error = captureSchemaDefinitionError(() => new EncryptedColumnDefinition({ plaintextKind: EncryptedPlaintextKind.Text, purpose: null }, patch));

            expect(error.message).toContain(`an encrypted column cannot carry ${reported}`);
            expect(error.message).not.toContain(`cannot carry ${notReported}`);
        });

        test("nullable() keeps the encrypted class rather than falling back to the plaintext family", () => {
            expect(text().encrypted().nullable()).toBeInstanceOf(EncryptedColumnDefinition);
        });

        test("the plaintext declaration's column-name override is carried onto the encrypted one", () => {
            expect(jsonb("payload").encrypted().columnName).toBe("payload");
        });

        test("an unset purpose reads null on the declaration — the column-bound default is derived at reference time", () => {
            expect(text().encrypted().purpose).toBeNull();
            expect(text().encrypted({ purpose: "p" }).purpose).toBe("p");
        });

        test("encryptionFor() derives the default purpose from the owner's SQL names", () => {
            expect(text().encrypted().encryptionFor({ schemaName: null, tableName: "users" }, "ssn")).toEqual({
                purpose: "database.column:users.ssn",
                plaintextKind: EncryptedPlaintextKind.Text,
            });
        });

        test("encryptionFor() qualifies the purpose with the schema when the owner declares one", () => {
            expect(text().encrypted().encryptionFor({ schemaName: "tenant_a", tableName: "users" }, "ssn").purpose)
                .toBe("database.column:tenant_a.users.ssn");
        });

        test("Regression: a dot inside an owner's name is escaped, so a table named `tenant.users` and `users` under the schema `tenant` derive DIFFERENT purposes", () => {
            // Postgres admits a dot in a quoted identifier; joined with
            // bare dots the two names read as one path, and a token
            // copied from one column decrypted as the other's.
            const dottedTable = text().encrypted().encryptionFor({ schemaName: null, tableName: "tenant.users" }, "secret").purpose;
            const qualified = text().encrypted().encryptionFor({ schemaName: "tenant", tableName: "users" }, "secret").purpose;

            expect(dottedTable).toBe("database.column:tenant\\.users.secret");
            expect(qualified).toBe("database.column:tenant.users.secret");
            expect(dottedTable).not.toBe(qualified);
        });

        test.each([
            ["a dot in the column name", { schemaName: null, tableName: "users" }, "a.b", "database.column:users.a\\.b"],
            ["a dot in the schema name", { schemaName: "tenant.a", tableName: "users" }, "secret", "database.column:tenant\\.a.users.secret"],
            ["a backslash in a name, which doubles so the escape itself stays unambiguous", { schemaName: null, tableName: "a\\b" }, "c", "database.column:a\\\\b.c"],
            ["a backslash before a dot — each character is escaped on its own", { schemaName: null, tableName: "a\\.b" }, "c", "database.column:a\\\\\\.b.c"],
        ])("%s is escaped in the derived purpose", (_label, owner, columnName, expected) => {
            expect(text().encrypted().encryptionFor(owner, columnName).purpose).toBe(expected);
        });

        test("a name holding neither a dot nor a backslash derives exactly the path it reads as — the escape changes nothing for conventional names", () => {
            expect(text().encrypted().encryptionFor({ schemaName: "tenant_a", tableName: "user_profiles" }, "ssn_number").purpose)
                .toBe("database.column:tenant_a.user_profiles.ssn_number");
        });

        test("an explicit purpose ignores the owner entirely — it is the stable escape hatch across renames", () => {
            expect(text().encrypted({ purpose: "pii.ssn" }).encryptionFor({ schemaName: "tenant_a", tableName: "users" }, "ssn").purpose)
                .toBe("pii.ssn");
        });

        test("the default prefix is declared once on the class, so the derivation has a single source", () => {
            expect(EncryptedColumnDefinition.DEFAULT_PURPOSE_PREFIX).toBe("database.column");
        });
    });

    describe("the remaining families", () => {
        test.each([
            ["boolean", ColumnFamily.Boolean, "boolean", (): { family: ColumnFamily; sqlType: string } => boolean()],
            ["bytea", ColumnFamily.Binary, "bytea", (): { family: ColumnFamily; sqlType: string } => bytea()],
            ["citext", ColumnFamily.Text, "citext", (): { family: ColumnFamily; sqlType: string } => citext()],
        ])("%s declares the %s family with SQL type %p", (_label, family, sqlType, build) => {
            expect(build().family).toBe(family);
            expect(build().sqlType).toBe(sqlType);
        });
    });
});
