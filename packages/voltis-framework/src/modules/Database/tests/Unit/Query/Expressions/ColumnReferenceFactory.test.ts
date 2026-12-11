import { describe, expect, test } from "bun:test";

import { ArrayColumn } from "#voltis/modules/Database/Query/Expressions/Columns/ArrayColumn";
import { BinaryColumn } from "#voltis/modules/Database/Query/Expressions/Columns/BinaryColumn";
import { BooleanColumn } from "#voltis/modules/Database/Query/Expressions/Columns/BooleanColumn";
import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { ColumnReferenceFactory } from "#voltis/modules/Database/Query/Expressions/Columns/ColumnReferenceFactory";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { EncryptedColumn } from "#voltis/modules/Database/Query/Expressions/Columns/EncryptedColumn";
import { EnumColumn } from "#voltis/modules/Database/Query/Expressions/Columns/EnumColumn";
import { JsonColumn } from "#voltis/modules/Database/Query/Expressions/Columns/JsonColumn";
import { JsonLeafColumn } from "#voltis/modules/Database/Query/Expressions/Columns/JsonLeafColumn";
import { NumericColumn } from "#voltis/modules/Database/Query/Expressions/Columns/NumericColumn";
import { NumericColumnDefinition } from "#voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import { OpaqueColumn } from "#voltis/modules/Database/Query/Expressions/Columns/OpaqueColumn";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SchemaDefinitionError } from "#voltis/modules/Database/Errors/SchemaDefinitionError";
import { TemporalColumn } from "#voltis/modules/Database/Query/Expressions/Columns/TemporalColumn";
import { TemporalKind } from "#voltis/modules/Database/Schema/Types/TemporalKind";
import { TextColumn } from "#voltis/modules/Database/Query/Expressions/Columns/TextColumn";
import { TsVectorColumn } from "#voltis/modules/Database/Query/Expressions/Columns/TsVectorColumn";
import { VectorColumn } from "#voltis/modules/Database/Query/Expressions/Columns/VectorColumn";
import { boolean } from "#voltis/modules/Database/Schema/Helpers/boolean";
import { bytea } from "#voltis/modules/Database/Schema/Helpers/bytea";
import { enumType } from "#voltis/modules/Database/Schema/Helpers/enumType";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { json } from "#voltis/modules/Database/Schema/Helpers/json";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { sql } from "#voltis/modules/Database/Query/Helpers/sql";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import { tsvector } from "#voltis/modules/Database/Schema/Helpers/tsvector";
import { users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";
import { vector } from "#voltis/modules/Database/Schema/Helpers/vector";
import type { ColumnDefinition } from "#voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";

/**
 * Which column class a declaration becomes, and which facts travel
 * with it. Dispatch is by family LITERAL and fail-closed: a family
 * whose declaration class does not match is refused rather than built
 * with the wrong facts, because a text column silently built without
 * its pattern-operator flag would offer operators the type does not
 * have.
 */

const IDENTITY = { tableAlias: "t", propertyName: "c", columnName: "c" };
const OWNER = { schemaName: null, tableName: "t" };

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

    throw new Error("expected the call to throw SchemaDefinitionError, but it returned");
}

function captureQueryBuildError(work: () => unknown): QueryBuildError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(QueryBuildError);

        return thrown as QueryBuildError;
    }

    throw new Error("expected the call to throw QueryBuildError, but it returned");
}

function referenceFor(definition: ColumnDefinition<ColumnState, ColumnFamily, string>): unknown
{
    return ColumnReferenceFactory.create(IDENTITY, definition, OWNER);
}

describe("ColumnReferenceFactory", () => {
    describe("create() — one class per declared family", () => {
        test.each([
            ["text", TextColumn, (): ColumnDefinition<ColumnState, ColumnFamily, string> => text()],
            ["uuid", TextColumn, (): ColumnDefinition<ColumnState, ColumnFamily, string> => uuid()],
            ["integer", NumericColumn, (): ColumnDefinition<ColumnState, ColumnFamily, string> => integer()],
            ["enum", EnumColumn, (): ColumnDefinition<ColumnState, ColumnFamily, string> => enumType("role", ["admin"])],
            ["boolean", BooleanColumn, (): ColumnDefinition<ColumnState, ColumnFamily, string> => boolean()],
            ["timestamptz", TemporalColumn, (): ColumnDefinition<ColumnState, ColumnFamily, string> => timestamptz()],
            ["jsonb", JsonColumn, (): ColumnDefinition<ColumnState, ColumnFamily, string> => jsonb()],
            ["json", JsonColumn, (): ColumnDefinition<ColumnState, ColumnFamily, string> => json()],
            ["bytea", BinaryColumn, (): ColumnDefinition<ColumnState, ColumnFamily, string> => bytea()],
            ["an array", ArrayColumn, (): ColumnDefinition<ColumnState, ColumnFamily, string> => integer().array()],
            ["vector", VectorColumn, (): ColumnDefinition<ColumnState, ColumnFamily, string> => vector(3)],
            ["tsvector", TsVectorColumn, (): ColumnDefinition<ColumnState, ColumnFamily, string> => tsvector()],
            ["encrypted", EncryptedColumn, (): ColumnDefinition<ColumnState, ColumnFamily, string> => text().encrypted()],
        ])("a %s declaration becomes its own column class", (_label, columnClass, build) => {
            expect(referenceFor(build())).toBeInstanceOf(columnClass);
        });

        test("a text column carries its pattern-operator flag, so uuid loses the operators the type lacks", () => {
            expect(captureQueryBuildError(() => (referenceFor(uuid()) as never as { like(pattern: string): unknown }).like("a%")).message)
                .toContain("pattern operators are not available on a uuid column");
        });

        test("an enum column carries the parsed type identity", () => {
            expect((referenceFor(enumType("app.role", ["admin"])) as never as { readonly enumType: unknown }).enumType)
                .toEqual({ typeName: "role", schemaName: "app" });
        });

        test("a temporal column carries its kind", () => {
            expect((referenceFor(timestamptz()) as never as { readonly temporalKind: TemporalKind }).temporalKind).toBe(TemporalKind.Instant);
        });

        test("a jsonb column carries the full operator surface while a json one does not", () => {
            expect((referenceFor(jsonb()) as never as { readonly supportsJsonbOperators: boolean }).supportsJsonbOperators).toBe(true);
            expect((referenceFor(json()) as never as { readonly supportsJsonbOperators: boolean }).supportsJsonbOperators).toBe(false);
        });

        test("a vector column carries its declared dimension count", () => {
            expect((referenceFor(vector(3)) as never as { readonly declaredDimensions: number }).declaredDimensions).toBe(3);
        });

        test("a full-text column carries its declared configuration", () => {
            expect((referenceFor(tsvector().configuration("english")) as never as { readonly configuration: string | null }).configuration)
                .toBe("english");
        });

        test("an encrypted column carries the cipher facts derived from its owner", () => {
            expect((referenceFor(text().encrypted()) as EncryptedColumn<string, string, ColumnState, string>).encryption)
                .toEqual({ purpose: "database.column:t.c", plaintextKind: "text" });
        });
    });

    describe("create() is fail-closed", () => {
        test("a family whose declaration class disagrees is refused rather than built with the wrong facts", () => {
            const liar = new NumericColumnDefinition("int4", {});

            Object.defineProperty(liar, "family", { value: ColumnFamily.Text });

            const error = captureSchemaDefinitionError(() => referenceFor(liar as never));

            expect(error.message).toContain("the 'text' family expects its own declaration class");
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBe("c");
        });

        test("an unknown family is refused, naming it", () => {
            const stranger = new NumericColumnDefinition("int4", {});

            Object.defineProperty(stranger, "family", { value: "nonsense" });

            expect(captureSchemaDefinitionError(() => referenceFor(stranger as never)).message)
                .toContain("unknown column family 'nonsense'");
        });
    });

    describe("deriveFrom() — a named query's column takes its facts from the expression that produced it", () => {
        test.each([
            ["a text expression", TextColumn, (): unknown => users.email],
            ["an enum expression", EnumColumn, (): unknown => users.plan],
            ["a jsonb expression", JsonColumn, (): unknown => users.meta],
            ["an encrypted expression", EncryptedColumn, (): unknown => users.journal],
        ])("%s derives its own class", (_label, columnClass, source) => {
            expect(ColumnReferenceFactory.deriveFrom(IDENTITY, source() as never)).toBeInstanceOf(columnClass);
        });

        test("an OPAQUE expression — a raw fragment selected under an alias — derives an opaque column with equality and null tests only", () => {
            const derived = ColumnReferenceFactory.deriveFrom(IDENTITY, sql`lower(${users.email})` as never);

            expect(derived).toBeInstanceOf(OpaqueColumn);
            expect(derived.family).toBe(ColumnFamily.Opaque);
            expect((derived as { readonly $table: string }).$table).toBe(IDENTITY.tableAlias);
            expect((derived as { readonly $column: string }).$column).toBe(IDENTITY.propertyName);
            expect(derived.eq("x" as never).node).toMatchObject({ kind: "binary", operator: "=" });
        });

        test("a JSON LEAF derives a leaf column, so it keeps comparing as a leaf rather than as a document", () => {
            expect(ColumnReferenceFactory.deriveFrom(IDENTITY, users.meta.field("age") as never)).toBeInstanceOf(JsonLeafColumn);
        });

        test("a json source keeps its narrowed surface through the derivation", () => {
            const derived = ColumnReferenceFactory.deriveFrom(IDENTITY, users.doc as never) as never as { readonly supportsJsonbOperators: boolean };

            expect(derived.supportsJsonbOperators).toBe(false);
        });

        test("the derived column carries the source's decode and cipher facts", () => {
            const derived = ColumnReferenceFactory.deriveFrom(IDENTITY, users.bigCountNumber as never);

            expect((derived as { readonly decode: DeclaredDecode }).decode).toBe(DeclaredDecode.Number);
            expect((ColumnReferenceFactory.deriveFrom(IDENTITY, users.journal as never) as { readonly encryption: unknown }).encryption)
                .toEqual(users.journal.encryption);
        });

        test("an enum-typed source that carries no enum type is refused, naming the column", () => {
            const typeless = {
                family: ColumnFamily.Enum,
                decode: DeclaredDecode.None,
                encryption: null,
                node: { kind: "bind", value: 1, castTo: null },
                referencedAliases: [],
                isNeverNull: false,
            };

            const error = captureQueryBuildError(() => ColumnReferenceFactory.deriveFrom(IDENTITY, typeless as never));

            expect(error.message).toContain("the column 'c' of 't' is enum-typed but the expression that produced it carries no enum type");
        });
    });
});
