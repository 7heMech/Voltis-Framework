import { describe, expect, test } from "bun:test";

import { ArrayColumnDefinition } from "@voltis/modules/Database/Schema/Columns/ArrayColumnDefinition";
import { BinaryColumnDefinition } from "@voltis/modules/Database/Schema/Columns/BinaryColumnDefinition";
import { BigintColumnDefinition } from "@voltis/modules/Database/Schema/Columns/BigintColumnDefinition";
import { BooleanColumnDefinition } from "@voltis/modules/Database/Schema/Columns/BooleanColumnDefinition";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DecimalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/DecimalColumnDefinition";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { EnumColumnDefinition } from "@voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import { JsonColumnDefinition } from "@voltis/modules/Database/Schema/Columns/JsonColumnDefinition";
import { NumericColumnDefinition } from "@voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import { TableReference } from "@voltis/modules/Database/Schema/TableReference";
import { TemporalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import { TextColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import { TsVectorColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TsVectorColumnDefinition";
import { ValuesSource } from "@voltis/modules/Database/Schema/ValuesSource";
import { VectorColumnDefinition } from "@voltis/modules/Database/Schema/Columns/VectorColumnDefinition";
import { alias } from "@voltis/modules/Database/Schema/Helpers/alias";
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
import { numeric } from "@voltis/modules/Database/Schema/Helpers/numeric";
import { real } from "@voltis/modules/Database/Schema/Helpers/real";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { smallint } from "@voltis/modules/Database/Schema/Helpers/smallint";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { time } from "@voltis/modules/Database/Schema/Helpers/time";
import { timestamp } from "@voltis/modules/Database/Schema/Helpers/timestamp";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import { tsvector } from "@voltis/modules/Database/Schema/Helpers/tsvector";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { valuesSource } from "@voltis/modules/Database/Schema/Helpers/valuesSource";
import { varchar } from "@voltis/modules/Database/Schema/Helpers/varchar";
import { vector } from "@voltis/modules/Database/Schema/Helpers/vector";
import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/**
 * The declaration helpers are the userland surface of the schema DSL:
 * each is one lowercase function that builds one declaration class
 * with one family, one SQL type and one decode. This file is the
 * table that says which — a drifting helper would otherwise only show
 * up as a wrong cast several layers later.
 */

type AnyColumnDefinition = ColumnDefinition<ColumnState, ColumnFamily, string>;

type HelperExpectation = {
    readonly declarationClass: abstract new (...parameters: never[]) => AnyColumnDefinition;
    readonly family: ColumnFamily;
    readonly sqlType: string;
    readonly decode: DeclaredDecode;
    readonly build: (columnName?: string) => AnyColumnDefinition;
};

const COLUMN_HELPERS: readonly (readonly [string, HelperExpectation])[] = [
    ["smallint", { declarationClass: NumericColumnDefinition, family: ColumnFamily.Numeric, sqlType: "int2", decode: DeclaredDecode.None, build: smallint }],
    ["integer", { declarationClass: NumericColumnDefinition, family: ColumnFamily.Numeric, sqlType: "int4", decode: DeclaredDecode.None, build: integer }],
    ["serial", { declarationClass: NumericColumnDefinition, family: ColumnFamily.Numeric, sqlType: "serial", decode: DeclaredDecode.None, build: serial }],
    ["real", { declarationClass: NumericColumnDefinition, family: ColumnFamily.Numeric, sqlType: "float4", decode: DeclaredDecode.None, build: real }],
    ["doublePrecision", { declarationClass: NumericColumnDefinition, family: ColumnFamily.Numeric, sqlType: "float8", decode: DeclaredDecode.None, build: doublePrecision }],
    ["numeric", { declarationClass: DecimalColumnDefinition, family: ColumnFamily.Numeric, sqlType: "numeric", decode: DeclaredDecode.None, build: numeric }],
    ["bigint", { declarationClass: BigintColumnDefinition, family: ColumnFamily.Numeric, sqlType: "int8", decode: DeclaredDecode.None, build: bigint }],
    ["bigserial", { declarationClass: BigintColumnDefinition, family: ColumnFamily.Numeric, sqlType: "bigserial", decode: DeclaredDecode.None, build: bigserial }],
    ["text", { declarationClass: TextColumnDefinition, family: ColumnFamily.Text, sqlType: "text", decode: DeclaredDecode.None, build: text }],
    ["varchar", { declarationClass: TextColumnDefinition, family: ColumnFamily.Text, sqlType: "varchar", decode: DeclaredDecode.None, build: varchar }],
    ["citext", { declarationClass: TextColumnDefinition, family: ColumnFamily.Text, sqlType: "citext", decode: DeclaredDecode.None, build: citext }],
    ["uuid", { declarationClass: TextColumnDefinition, family: ColumnFamily.Text, sqlType: "uuid", decode: DeclaredDecode.None, build: uuid }],
    ["boolean", { declarationClass: BooleanColumnDefinition, family: ColumnFamily.Boolean, sqlType: "boolean", decode: DeclaredDecode.None, build: boolean }],
    ["bytea", { declarationClass: BinaryColumnDefinition, family: ColumnFamily.Binary, sqlType: "bytea", decode: DeclaredDecode.None, build: bytea }],
    ["date", { declarationClass: TemporalColumnDefinition, family: ColumnFamily.Temporal, sqlType: "date", decode: DeclaredDecode.None, build: date }],
    ["time", { declarationClass: TemporalColumnDefinition, family: ColumnFamily.Temporal, sqlType: "time", decode: DeclaredDecode.None, build: time }],
    ["timestamp", { declarationClass: TemporalColumnDefinition, family: ColumnFamily.Temporal, sqlType: "timestamp", decode: DeclaredDecode.None, build: timestamp }],
    ["timestamptz", { declarationClass: TemporalColumnDefinition, family: ColumnFamily.Temporal, sqlType: "timestamptz", decode: DeclaredDecode.None, build: timestamptz }],
    ["json", { declarationClass: JsonColumnDefinition, family: ColumnFamily.Jsonb, sqlType: "json", decode: DeclaredDecode.None, build: json }],
    ["jsonb", { declarationClass: JsonColumnDefinition, family: ColumnFamily.Jsonb, sqlType: "jsonb", decode: DeclaredDecode.None, build: jsonb }],
    ["tsvector", { declarationClass: TsVectorColumnDefinition, family: ColumnFamily.Fulltext, sqlType: "tsvector", decode: DeclaredDecode.None, build: tsvector }],
];

describe("the schema declaration helpers", () => {
    describe("each helper builds one declaration class with one family, SQL type and decode", () => {
        test.each(COLUMN_HELPERS)("%s()", (_helperName, expectation) => {
            const declaration = expectation.build();

            expect(declaration).toBeInstanceOf(expectation.declarationClass);
            expect(declaration.family).toBe(expectation.family);
            expect(declaration.sqlType).toBe(expectation.sqlType);
            expect(declaration.declaredDecode).toBe(expectation.decode);
        });

        test.each(COLUMN_HELPERS)("%s() takes an optional column-name override, and records null without one", (_helperName, expectation) => {
            expect(expectation.build("legacy_name").columnName).toBe("legacy_name");
            expect(expectation.build().columnName).toBeNull();
        });
    });

    describe("the helpers that take their own arguments", () => {
        test("vector(dimensions, columnName?) records both, and declares the vector decode", () => {
            const declaration = vector(3, "embedding_vector");

            expect(declaration).toBeInstanceOf(VectorColumnDefinition);
            expect(declaration.dimensions).toBe(3);
            expect(declaration.columnName).toBe("embedding_vector");
            expect(declaration.declaredDecode).toBe(DeclaredDecode.Vector);
        });

        test("enumType(typeName, values) records the type and its values — and takes NO column-name argument", () => {
            const declaration = enumType("app.role", ["free", "pro"]);

            expect(declaration).toBeInstanceOf(EnumColumnDefinition);
            expect(declaration.enumType).toEqual({ typeName: "role", schemaName: "app" });
            expect(declaration.values).toEqual(["free", "pro"]);
            expect(declaration.columnName).toBeNull();
        });

        test("an enum declaration is reusable — the same object can be declared on two tables", () => {
            const role = enumType("role", ["free", "pro"]);
            const first = table("first", { role });
            const second = table("second", { role });

            expect(first.$definition.column("role").definition).toBe(role);
            expect(second.$definition.column("role").definition).toBe(role);
        });

        test("varchar(length, columnName?) records the length and the trailing column name, leaving the SQL type bare", () => {
            const declaration = varchar(255, "legacy");

            expect(declaration).toBeInstanceOf(TextColumnDefinition);
            expect(declaration.maximumLength).toBe(255);
            expect(declaration.columnName).toBe("legacy");
            expect(declaration.sqlType).toBe("varchar");
            expect(varchar().maximumLength).toBeNull();
        });

        test("numeric(precision, scale, columnName?) records both, and numeric(precision) records a scale of 0", () => {
            const declaration = numeric(10, 2, "unit_price");

            expect(declaration).toBeInstanceOf(DecimalColumnDefinition);
            expect(declaration.precision).toBe(10);
            expect(declaration.scale).toBe(2);
            expect(declaration.columnName).toBe("unit_price");
            expect(declaration.sqlType).toBe("numeric");
            expect(numeric(10).scale).toBe(0);
            expect(numeric(10, "amount").columnName).toBe("amount");
            expect(numeric().precision).toBeNull();
            expect(numeric().scale).toBeNull();
        });

        test("timestamptz(precision, columnName?) records the fractional-seconds precision and the trailing column name, leaving the SQL type bare", () => {
            const declaration = timestamptz(3, "created_at");

            expect(declaration).toBeInstanceOf(TemporalColumnDefinition);
            expect(declaration.precision).toBe(3);
            expect(declaration.columnName).toBe("created_at");
            expect(declaration.sqlType).toBe("timestamptz");
            expect(timestamptz().precision).toBeNull();
        });

        test("array() lifts a scalar declaration into the array family", () => {
            expect(integer().array()).toBeInstanceOf(ArrayColumnDefinition);
            expect(integer().array().family).toBe(ColumnFamily.Array);
        });
    });

    describe("the source helpers", () => {
        test("table() returns a table reference over a definition built from exactly the given declarations", () => {
            const declared = table("widgets", { id: serial().primaryKey(), label: text() });

            expect(declared).toBeInstanceOf(TableReference);
            expect(declared.$name).toBe("widgets");
            expect(declared.$alias).toBe("widgets");
            expect(declared.$definition.columns.map((column) => column.propertyName)).toEqual(["id", "label"]);
        });

        test("table() names the reference after the table, so an unaliased query qualifies columns by table name", () => {
            expect(table("widgets", { id: serial() }).id.$table).toBe("widgets");
        });

        test("alias() returns a second reference over the SAME definition", () => {
            const aliased = alias(users, "u");

            expect(aliased).toBeInstanceOf(TableReference);
            expect(aliased.$definition).toBe(users.$definition);
        });

        test("valuesSource() returns a values source carrying its alias and its columns", () => {
            const source = valuesSource("incoming", { sku: text(), quantity: integer() }, [{ sku: "a-1", quantity: 2 }]);

            expect(source).toBeInstanceOf(ValuesSource);
            expect(source.$alias).toBe("incoming");
            expect(source.$columns.map((column) => column.$column)).toEqual(["sku", "quantity"]);
        });
    });
});
