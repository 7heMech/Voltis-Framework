import { describe, expect, test } from "bun:test";

import { ColumnNaming } from "@voltis/modules/Database/Types/ColumnNaming";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { TableDeclarationOptions } from "@voltis/modules/Database/Schema/Types/TableDeclarationOptions";

/**
 * Every table-level rule fires at DECLARATION — module load — so each
 * case here constructs a definition and reads what it refused or
 * resolved. The refusals are pinned by a phrase only their own guard
 * emits: `TableDefinition` runs several checks over the same
 * declaration, and "it threw" would pass for the wrong one.
 */

function captureSchemaDefinitionError(declaration: () => unknown): SchemaDefinitionError
{
    try
    {
        declaration();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(SchemaDefinitionError);

        return thrown as SchemaDefinitionError;
    }

    throw new Error("expected the declaration to throw SchemaDefinitionError, but it returned");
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

/**
 * Declaring through the class directly keeps the untyped shapes (a `$`
 * property, a NUL in a key) reachable without a cast at every call
 * site. It is deliberately NOT named `declare`: at statement position
 * that identifier is the TypeScript ambient-declaration modifier, and
 * a call to it is stripped by the transpiler rather than run.
 */
function declareTable(name: string, definitions: ColumnDefinitions, options: TableDeclarationOptions = {}): TableDefinition
{
    return new TableDefinition(name, definitions, options);
}

describe("TableDefinition", () => {
    describe("the naming rule is applied once, at declaration", () => {
        test.each([
            ["createdAt", "created_at"],
            ["teamId", "team_id"],
            ["userID", "user_id"],
            ["address2Line", "address2_line"],
            ["already_snake", "already_snake"],
            ["Name", "name"],
            ["a", "a"],
            ["value2", "value2"],
            ["HTTPServer", "http_server"],
            ["aB", "a_b"],
            ["ABc", "a_bc"],
        ])("toSnakeCase(%p) is %p", (propertyName, expectedColumnName) => {
            expect(TableDefinition.toSnakeCase(propertyName)).toBe(expectedColumnName);
        });

        test("a non-ASCII leading character is carried through untouched — the rule inserts separators between ASCII case changes only", () => {
            // U+1F642 SLIGHTLY SMILING FACE: no separator is inserted
            // before `Name`, because the rule looks for an ASCII letter
            // or digit on the left of the case change.
            expect(TableDefinition.toSnakeCase("\u{1F642}Name")).toBe("\u{1F642}name");
        });

        test("the rule runs over every property of a declaration, in declaration order", () => {
            const definition = declareTable("users", { id: serial(), createdAt: timestamptz(), teamId: integer() });

            expect(definition.columns.map((column) => [column.propertyName, column.columnName])).toEqual([
                ["id", "id"],
                ["createdAt", "created_at"],
                ["teamId", "team_id"],
            ]);
        });

        test("ColumnNaming.AsIs makes the property name the column name, camel case included", () => {
            const definition = declareTable("audit", { auditId: serial(), actorName: text() }, { columnNaming: ColumnNaming.AsIs });

            expect(definition.columnNaming).toBe(ColumnNaming.AsIs);
            expect(definition.columns.map((column) => column.columnName)).toEqual(["auditId", "actorName"]);
        });

        test("a per-column override outranks BOTH naming rules", () => {
            const snakeCased = declareTable("t", { happenedAt: timestamptz("occurred_at") });
            const asIs = declareTable("t", { happenedAt: timestamptz("occurred_at") }, { columnNaming: ColumnNaming.AsIs });

            expect(snakeCased.column("happenedAt").columnName).toBe("occurred_at");
            expect(asIs.column("happenedAt").columnName).toBe("occurred_at");
        });

        test("the resolved naming defaults to snake case when no option is given", () => {
            expect(declareTable("t", { a: text() }).columnNaming).toBe(ColumnNaming.SnakeCase);
        });
    });

    describe("the table's own identity", () => {
        test("the name, the schema and the columns are recorded as declared", () => {
            const definition = declareTable("users", { id: serial() }, { schema: "app" });

            expect(definition.name).toBe("users");
            expect(definition.schema).toBe("app");
        });

        test("an undeclared schema reads null, never an empty string", () => {
            expect(declareTable("users", { id: serial() }).schema).toBeNull();
        });

        test("an empty table name is refused by the table-name guard", () => {
            const error = captureSchemaDefinitionError(() => declareTable("", { a: text() }));

            expect(error.message).toContain("a table name must be a non-empty identifier without NUL characters");
            expect(error.tableName).toBe("");
            expect(error.columnName).toBeNull();
        });

        test("a NUL inside the table name is refused by the same guard — the startup packet splits on it", () => {
            const error = captureSchemaDefinitionError(() => declareTable("a\x00b", { a: text() }));

            expect(error.message).toContain("a table name must be a non-empty identifier without NUL characters");
            expect("a\x00b".charCodeAt(1)).toBe(0);
        });

        test("an empty schema name is refused by the SCHEMA guard, not the table-name one", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text() }, { schema: "" }));

            expect(error.message).toContain("a schema name must be a non-empty identifier without NUL characters");
            expect(error.tableName).toBe("t");
        });

        test("a NUL inside the schema name is refused by the schema guard", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text() }, { schema: "ap\x00p" }));

            expect(error.message).toContain("a schema name must be a non-empty identifier without NUL characters");
        });

        test("Regression: a '__proto__' table name is refused at declaration — the name is the default source alias, a nested row's key", () => {
            const error = captureSchemaDefinitionError(() => declareTable("__proto__", { a: text() }));

            expect(error.message).toContain("a table name cannot be '__proto__' — as a row key it would set the prototype, not a property");
            expect(error.tableName).toBe("__proto__");
        });

        test("Regression: a '__proto__' column property (a computed key — a literal one never becomes an own property) is refused at declaration", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { ["__proto__"]: text() } as never));

            expect(error.message).toContain("a column property cannot be '__proto__' — as a row key it would set the prototype, not a property");
            expect(error.columnName).toBe("__proto__");
        });

        test("Regression: a table declaring no columns is refused at declaration — it used to reach the first compile before failing", () => {
            const error = captureSchemaDefinitionError(() => declareTable("empty", {}));

            expect(error.message).toContain("a table needs at least one column — a select over it would have nothing to project");
            expect(error.tableName).toBe("empty");
            expect(error.columnName).toBeNull();
        });
    });

    describe("column property and column name refusals", () => {
        test("an empty property name is refused, and the error names the offending property", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { "": text() }));

            expect(error.message).toContain("a column property must be a non-empty name without NUL characters");
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBe("");
        });

        test("a NUL inside a property name is refused by the property guard", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { "a\x00b": text() }));

            expect(error.message).toContain("a column property must be a non-empty name without NUL characters");
            expect(error.columnName).toBe("a\x00b");
            expect("a\x00b".charCodeAt(1)).toBe(0);
        });

        test("a '$'-prefixed property is refused by its own guard — the prefix is the table reference's metadata namespace", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { $alias: text() }));

            expect(error.message).toContain("a column property may not start with '$' — the prefix is reserved for the table's metadata");
            expect(error.columnName).toBe("$alias");
        });

        test("an empty column-name override is refused by the COLUMN-NAME guard, and names the property it came from", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text("") }));

            expect(error.message).toContain("a column name must be a non-empty identifier without NUL characters");
            expect(error.columnName).toBe("a");
        });

        test("a NUL inside a column-name override is refused by the column-name guard", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text("x\x00y") }));

            expect(error.message).toContain("a column name must be a non-empty identifier without NUL characters");
            expect("x\x00y".charCodeAt(1)).toBe(0);
        });

        test("two properties resolving to one column name are refused, naming BOTH properties and the column", () => {
            // `userId` snake-cases to `user_id`, which the second
            // property already spells out: a silent collision would let
            // one column's value overwrite the other's.
            const error = captureSchemaDefinitionError(() => declareTable("t", { userId: integer(), user_id: integer() }));

            expect(error.message).toContain("properties 'userId' and 'user_id' both map to the column 'user_id'");
            expect(error.columnName).toBe("user_id");
        });

        test("a collision through an OVERRIDE is refused the same way", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { first: text("name"), second: text("name") }));

            expect(error.message).toContain("properties 'first' and 'second' both map to the column 'name'");
        });
    });

    describe("the primary key", () => {
        test(".primaryKey() on one column resolves to that property", () => {
            expect(declareTable("t", { id: serial().primaryKey(), name: text() }).primaryKey).toEqual(["id"]);
        });

        test(".primaryKey() implies not-null whichever order the modifiers are chained in", () => {
            const afterNullable = declareTable("t", { id: integer().nullable().primaryKey() });
            const beforeNullable = declareTable("t", { id: integer().primaryKey() });

            expect(afterNullable.column("id").definition.isNullable).toBe(false);
            expect(beforeNullable.column("id").definition.isNullable).toBe(false);
        });

        test("several flagged columns resolve to a composite key in declaration order", () => {
            const definition = declareTable("t", { b: integer().primaryKey(), a: integer().primaryKey() });

            expect(definition.primaryKey).toEqual(["b", "a"]);
        });

        test("the primaryKey setting declares a composite key in the order given", () => {
            expect(declareTable("t", { a: integer(), b: integer() }, { primaryKey: ["b", "a"] }).primaryKey).toEqual(["b", "a"]);
        });

        test("a table with neither form has an empty primary key, never a guessed one", () => {
            expect(declareTable("t", { a: integer() }).primaryKey).toEqual([]);
        });

        test("declaring the key BOTH ways is refused — the two would silently disagree", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: serial().primaryKey() }, { primaryKey: ["a"] }));

            expect(error.message).toContain("declare the primary key once — either .primaryKey() on a column or the primaryKey setting, not both");
            expect(error.columnName).toBeNull();
        });

        test("an empty primaryKey setting is refused by its own guard, not read as 'no key'", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: integer() }, { primaryKey: [] }));

            expect(error.message).toContain("the primaryKey setting needs at least one column");
        });

        test("a primaryKey setting naming an undeclared property is refused, naming it", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: integer() }, { primaryKey: ["b"] }));

            expect(error.message).toContain("the primaryKey setting names 'b', which is not a declared column");
            expect(error.columnName).toBe("b");
        });

        test("a primaryKey setting naming the same property twice is refused by the duplicate guard", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: integer(), b: integer() }, { primaryKey: ["a", "a"] }));

            expect(error.message).toContain("the primaryKey setting names a column twice");
        });
    });

    describe("column lookup", () => {
        test("column() hands back the resolved column, carrying its declaration by identity", () => {
            const declaration = text("email_address");
            const definition = declareTable("users", { email: declaration });
            const resolved = definition.column("email");

            expect(resolved.propertyName).toBe("email");
            expect(resolved.columnName).toBe("email_address");
            expect(resolved.definition).toBe(declaration);
        });

        test("column() on an undeclared property fails loud, naming the table and the property", () => {
            const error = captureQueryBuildError(() => declareTable("users", { id: serial() }).column("nickname"));

            expect(error.message).toContain("table 'users' declares no column 'nickname'");
        });

        test("hasColumn() answers without throwing, for a declared and an undeclared property alike", () => {
            const definition = declareTable("users", { id: serial() });

            expect(definition.hasColumn("id")).toBe(true);
            expect(definition.hasColumn("nickname")).toBe(false);
        });

        test("hasColumn() is false for an inherited object key — the lookup is a Map, so a prototype key is not a column", () => {
            const definition = declareTable("users", { id: serial() });

            expect(definition.hasColumn("constructor")).toBe(false);
            expect(definition.hasColumn("__proto__")).toBe(false);
        });

        test("a declaration whose keys are prototype names is resolved as ordinary columns — Object.entries reads own keys only", () => {
            // `constructor` is an ordinary property name here: the
            // resolution walks own entries, so no prototype member is
            // ever read as a declaration.
            const definition = declareTable("t", { constructor: text() });

            expect(definition.columns.map((column) => column.propertyName)).toEqual(["constructor"]);
            expect(definition.hasColumn("constructor")).toBe(true);
        });
    });
});
