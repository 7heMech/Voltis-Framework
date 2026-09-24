import { describe, expect, test } from "bun:test";

import { ArrayColumnDefinition } from "@voltis/modules/Database/Schema/Columns/ArrayColumnDefinition";
import { BinaryColumnDefinition } from "@voltis/modules/Database/Schema/Columns/BinaryColumnDefinition";
import { BigintColumnDefinition } from "@voltis/modules/Database/Schema/Columns/BigintColumnDefinition";
import { BooleanColumnDefinition } from "@voltis/modules/Database/Schema/Columns/BooleanColumnDefinition";
import { CheckConstraintDefinition } from "@voltis/modules/Database/Schema/Constraints/CheckConstraintDefinition";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DecimalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/DecimalColumnDefinition";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { EnumColumnDefinition } from "@voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import { ForeignKeyColumnsStep } from "@voltis/modules/Database/Schema/Constraints/ForeignKeyColumnsStep";
import { IdentityGeneration } from "@voltis/modules/Database/Types/IdentityGeneration";
import { IndexDefinition } from "@voltis/modules/Database/Schema/Constraints/IndexDefinition";
import { JsonColumnDefinition } from "@voltis/modules/Database/Schema/Columns/JsonColumnDefinition";
import { NumericColumnDefinition } from "@voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import { TableReference } from "@voltis/modules/Database/Schema/TableReference";
import { TemporalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import { TextColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import { TsVectorColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TsVectorColumnDefinition";
import { UniqueConstraintDefinition } from "@voltis/modules/Database/Schema/Constraints/UniqueConstraintDefinition";
import { ValuesSource } from "@voltis/modules/Database/Schema/ValuesSource";
import { VectorColumnDefinition } from "@voltis/modules/Database/Schema/Columns/VectorColumnDefinition";
import { alias } from "@voltis/modules/Database/Schema/Helpers/alias";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { bigserial } from "@voltis/modules/Database/Schema/Helpers/bigserial";
import { boolean } from "@voltis/modules/Database/Schema/Helpers/boolean";
import { bytea } from "@voltis/modules/Database/Schema/Helpers/bytea";
import { check } from "@voltis/modules/Database/Schema/Helpers/check";
import { citext } from "@voltis/modules/Database/Schema/Helpers/citext";
import { date } from "@voltis/modules/Database/Schema/Helpers/date";
import { doublePrecision } from "@voltis/modules/Database/Schema/Helpers/doublePrecision";
import { enumType } from "@voltis/modules/Database/Schema/Helpers/enumType";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { foreignKey } from "@voltis/modules/Database/Schema/Helpers/foreignKey";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { index } from "@voltis/modules/Database/Schema/Helpers/index";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { json } from "@voltis/modules/Database/Schema/Helpers/json";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { numeric } from "@voltis/modules/Database/Schema/Helpers/numeric";
import { real } from "@voltis/modules/Database/Schema/Helpers/real";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { smallint } from "@voltis/modules/Database/Schema/Helpers/smallint";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { time } from "@voltis/modules/Database/Schema/Helpers/time";
import { timestamp } from "@voltis/modules/Database/Schema/Helpers/timestamp";
import { timestamps } from "@voltis/modules/Database/Schema/Helpers/timestamps";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import { tsvector } from "@voltis/modules/Database/Schema/Helpers/tsvector";
import { unique } from "@voltis/modules/Database/Schema/Helpers/unique";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { uuidPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/uuidPrimaryKey";
import { valuesSource } from "@voltis/modules/Database/Schema/Helpers/valuesSource";
import { varchar } from "@voltis/modules/Database/Schema/Helpers/varchar";
import { vector } from "@voltis/modules/Database/Schema/Helpers/vector";
import type { ColumnDefault } from "@voltis/modules/Database/Schema/Types/ColumnDefault";
import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { ReferencedColumnIdentity } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * The declaration helpers are the userland surface of the schema DSL:
 * each is one lowercase function that builds one declaration class
 * with one family, one SQL type and one decode. This file is the
 * table that says which — a drifting helper would otherwise only show
 * up as a wrong cast several layers later.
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

type CountingReferenceThunk = {
    readonly thunk: () => ReferencedColumnIdentity;
    readonly callCount: () => number;
};

/**
 * A references() thunk that counts its calls — every helper stores it
 * uncalled, so a count that moves is a helper evaluating the target at
 * declaration, before the target table can exist.
 */
function countingReferenceThunk(): CountingReferenceThunk
{
    let calls = 0;

    return {
        thunk: (): ReferencedColumnIdentity => {
            calls += 1;

            return teams.id;
        },
        callCount: (): number => calls,
    };
}

/**
 * What a `now()` default records: the function NODE, never the
 * expression object it was built from.
 */
const NOW_DEFAULT: ColumnDefault = { kind: "expression", expression: { kind: "function", name: SqlFunctionName.Now, arguments: [] } };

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

        describe("the numeric-first overloads tell a leading number from a leading name by type", () => {
            test("time(precision, columnName?) records the fractional-seconds precision and the trailing column name", () => {
                const declaration = time(3, "wake_at");

                expect(declaration).toBeInstanceOf(TemporalColumnDefinition);
                expect(declaration.precision).toBe(3);
                expect(declaration.columnName).toBe("wake_at");
                expect(declaration.sqlType).toBe("time");
            });

            test("timestamp(precision) records the precision and no column name", () => {
                const declaration = timestamp(6);

                expect(declaration.precision).toBe(6);
                expect(declaration.columnName).toBeNull();
                expect(declaration.sqlType).toBe("timestamp");
            });

            test.each([
                ["time", (): { precision: number | null; columnName: string | null } => time(), (): { precision: number | null; columnName: string | null } => time("wake_at")],
                ["timestamp", (): { precision: number | null; columnName: string | null } => timestamp(), (): { precision: number | null; columnName: string | null } => timestamp("happened_at")],
                ["timestamptz", (): { precision: number | null; columnName: string | null } => timestamptz(), (): { precision: number | null; columnName: string | null } => timestamptz("created_at")],
            ])("%s() with no precision records null, and a string first argument is the column name with the precision still null", (_label, bare, named) => {
                expect(bare().precision).toBeNull();
                expect(bare().columnName).toBeNull();
                expect(named().precision).toBeNull();
                expect(named().columnName).not.toBeNull();
            });

            test("varchar(columnName) — a string first argument is the name, and the length stays null (unbounded)", () => {
                const declaration = varchar("legacy");

                expect(declaration.columnName).toBe("legacy");
                expect(declaration.maximumLength).toBeNull();
            });

            test("numeric(columnName) — a string first argument is the name, and both facts stay null", () => {
                const declaration = numeric("amount");

                expect(declaration.columnName).toBe("amount");
                expect(declaration.precision).toBeNull();
                expect(declaration.scale).toBeNull();
            });

            test("numeric(precision, columnName) versus numeric(precision, scale) — a string second argument is the name and the scale is 0; a number is the scale", () => {
                const named = numeric(10, "amount");
                const scaled = numeric(10, 2);

                expect(named.precision).toBe(10);
                expect(named.scale).toBe(0);
                expect(named.columnName).toBe("amount");
                expect(scaled.precision).toBe(10);
                expect(scaled.scale).toBe(2);
                expect(scaled.columnName).toBeNull();
            });
        });
    });

    describe("the convenience helpers — the conventional columns, spelled once", () => {
        describe("idPrimaryKey()", () => {
            test("is an int8 identity generated always, read as a number, and the primary key — the surrogate-key chain in one call", () => {
                const declaration = idPrimaryKey();

                expect(declaration).toBeInstanceOf(BigintColumnDefinition);
                expect(declaration.sqlType).toBe("int8");
                expect(declaration.declaredDecode).toBe(DeclaredDecode.Number);
                expect(declaration.identityGeneration).toBe(IdentityGeneration.Always);
                expect(declaration.isPrimary).toBe(true);
                expect(declaration.isNullable).toBe(false);
                expect(declaration.isGenerated).toBe(true);
                expect(declaration.defaultValue).toBeNull();
            });

            test("takes the column-name override, and records null without one", () => {
                expect(idPrimaryKey("legacy_id").columnName).toBe("legacy_id");
                expect(idPrimaryKey().columnName).toBeNull();
            });
        });

        describe("uuidPrimaryKey()", () => {
            test("is a uuid primary key defaulted to the server's uuidv7() — optional in an insert, never generated", () => {
                const declaration = uuidPrimaryKey();

                expect(declaration).toBeInstanceOf(TextColumnDefinition);
                expect(declaration.sqlType).toBe("uuid");
                expect(declaration.isPrimary).toBe(true);
                expect(declaration.isNullable).toBe(false);
                expect(declaration.defaultValue).toEqual({ kind: "expression", expression: { kind: "function", name: "uuidv7", arguments: [] } });
                expect(declaration.isGenerated).toBe(false);
                expect(declaration.identityGeneration).toBeNull();
            });

            test("takes the column-name override, and records null without one", () => {
                expect(uuidPrimaryKey("legacy_uuid").columnName).toBe("legacy_uuid");
                expect(uuidPrimaryKey().columnName).toBeNull();
            });
        });

        describe("foreignId()", () => {
            test("is an int8 read as a number, referencing the target with the thunk stored UNCALLED and every action null", () => {
                const target = countingReferenceThunk();
                const declaration = foreignId(target.thunk);

                expect(declaration).toBeInstanceOf(BigintColumnDefinition);
                expect(declaration.sqlType).toBe("int8");
                expect(declaration.declaredDecode).toBe(DeclaredDecode.Number);
                expect(declaration.isNullable).toBe(false);
                expect(declaration.reference).toEqual({ target: target.thunk, onDelete: null, onUpdate: null, deferrable: null });
                expect(declaration.reference?.target).toBe(target.thunk);
                expect(target.callCount()).toBe(0);
            });

            test("records the referential actions it is given", () => {
                const declaration = foreignId(() => teams.id, { onDelete: "set null", onUpdate: "restrict", deferrable: "initially deferred" });

                expect(declaration.reference?.onDelete).toBe("set null");
                expect(declaration.reference?.onUpdate).toBe("restrict");
                expect(declaration.reference?.deferrable).toBe("initially deferred");
            });

            test("a string second argument is the column name — the options are omitted", () => {
                const declaration = foreignId(() => teams.id, "team_id");

                expect(declaration.columnName).toBe("team_id");
                expect(declaration.reference?.onDelete).toBeNull();
            });

            test("options AND a column name record both — the name stays the last argument", () => {
                const declaration = foreignId(() => teams.id, { onDelete: "cascade" }, "team_id");

                expect(declaration.columnName).toBe("team_id");
                expect(declaration.reference?.onDelete).toBe("cascade");
                expect(declaration.reference?.onUpdate).toBeNull();
            });

            test("an action outside the vocabulary is refused through references()' own guard — the helper adds no vocabulary of its own", () => {
                const error = captureSchemaDefinitionError(() => foreignId(() => teams.id, { onDelete: "bogus" } as never));

                expect(error.message).toContain(
                    "references() takes onDelete and onUpdate of 'cascade', 'restrict', 'set null', 'set default' or 'no action' — received 'bogus'"
                );
            });

            test("nullable() keeps the int8 class and the reference — the optional-relation form", () => {
                const declaration = foreignId(() => teams.id).nullable();

                expect(declaration).toBeInstanceOf(BigintColumnDefinition);
                expect(declaration.isNullable).toBe(true);
                expect(declaration.reference).not.toBeNull();
            });
        });

        describe("timestamps()", () => {
            test("returns createdAt and updatedAt as not-null timestamptz(3) columns defaulted to the now() function node", () => {
                const columns = timestamps();

                expect(Object.keys(columns)).toEqual(["createdAt", "updatedAt"]);

                for (const declaration of [columns.createdAt, columns.updatedAt])
                {
                    expect(declaration).toBeInstanceOf(TemporalColumnDefinition);
                    expect(declaration.sqlType).toBe("timestamptz");
                    expect(declaration.precision).toBe(3);
                    expect(declaration.isNullable).toBe(false);
                    expect(declaration.defaultValue).toEqual(NOW_DEFAULT);
                    expect(declaration.columnName).toBeNull();
                }
            });

            test("hands back FRESH declarations on every call, and two distinct objects within one call — two tables never share a column object", () => {
                const first = timestamps();

                expect(first.createdAt).not.toBe(first.updatedAt);
                expect(timestamps().createdAt).not.toBe(timestamps().createdAt);
                expect(timestamps().updatedAt).not.toBe(timestamps().updatedAt);
            });
        });

        describe("softDeletes()", () => {
            test("returns deletedAt as a nullable timestamptz(3) column with no default — null while the row is live", () => {
                const columns = softDeletes();

                expect(Object.keys(columns)).toEqual(["deletedAt"]);
                expect(columns.deletedAt).toBeInstanceOf(TemporalColumnDefinition);
                expect(columns.deletedAt.sqlType).toBe("timestamptz");
                expect(columns.deletedAt.precision).toBe(3);
                expect(columns.deletedAt.isNullable).toBe(true);
                expect(columns.deletedAt.defaultValue).toBeNull();
            });

            test("hands back a FRESH declaration on every call", () => {
                expect(softDeletes().deletedAt).not.toBe(softDeletes().deletedAt);
            });
        });

        test("spread into table(), the audit columns resolve to created_at, updated_at and deleted_at under the naming rule", () => {
            const audited = table("audited", { id: idPrimaryKey(), ...timestamps(), ...softDeletes() });

            expect(audited.$definition.columns.map((column) => [column.propertyName, column.columnName])).toEqual([
                ["id", "id"],
                ["createdAt", "created_at"],
                ["updatedAt", "updated_at"],
                ["deletedAt", "deleted_at"],
            ]);
        });
    });

    describe("the table-level constraint helpers construct their declaration classes", () => {
        test("check(name, condition) is a CheckConstraintDefinition carrying the name and the condition's node", () => {
            const declaration = check("users_login_count_positive", users.loginCount.gt(0));

            expect(declaration).toBeInstanceOf(CheckConstraintDefinition);
            expect(declaration.name).toBe("users_login_count_positive");
            expect(declaration.condition.node).toMatchObject({ kind: "binary", operator: ">" });
        });

        test("unique(...columns) is a UniqueConstraintDefinition over the columns' nodes, distinct-nulls by default, unnamed", () => {
            const declaration = unique(users.email);

            expect(declaration).toBeInstanceOf(UniqueConstraintDefinition);
            expect(declaration.columns).toEqual([{ kind: "column", table: "users", column: "email", property: "email" }]);
            expect(declaration.nullsAreNotDistinct).toBe(false);
            expect(declaration.explicitName).toBeNull();
        });

        test("index(...items) is an IndexDefinition over the items' nodes — btree, non-unique, unconditional, unnamed", () => {
            const declaration = index(users.email);

            expect(declaration).toBeInstanceOf(IndexDefinition);
            expect(declaration.items).toEqual([{ expression: { kind: "column", table: "users", column: "email", property: "email" }, direction: null, nulls: null }]);
            expect(declaration.isUnique).toBe(false);
            expect(declaration.method).toBe("btree");
            expect(declaration.condition).toBeNull();
            expect(declaration.includedColumns).toEqual([]);
            expect(declaration.explicitName).toBeNull();
        });

        test("foreignKey(...columns) is a ForeignKeyColumnsStep over the columns' nodes — the half that waits for references()", () => {
            const step = foreignKey(users.teamId);

            expect(step).toBeInstanceOf(ForeignKeyColumnsStep);
            expect(step.columns).toEqual([{ kind: "column", table: "users", column: "team_id", property: "teamId" }]);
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

        test("table() passes the comment and connection settings through to the definition it builds", () => {
            const declared = table("widgets", { id: serial() }, { comment: "the widget catalogue", connection: "analytics" });

            expect(declared.$definition.comment).toBe("the widget catalogue");
            expect(declared.$definition.connection).toBe("analytics");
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
