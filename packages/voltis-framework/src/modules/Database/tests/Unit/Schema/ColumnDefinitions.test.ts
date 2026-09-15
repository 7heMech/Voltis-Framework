import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { EncryptedColumnDefinition } from "@voltis/modules/Database/Schema/Columns/EncryptedColumnDefinition";
import { EncryptedPlaintextKind } from "@voltis/modules/Database/Types/ColumnEncryption";
import { EnumColumnDefinition } from "@voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import { TemporalKind } from "@voltis/modules/Database/Schema/Types/TemporalKind";
import { TsVectorColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TsVectorColumnDefinition";
import { VectorColumnDefinition } from "@voltis/modules/Database/Schema/Columns/VectorColumnDefinition";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { bigserial } from "@voltis/modules/Database/Schema/Helpers/bigserial";
import { boolean } from "@voltis/modules/Database/Schema/Helpers/boolean";
import { bytea } from "@voltis/modules/Database/Schema/Helpers/bytea";
import { citext } from "@voltis/modules/Database/Schema/Helpers/citext";
import { date } from "@voltis/modules/Database/Schema/Helpers/date";
import { enumType } from "@voltis/modules/Database/Schema/Helpers/enumType";
import { doublePrecision } from "@voltis/modules/Database/Schema/Helpers/doublePrecision";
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
import { teams } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { vector } from "@voltis/modules/Database/Schema/Helpers/vector";
import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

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
        ])("%s declared AFTER encrypted() is refused", (_label, phrase, work) => {
            expect(captureSchemaDefinitionError(work).message).toContain(`an encrypted column cannot carry ${phrase}`);
        });

        test.each([
            ["a default", "a default — the database would store that plaintext in the clear", (): unknown => new EncryptedColumnDefinition({ plaintextKind: EncryptedPlaintextKind.Text, purpose: null }, { defaultValue: { kind: "value", value: "x" } })],
            ["a primary key", "a primary key — ciphertext is random per write and identifies nothing", (): unknown => new EncryptedColumnDefinition({ plaintextKind: EncryptedPlaintextKind.Text, purpose: null }, { isPrimary: true })],
            ["a reference", "a reference — ciphertext is random per write and matches nothing", (): unknown => new EncryptedColumnDefinition({ plaintextKind: EncryptedPlaintextKind.Text, purpose: null }, { reference: { target: () => teams.id, onDelete: null, onUpdate: null, deferrable: null } })],
        ])("%s already recorded on the patch is refused by the CONSTRUCTOR — no chain order can smuggle it past", (_label, phrase, work) => {
            expect(captureSchemaDefinitionError(work).message).toContain(`an encrypted column cannot carry ${phrase}`);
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
