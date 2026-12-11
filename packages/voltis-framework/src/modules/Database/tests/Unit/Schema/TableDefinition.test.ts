import { describe, expect, test } from "bun:test";

import { BinaryOperator } from "#voltis/modules/Database/Query/Ast/BinaryOperator";
import { ColumnNaming } from "#voltis/modules/Database/Types/ColumnNaming";
import { IndexMethod } from "#voltis/modules/Database/Types/IndexMethod";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SchemaDefinitionError } from "#voltis/modules/Database/Errors/SchemaDefinitionError";
import { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";
import { check } from "#voltis/modules/Database/Schema/Helpers/check";
import { foreignKey } from "#voltis/modules/Database/Schema/Helpers/foreignKey";
import { index } from "#voltis/modules/Database/Schema/Helpers/index";
import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import { bigserial } from "#voltis/modules/Database/Schema/Helpers/bigserial";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { now } from "#voltis/modules/Database/Query/Helpers/now";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { smallint } from "#voltis/modules/Database/Schema/Helpers/smallint";
import { softDeletes } from "#voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { teams } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamp } from "#voltis/modules/Database/Schema/Helpers/timestamp";
import { timestamps } from "#voltis/modules/Database/Schema/Helpers/timestamps";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import { unique } from "#voltis/modules/Database/Schema/Helpers/unique";
import type { ColumnDefinitions } from "#voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { Fresh } from "#voltis/modules/Database/Schema/Types/Fresh";
import type { ReferencedColumn, ReferencesThunk } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { TableConstraints } from "#voltis/modules/Database/Schema/Types/TableConstraints";
import type { TableDeclarationOptions } from "#voltis/modules/Database/Schema/Types/TableDeclarationOptions";
import type { TextColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TextColumnDefinition";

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

/**
 * A `references()` thunk to `teams.id` that counts its calls: a
 * declaration stores the thunk uncalled, and the lifted foreign key's
 * `target()` is the one place it is meant to run — so the count is
 * the proof of when it ran.
 */
class CountedReferenceThunk
{
    public calls: number = 0;

    public readonly thunk: ReferencesThunk = (): ReferencedColumn =>
    {
        this.calls += 1;

        return teams.id;
    };
}

/**
 * The table level of a table declared without any callback — what
 * `withConstraints()` receives from an all-empty resolution.
 */
const NO_TABLE_LEVEL_CONSTRAINTS: TableConstraints = {
    indexes: [],
    uniqueConstraints: [],
    checkConstraints: [],
    foreignKeys: [],
};

/**
 * The two remedies the distinct-name guard closes its message with,
 * chosen by the colliding NAME: the column one when a fact lifted
 * from a column's own `unique()` / `index()` / `references()` is one
 * of the two colliding declarations — the declaration a reader is
 * least likely to have in view — and the neutral one when neither is
 * (two table-level declarations, or one against the primary key).
 * Each case pins the whole tail so the wrong remedy cannot pass.
 */
const COLUMN_FACT_REMEDY = "— a column's own unique()/index()/references() already declares one; drop one of the two or name one explicitly with .name('…')";
const NEUTRAL_REMEDY = "— drop one of the two, or give one a different name";

/**
 * The names a definition holds, list by list — the shape every
 * "untouched" assertion compares.
 */
type ConstraintNames = {
    readonly indexes: readonly string[];
    readonly uniques: readonly string[];
    readonly checks: readonly string[];
    readonly foreignKeys: readonly string[];
};

function constraintNamesOf(definition: TableDefinition): ConstraintNames
{
    return {
        indexes: definition.indexes.map((entry) => entry.name),
        uniques: definition.uniqueConstraints.map((entry) => entry.name),
        checks: definition.checkConstraints.map((entry) => entry.name),
        foreignKeys: definition.foreignKeys.map((entry) => entry.name),
    };
}

/**
 * A table-level set as the resolver would hand it back — plain
 * data, one entry per list — declared once so every case reads
 * the same appended entries.
 */
function tableLevelConstraints(): TableConstraints
{
    return {
        indexes: [{
            name: "t_id_email_idx",
            items: [
                { expression: { kind: "column", table: "t", column: "id", property: "id" }, direction: null, nulls: null },
                { expression: { kind: "column", table: "t", column: "email", property: "email" }, direction: "desc", nulls: null },
            ],
            isUnique: true,
            method: IndexMethod.Btree,
            condition: null,
            includedColumns: [],
        }],
        uniqueConstraints: [{
            name: "t_id_email_key",
            columns: [{ propertyName: "id", columnName: "id" }, { propertyName: "email", columnName: "email" }],
            nullsAreNotDistinct: true,
        }],
        checkConstraints: [{
            name: "t_email_present",
            condition: {
                kind: "binary",
                operator: BinaryOperator.NotEqual,
                left: { kind: "column", table: "t", column: "email", property: "email" },
                right: { kind: "bind", value: "", castTo: null },
            },
        }],
        foreignKeys: [{
            name: "t_id_fkey",
            columns: [{ propertyName: "id", columnName: "id" }],
            target: () => [teams.id],
            onDelete: "restrict",
            onUpdate: null,
            deferrable: null,
        }],
    };
}

/**
 * The definition every `withConstraints()` case extends: a keyed,
 * commented table under a schema whose `email` column lifts a unique
 * and an index, and whose `teamId` carries the counted thunk. The
 * email declaration is handed back beside it so a case can assert
 * the extended definition holds it by identity.
 */
function declareOriginal(probe: CountedReferenceThunk): { readonly original: TableDefinition; readonly emailDeclaration: TextColumnDefinition<Fresh<string>, "text"> }
{
    const emailDeclaration = text().unique().index();
    const original = declareTable(
        "t",
        { id: serial().primaryKey(), email: emailDeclaration, teamId: integer().references(probe.thunk) },
        { schema: "app", comment: "Registered accounts", connection: "analytics" }
    );

    return { original, emailDeclaration };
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

        test("the primaryKey option declares a composite key in the order given", () => {
            expect(declareTable("t", { a: integer(), b: integer() }, { primaryKey: ["b", "a"] }).primaryKey).toEqual(["b", "a"]);
        });

        test("a table with neither form has an empty primary key, never a guessed one", () => {
            expect(declareTable("t", { a: integer() }).primaryKey).toEqual([]);
        });

        test("declaring the key BOTH ways is refused — the two would silently disagree", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: serial().primaryKey() }, { primaryKey: ["a"] }));

            expect(error.message).toContain("declare the primary key once — either .primaryKey() on a column or the primaryKey option, not both");
            expect(error.columnName).toBeNull();
        });

        test("an empty primaryKey option is refused by its own guard, not read as 'no key'", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: integer() }, { primaryKey: [] }));

            expect(error.message).toContain("the primaryKey option needs at least one column");
        });

        test("a primaryKey option naming an undeclared property is refused, naming it", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: integer() }, { primaryKey: ["b"] }));

            expect(error.message).toContain("the primaryKey option names 'b', which is not a declared column");
            expect(error.columnName).toBe("b");
        });

        test("a primaryKey option naming the same property twice is refused by the duplicate guard", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: integer(), b: integer() }, { primaryKey: ["a", "a"] }));

            expect(error.message).toContain("the primaryKey option names a column twice");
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

    describe("the softDeletes option", () => {
        test("true means the deletedAt column softDeletes() declares", () => {
            const definition = declareTable("t", { a: text(), ...softDeletes() }, { softDeletes: true });

            expect(definition.softDeleteColumn).toBe("deletedAt");
        });

        test("a string names a column declared another way", () => {
            const definition = declareTable("t", { a: text(), archivedAt: timestamptz(3).nullable() }, { softDeletes: "archivedAt" });

            expect(definition.softDeleteColumn).toBe("archivedAt");
        });

        test("a deletedAt column alone turns nothing on: without the option every row stays live", () => {
            expect(declareTable("t", { a: text(), ...softDeletes() }).softDeleteColumn).toBeNull();
        });

        test("true on a table that declares no deletedAt column is refused, naming the fix", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text() }, { softDeletes: true }));

            expect(error.message).toContain(
                "the softDeletes option is true, which means the deletedAt column softDeletes() declares, and no " +
                "deletedAt column is declared; spread ...softDeletes() into the columns, or name the column that " +
                "marks a row retired"
            );
            expect([error.tableName, error.columnName]).toEqual(["t", "deletedAt"]);
        });

        test("a string naming no declared column is refused by its own message", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text() }, { softDeletes: "archivedAt" }));

            expect(error.message).toContain("the softDeletes option names 'archivedAt', which is not a declared column");
        });

        test("true runs the checks a named column does: a NOT NULL deletedAt is refused", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text(), deletedAt: timestamptz(3) }, { softDeletes: true }));

            expect(error.message).toContain("the softDeletes column must be nullable");
        });

        test("…and so is a deletedAt that is not a timestamptz", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text(), deletedAt: text().nullable() }, { softDeletes: true }));

            expect(error.message).toContain("the softDeletes column must be a timestamptz");
        });

        test.each([
            ["false", false],
            ["null", null],
            ["a number", 1],
            ["an object", { column: "archivedAt" }],
        ] as const)("%s is refused, naming the forms the option takes, never echoing it", (_case, givenValue) => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text(), ...softDeletes() }, { softDeletes: givenValue as never }));

            // The whole message, so nothing of the value can ride beside the fixed text.
            expect(error.message).toBe(
                "Invalid schema definition for table 't': the softDeletes option takes true, for the deletedAt column " +
                "softDeletes() declares, or the property name of the column that marks a row retired"
            );
            expect(error.columnName).toBeNull();
        });
    });

    describe("the timestamps option", () => {
        test("true means the createdAt and updatedAt columns timestamps() declares", () => {
            const definition = declareTable("t", { a: text(), ...timestamps() }, { timestamps: true });

            expect(definition.timestampColumns).toEqual({ createdAt: "createdAt", updatedAt: "updatedAt" });
        });

        test("an object names two columns declared another way", () => {
            const definition = declareTable(
                "t",
                { a: text(), publishedAt: timestamptz(3).default(now()), editedAt: timestamptz(3).default(now()) },
                { timestamps: { createdAt: "publishedAt", updatedAt: "editedAt" } }
            );

            expect(definition.timestampColumns).toEqual({ createdAt: "publishedAt", updatedAt: "editedAt" });
        });

        test("the timestamps() columns alone turn nothing on: without the option no write stamps them", () => {
            expect(declareTable("t", { a: text(), ...timestamps() }).timestampColumns).toBeNull();
        });

        test("true on a table that declares neither column is refused, naming both and the fix", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text() }, { timestamps: true }));

            expect(error.message).toContain(
                "the timestamps option is true, which means the createdAt and updatedAt columns timestamps() declares, " +
                "and no 'createdAt' or 'updatedAt' column is declared; spread ...timestamps() into the columns, or name " +
                "the two columns to stamp"
            );
            expect([error.tableName, error.columnName]).toEqual(["t", "createdAt"]);
        });

        test("true on a table that declares createdAt alone names only the missing updatedAt", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text(), createdAt: timestamptz(3).default(now()) }, { timestamps: true }));

            expect(error.message).toContain("and no 'updatedAt' column is declared");
            expect(error.columnName).toBe("updatedAt");
        });

        test("an object naming no declared column is refused, naming the key that named it", () => {
            const error = captureSchemaDefinitionError(() => declareTable(
                "t",
                { a: text(), ...timestamps() },
                { timestamps: { createdAt: "createdAt", updatedAt: "editedAt" } }
            ));

            expect(error.message).toContain("the timestamps option names 'editedAt' for its updatedAt, which is not a declared column");
            expect(error.columnName).toBe("editedAt");
        });

        test("a named column that is a timestamp, not a timestamptz, is refused: a stamped time is an instant", () => {
            const error = captureSchemaDefinitionError(() => declareTable(
                "t",
                { a: text(), loggedAt: timestamp(3).nullable(), ...timestamps() },
                { timestamps: { createdAt: "loggedAt", updatedAt: "updatedAt" } }
            ));

            expect(error.message).toContain("the timestamps column 'loggedAt' must be a timestamptz — a stamped time is an instant");
            expect(error.message).toContain("declare it as timestamps() does, timestamptz(3).default(now())");
        });

        test("a named column the database generates is refused: writes stamp it", () => {
            const error = captureSchemaDefinitionError(() => declareTable(
                "t",
                { a: text(), computedAt: timestamptz(3).generatedAs(() => "now()" as never), ...timestamps() },
                { timestamps: { createdAt: "createdAt", updatedAt: "computedAt" } }
            ));

            expect(error.message).toContain("the timestamps column 'computedAt' must not be generated");
        });

        test("true runs the checks a named column does: a createdAt that is a timestamp is refused", () => {
            const error = captureSchemaDefinitionError(() => declareTable(
                "t",
                { a: text(), createdAt: timestamp(3).nullable(), updatedAt: timestamptz(3).default(now()) },
                { timestamps: true }
            ));

            expect(error.message).toContain("the timestamps column 'createdAt' must be a timestamptz");
        });

        test.each([
            ["false", false],
            ["null", null],
            ["a column's name", "createdAt"],
            ["a number", 1],
            ["an array of two names", ["createdAt", "updatedAt"]],
            ["an object missing updatedAt", { createdAt: "createdAt" }],
            ["an object with a key beside the two", { createdAt: "createdAt", updatedAt: "updatedAt", deletedAt: "deletedAt" }],
            ["an object whose names are not strings", { createdAt: 1, updatedAt: 2 }],
        ] as const)("%s is refused, naming the forms the option takes, never echoing it", (_case, givenValue) => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text(), ...timestamps() }, { timestamps: givenValue as never }));

            // The whole message, so nothing of the value can ride beside the fixed text.
            expect(error.message).toBe(
                "Invalid schema definition for table 't': the timestamps option takes true, for the createdAt and " +
                "updatedAt columns timestamps() declares, or an object with exactly the keys createdAt and updatedAt, " +
                "each the property name of a declared column"
            );
            expect(error.columnName).toBeNull();
        });
    });

    describe("the versionColumn option", () => {
        test("true means a column named version", () => {
            expect(declareTable("t", { a: text(), version: integer().default(1) }, { versionColumn: true }).versionColumn).toBe("version");
        });

        test("a string names a column declared another way", () => {
            expect(declareTable("t", { a: text(), revision: bigint().default("1") }, { versionColumn: "revision" }).versionColumn).toBe("revision");
        });

        test("a version column alone turns nothing on: without the option no write moves or checks it", () => {
            expect(declareTable("t", { a: text(), version: integer().default(1) }).versionColumn).toBeNull();
        });

        test("true on a table that declares no version column is refused, naming the fix", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text() }, { versionColumn: true }));

            expect(error.message).toContain(
                "the versionColumn option is true, which means a column named version, and none is declared; declare " +
                "version: integer().default(1), or name the column that versions each row"
            );
            expect([error.tableName, error.columnName]).toEqual(["t", "version"]);
        });

        test("a string naming no declared column is refused by its own message", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text() }, { versionColumn: "revision" }));

            expect(error.message).toContain("the versionColumn option names 'revision', which is not a declared column");
        });

        test.each([
            ["nullable", integer().nullable().default(1), "is nullable, and a version must hold a number on every row"],
            ["a text", text().default("1"), "is a text, and a version counts in an integer"],
            ["generated", integer().generatedAs(() => "1" as never), "is generated, so the database computes it, and every UPDATE writes the version"],
            ["an identity generated always", integer().identity(), "is generated, so the database computes it"],
            ["without a default", integer(), "has no default, and an INSERT leaves the version to the database"],
        ] as const)("a column that is %s is refused, naming why and the fix", (_case, versionDeclaration, expectedProblem) => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text(), version: versionDeclaration }, { versionColumn: true }));

            expect(error.message).toContain(`the versionColumn 'version' ${expectedProblem}`);
            expect(error.message).toContain("declare the version as a NOT NULL integer with a default, such as integer().default(1)");
            expect(error.columnName).toBe("version");
        });

        test("a column in the primary key is refused: the key never changes, and every UPDATE moves the version", () => {
            const error = captureSchemaDefinitionError(() => declareTable(
                "t",
                { id: integer(), version: integer().default(1) },
                { primaryKey: ["id", "version"], versionColumn: true }
            ));

            expect(error.message).toContain("the versionColumn 'version' is part of the primary key, which never changes");
        });

        test.each([
            ["an integer with a default", integer().default(1)],
            ["a smallint with a default", smallint().default(1)],
            ["a bigint with a default", bigint().default("1")],
            ["a serial(), whose sequence fills it", serial()],
            ["a bigserial(), whose sequence fills it", bigserial()],
            ["an identity generated by default, which every UPDATE may write", integer().identity({ generation: "by default" })],
        ] as const)("%s is accepted", (_case, versionDeclaration) => {
            expect(declareTable("t", { a: text(), version: versionDeclaration }, { versionColumn: true }).versionColumn).toBe("version");
        });

        test.each([
            ["false", false],
            ["null", null],
            ["a number", 1],
            ["an object", { column: "version" }],
        ] as const)("%s is refused, naming the forms the option takes, never echoing it", (_case, givenValue) => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text(), version: integer().default(1) }, { versionColumn: givenValue as never }));

            // The whole message, so nothing of the value can ride beside the fixed text.
            expect(error.message).toBe(
                "Invalid schema definition for table 't': the versionColumn option takes true, for a column named " +
                "version, or the property name of the column that versions each row"
            );
            expect(error.columnName).toBeNull();
        });
    });

    describe("one column named for two managed jobs", () => {
        test.each([
            ["both timestamps", { timestamps: { createdAt: "stampedAt", updatedAt: "stampedAt" } }, "stampedAt"],
            ["a timestamp and the soft-delete column", { softDeletes: true, timestamps: { createdAt: "stampedAt", updatedAt: "deletedAt" } }, "deletedAt"],
        ] as const)("is refused when a column is named as %s: a write could not put both values into it", (_case, options, repeatedColumn) => {
            const error = captureSchemaDefinitionError(() => declareTable(
                "t",
                { a: text(), stampedAt: timestamptz(3).default(now()), ...softDeletes() },
                options as TableDeclarationOptions
            ));

            expect(error.message).toContain(
                `the column '${repeatedColumn}' is named for two jobs among the softDeletes, timestamps and versionColumn ` +
                `options, and each needs a column of its own`
            );
            expect(error.columnName).toBe(repeatedColumn);
        });

        test("every managed column on one table, each its own, is accepted", () => {
            const definition = declareTable(
                "t",
                { a: text(), version: integer().default(1), ...timestamps(), ...softDeletes() },
                { softDeletes: true, timestamps: true, versionColumn: true }
            );

            expect([definition.softDeleteColumn, definition.timestampColumns, definition.versionColumn])
                .toEqual(["deletedAt", { createdAt: "createdAt", updatedAt: "updatedAt" }, "version"]);
        });
    });

    describe("the comment and connection options", () => {
        test("both are recorded as declared", () => {
            const definition = declareTable("t", { a: text() }, { comment: "Registered accounts", connection: "analytics" });

            expect(definition.comment).toBe("Registered accounts");
            expect(definition.connection).toBe("analytics");
        });

        test("both read null when absent, never an empty string", () => {
            const definition = declareTable("t", { a: text() });

            expect(definition.comment).toBeNull();
            expect(definition.connection).toBeNull();
        });

        test("a comment is stored verbatim — a surrogate pair and a DEL are content, only NUL is refused", () => {
            const comment = "Accounts \u{1F642} a\x7Fb";
            const definition = declareTable("t", { a: text() }, { comment });

            expect(definition.comment).toBe(comment);
            expect("\u{1F642}".length).toBe(2);
            expect("a\x7Fb".charCodeAt(1)).toBe(0x7f);
        });

        test("an empty comment is refused by the comment guard, naming the table and no column", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text() }, { comment: "" }));

            expect(error.message).toContain("a table comment must be non-empty without NUL characters");
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBeNull();
        });

        test("a NUL inside the comment is refused by the comment guard", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text() }, { comment: "a\x00b" }));

            expect(error.message).toContain("a table comment must be non-empty without NUL characters");
            expect(error.tableName).toBe("t");
            expect("a\x00b".charCodeAt(1)).toBe(0);
        });

        test("an empty connection name is refused by the CONNECTION variant of the name guard — distinct from the table-name and schema-name phrases", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text() }, { connection: "" }));

            expect(error.message).toContain("a connection name must be a non-empty identifier without NUL characters");
            expect(error.message).not.toContain("a table name must");
            expect(error.message).not.toContain("a schema name must");
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBeNull();
        });

        test("a NUL inside the connection name is refused by the connection guard", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", { a: text() }, { connection: "ana\x00lytics" }));

            expect(error.message).toContain("a connection name must be a non-empty identifier without NUL characters");
            expect("ana\x00lytics".charCodeAt(3)).toBe(0);
        });

        // Each fixture carries every LATER fault as well, so the phrase
        // that surfaces is the proof of which guard runs first.
        test.each([
            [
                "the table name",
                (): unknown => declareTable("", { a: text() }, { schema: "", comment: "", connection: "" }),
                "a table name must be a non-empty identifier without NUL characters",
            ],
            [
                "the '__proto__' table name",
                (): unknown => declareTable("__proto__", { a: text() }, { schema: "", comment: "", connection: "" }),
                "a table name cannot be '__proto__'",
            ],
            [
                "the schema name",
                (): unknown => declareTable("t", { a: text() }, { schema: "", comment: "", connection: "" }),
                "a schema name must be a non-empty identifier without NUL characters",
            ],
            [
                "the comment",
                (): unknown => declareTable("t", { a: text() }, { comment: "", connection: "" }),
                "a table comment must be non-empty without NUL characters",
            ],
            [
                "the connection name",
                (): unknown => declareTable("t", { a: text() }, { connection: "" }),
                "a connection name must be a non-empty identifier without NUL characters",
            ],
        ])("the name and the options are judged in order — table name, '__proto__', schema, comment, connection — so a declaration faulty from %s onward reports that guard", (_, declaration, expectedPhrase) => {
            const error = captureSchemaDefinitionError(declaration);

            expect(error.message).toContain(expectedPhrase);
        });

        test("the options are judged before the columns — an empty comment on a column-less table reports the comment", () => {
            const error = captureSchemaDefinitionError(() => declareTable("t", {}, { comment: "" }));

            expect(error.message).toContain("a table comment must be non-empty without NUL characters");
            expect(error.message).not.toContain("a table needs at least one column");
        });
    });

    describe("the primary key's constraint name", () => {
        test(".primaryKey() on a column derives '<table>_pkey'", () => {
            expect(declareTable("t", { id: serial().primaryKey(), name: text() }).primaryKeyName).toBe("t_pkey");
        });

        test("the primaryKey option derives ONE '<table>_pkey' — a composite key is still one constraint", () => {
            expect(declareTable("t", { a: integer(), b: integer() }, { primaryKey: ["a", "b"] }).primaryKeyName).toBe("t_pkey");
        });

        test("a table without a key has no primary-key name, never a guessed one", () => {
            expect(declareTable("t", { a: integer() }).primaryKeyName).toBeNull();
        });

        test("the name is never schema-qualified — a constraint lives inside its table's schema, so the schema is not part of the name", () => {
            const definition = declareTable("users", { id: serial().primaryKey() }, { schema: "tenant_a" });

            expect(definition.primaryKeyName).toBe("users_pkey");
            expect(definition.primaryKeyName).not.toContain("tenant_a");
        });
    });

    describe("constraints lifted from the columns' own modifiers", () => {
        test("unique() lifts one unique constraint over the column, as an exact object", () => {
            const definition = declareTable("t", { email: text().unique() });

            expect(definition.uniqueConstraints).toEqual([
                { name: "t_email_key", columns: [{ propertyName: "email", columnName: "email" }], nullsAreNotDistinct: false },
            ]);
        });

        test("the lifted name is built from the SQL column name, never the property — a camel-cased property snake-cases into it", () => {
            const definition = declareTable("t", { emailAddress: text().unique() });

            expect(definition.uniqueConstraints).toEqual([
                { name: "t_email_address_key", columns: [{ propertyName: "emailAddress", columnName: "email_address" }], nullsAreNotDistinct: false },
            ]);
        });

        test("a column-name override names the lifted constraint, and the property is carried beside it", () => {
            const definition = declareTable("t", { email: text("mail").unique() });

            expect(definition.uniqueConstraints).toEqual([
                { name: "t_mail_key", columns: [{ propertyName: "email", columnName: "mail" }], nullsAreNotDistinct: false },
            ]);
        });

        test("index() lifts one btree index over the column, as an exact object — the item is the column's own node", () => {
            const definition = declareTable("t", { email: text().index() });

            expect(definition.indexes).toEqual([
                {
                    name: "t_email_idx",
                    items: [{ expression: { kind: "column", table: "t", column: "email", property: "email" }, direction: null, nulls: null }],
                    isUnique: false,
                    method: IndexMethod.Btree,
                    condition: null,
                    includedColumns: [],
                },
            ]);
        });

        test("references() lifts one foreign key carrying the declared actions, with the omitted ones null", () => {
            const definition = declareTable("t", { teamId: integer().references(() => teams.id, { onDelete: "cascade" }) });

            expect(definition.foreignKeys).toHaveLength(1);

            const { target, ...facts } = definition.foreignKeys[0];

            expect(typeof target).toBe("function");
            expect(facts).toEqual({
                name: "t_team_id_fkey",
                columns: [{ propertyName: "teamId", columnName: "team_id" }],
                onDelete: "cascade",
                onUpdate: null,
                deferrable: null,
            });
        });

        test("the column's thunk is still uncalled after the definition is built — lifting stores it, never runs it", () => {
            const probe = new CountedReferenceThunk();

            declareTable("t", { teamId: integer().references(probe.thunk) });

            expect(probe.calls).toBe(0);
        });

        test("the lifted foreign key's target() runs the column's thunk once and hands back the referenced column as a one-item list", () => {
            const probe = new CountedReferenceThunk();
            const definition = declareTable("t", { teamId: integer().references(probe.thunk) });
            const referenced = definition.foreignKeys[0].target();

            expect(referenced).toHaveLength(1);
            expect(referenced[0]).toBe(teams.id);
            expect(probe.calls).toBe(1);
        });

        test("through table() with a constraint callback the thunk stays uncalled across BOTH constructions, and the final definition's target() runs it once", () => {
            const probe = new CountedReferenceThunk();
            const declared = table("t", { teamId: integer().references(probe.thunk), email: text() }, { indexes: (t) => [index(t.email)] });

            expect(probe.calls).toBe(0);

            const referenced = declared.$definition.foreignKeys[0].target();

            expect(referenced).toHaveLength(1);
            expect(referenced[0]).toBe(teams.id);
            expect(probe.calls).toBe(1);
        });

        test("a column declaring all three facts lifts three objects, one into each list", () => {
            const definition = declareTable("t", { teamId: integer().unique().index().references(() => teams.id) });

            expect(constraintNamesOf(definition)).toEqual({
                indexes: ["t_team_id_idx"],
                uniques: ["t_team_id_key"],
                checks: [],
                foreignKeys: ["t_team_id_fkey"],
            });
        });

        test("nothing lifts into checkConstraints — a column's oneOf() stays a column-level check", () => {
            const definition = declareTable("t", { plan: text().oneOf(["free", "pro"]).unique().index() });

            expect(definition.checkConstraints).toEqual([]);
        });

        test("facts lift in column declaration order, list by list", () => {
            const definition = declareTable("t", {
                b: text().unique().index(),
                a: text().unique().index(),
            });

            expect(definition.uniqueConstraints.map((entry) => entry.name)).toEqual(["t_b_key", "t_a_key"]);
            expect(definition.indexes.map((entry) => entry.name)).toEqual(["t_b_idx", "t_a_idx"]);
        });
    });

    describe("every index and constraint name is distinct within the table", () => {
        /*
         * Each pin is the problem clause — the table and the colliding
         * name — which only the distinct-name guard emits, followed by
         * the whole remedy the guard chose for that name: the column
         * one whenever a lifted fact is one of the two, the neutral one
         * otherwise.
         */
        test("a column's unique() beside a table-level unique() over the same column resolve to one name and are refused", () => {
            const error = captureSchemaDefinitionError(() => table("t", { email: text().unique() }, { uniques: (t) => [unique(t.email)] }));

            expect(error.message).toContain("two indexes or constraints on 't' resolve to the name 't_email_key'");
            expect(error.message).toEndWith(COLUMN_FACT_REMEDY);
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBeNull();
        });

        test("a column's index() beside a table-level index() over the same column are refused under the '_idx' name", () => {
            const error = captureSchemaDefinitionError(() => table("t", { email: text().index() }, { indexes: (t) => [index(t.email)] }));

            expect(error.message).toContain("two indexes or constraints on 't' resolve to the name 't_email_idx'");
            expect(error.message).toEndWith(COLUMN_FACT_REMEDY);
            expect(error.tableName).toBe("t");
        });

        test("a column's references() beside a table-level foreignKey() over the same column are refused under the '_fkey' name", () => {
            const error = captureSchemaDefinitionError(() => table(
                "t",
                { teamId: integer().references(() => teams.id) },
                { foreignKeys: (t) => [foreignKey(t.teamId).references(() => [teams.id])] }
            ));

            expect(error.message).toContain("two indexes or constraints on 't' resolve to the name 't_team_id_fkey'");
            expect(error.message).toEndWith(COLUMN_FACT_REMEDY);
            expect(error.tableName).toBe("t");
        });

        test("a column-name override's lifted unique() collides with a table-level unique() under the OVERRIDE's name, and the column remedy still names the lifted fact", () => {
            const error = captureSchemaDefinitionError(() => table("t", { email: text("mail").unique() }, { uniques: (t) => [unique(t.email)] }));

            expect(error.message).toContain("two indexes or constraints on 't' resolve to the name 't_mail_key'");
            expect(error.message).toEndWith(COLUMN_FACT_REMEDY);
            expect(error.tableName).toBe("t");
        });

        test("an explicit index name equal to the primary key's is refused — the primary key shares the one namespace", () => {
            const error = captureSchemaDefinitionError(() => table(
                "t",
                { id: serial().primaryKey(), email: text() },
                { indexes: (t) => [index(t.email).name("t_pkey")] }
            ));

            expect(error.message).toContain("two indexes or constraints on 't' resolve to the name 't_pkey'");
            expect(error.message).toEndWith(NEUTRAL_REMEDY);
            expect(error.tableName).toBe("t");
        });

        test("the remedy is chosen by the colliding NAME — a primary-key collision on a table that also lifts a unique() keeps the neutral remedy", () => {
            const error = captureSchemaDefinitionError(() => table(
                "t",
                { id: serial().primaryKey(), email: text().unique() },
                { indexes: (t) => [index(t.email).name("t_pkey")] }
            ));

            expect(error.message).toContain("two indexes or constraints on 't' resolve to the name 't_pkey'");
            expect(error.message).toEndWith(NEUTRAL_REMEDY);
            expect(error.tableName).toBe("t");
        });

        test("a check() named like a lifted unique constraint is refused — the four lists share the namespace", () => {
            const error = captureSchemaDefinitionError(() => table(
                "t",
                { email: text().unique(), loginCount: integer() },
                { checks: (t) => [check("t_email_key", t.loginCount.gt(0))] }
            ));

            expect(error.message).toContain("two indexes or constraints on 't' resolve to the name 't_email_key'");
            expect(error.message).toEndWith(COLUMN_FACT_REMEDY);
            expect(error.tableName).toBe("t");
        });

        test("two check() declarations under one name are refused", () => {
            const error = captureSchemaDefinitionError(() => table(
                "t",
                { loginCount: integer() },
                { checks: (t) => [check("t_login_count_bounded", t.loginCount.gt(0)), check("t_login_count_bounded", t.loginCount.lt(100))] }
            ));

            expect(error.message).toContain("two indexes or constraints on 't' resolve to the name 't_login_count_bounded'");
            expect(error.message).toEndWith(NEUTRAL_REMEDY);
            expect(error.tableName).toBe("t");
        });

        test("two table-level unique() declarations over one column derive one name and are refused — with the neutral remedy, since neither is a column's own modifier", () => {
            const error = captureSchemaDefinitionError(() => table("t", { a: text() }, { uniques: (t) => [unique(t.a), unique(t.a)] }));

            expect(error.message).toContain("two indexes or constraints on 't' resolve to the name 't_a_key'");
            expect(error.message).toEndWith(NEUTRAL_REMEDY);
            expect(error.tableName).toBe("t");
        });

        test("two expression indexes both derive 't_expr_idx' and are refused with the neutral remedy — 'give one a different name' is the fix, since the label is fixed", () => {
            const error = captureSchemaDefinitionError(() => table(
                "t",
                { loginCount: integer() },
                { indexes: (t) => [index(t.loginCount.plus(1)), index(t.loginCount.minus(1))] }
            ));

            expect(error.message).toContain("two indexes or constraints on 't' resolve to the name 't_expr_idx'");
            expect(error.message).toEndWith(NEUTRAL_REMEDY);
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBeNull();
        });

        test("the joined-name ambiguity: a column 'a_b' with unique() and a table-level unique(t.a, t.b) both derive 't_a_b_key' and are refused", () => {
            // The generated name joins column names with `_`, the same
            // character a column name may contain — so two different
            // column sets can spell one name, and the table refuses
            // rather than letting Postgres see one object twice.
            const error = captureSchemaDefinitionError(() => table(
                "t",
                { a: text(), b: text(), a_b: text().unique() },
                { uniques: (t) => [unique(t.a, t.b)] }
            ));

            expect(error.message).toContain("two indexes or constraints on 't' resolve to the name 't_a_b_key'");
            expect(error.message).toEndWith(COLUMN_FACT_REMEDY);
            expect(error.tableName).toBe("t");
        });

        test("a unique() and an index() over one column do not collide — '_key' against '_idx'", () => {
            const declared = table("t", { email: text().unique().index() });

            expect(constraintNamesOf(declared.$definition)).toEqual({
                indexes: ["t_email_idx"],
                uniques: ["t_email_key"],
                checks: [],
                foreignKeys: [],
            });
        });

        test("a unique INDEX beside a column's unique() does not collide — a unique index is still an '_idx'", () => {
            const declared = table("t", { email: text().unique() }, { indexes: (t) => [index(t.email).unique()] });

            expect(declared.$definition.indexes.map((entry) => [entry.name, entry.isUnique])).toEqual([["t_email_idx", true]]);
            expect(declared.$definition.uniqueConstraints.map((entry) => entry.name)).toEqual(["t_email_key"]);
        });

        test("one explicit name on two tables is not a collision — the namespace is per table", () => {
            const first = table("first", { loginCount: integer() }, { checks: (t) => [check("login_count_positive", t.loginCount.gt(0))] });
            const second = table("second", { loginCount: integer() }, { checks: (t) => [check("login_count_positive", t.loginCount.gt(0))] });

            expect(first.$definition.checkConstraints.map((entry) => entry.name)).toEqual(["login_count_positive"]);
            expect(second.$definition.checkConstraints.map((entry) => entry.name)).toEqual(["login_count_positive"]);
        });
    });

    describe("withConstraints()", () => {
        test("hands back a NEW definition over the same declarations — name, schema, naming rule, primary key, comment and connection shared, each column's declaration by identity", () => {
            const probe = new CountedReferenceThunk();
            const { original, emailDeclaration } = declareOriginal(probe);
            const extended = original.withConstraints(tableLevelConstraints());

            expect(extended).not.toBe(original);
            expect(extended.name).toBe("t");
            expect(extended.schema).toBe("app");
            expect(extended.columnNaming).toBe(original.columnNaming);
            expect(extended.primaryKey).toEqual(["id"]);
            expect(extended.primaryKeyName).toBe("t_pkey");
            expect(extended.comment).toBe("Registered accounts");
            expect(extended.connection).toBe("analytics");
            expect(extended.columns.map((column) => [column.propertyName, column.columnName])).toEqual(original.columns.map((column) => [column.propertyName, column.columnName]));
            expect(extended.column("email").definition).toBe(emailDeclaration);
            expect(probe.calls).toBe(0);
        });

        test("recomputes the lifted set — equal objects to the original's, never the same ones", () => {
            const { original } = declareOriginal(new CountedReferenceThunk());
            const extended = original.withConstraints(tableLevelConstraints());

            expect(extended.uniqueConstraints[0]).toEqual(original.uniqueConstraints[0]);
            expect(extended.uniqueConstraints[0]).not.toBe(original.uniqueConstraints[0]);
            expect(extended.indexes[0]).toEqual(original.indexes[0]);
            expect(extended.indexes[0]).not.toBe(original.indexes[0]);
            expect(extended.foreignKeys[0].name).toBe(original.foreignKeys[0].name);
            expect(extended.foreignKeys[0]).not.toBe(original.foreignKeys[0]);
        });

        test("appends the table-level entries AFTER the lifted ones, list by list, by identity", () => {
            const { original } = declareOriginal(new CountedReferenceThunk());
            const appended = tableLevelConstraints();
            const extended = original.withConstraints(appended);

            expect(constraintNamesOf(extended)).toEqual({
                indexes: ["t_email_idx", "t_id_email_idx"],
                uniques: ["t_email_key", "t_id_email_key"],
                checks: ["t_email_present"],
                foreignKeys: ["t_team_id_fkey", "t_id_fkey"],
            });
            expect(extended.indexes[1]).toBe(appended.indexes[0]);
            expect(extended.uniqueConstraints[1]).toBe(appended.uniqueConstraints[0]);
            expect(extended.checkConstraints[0]).toBe(appended.checkConstraints[0]);
            expect(extended.foreignKeys[1]).toBe(appended.foreignKeys[0]);
        });

        test("leaves the original's four lists untouched", () => {
            const { original } = declareOriginal(new CountedReferenceThunk());
            const namesBefore = constraintNamesOf(original);

            original.withConstraints(tableLevelConstraints());

            expect(constraintNamesOf(original)).toEqual(namesBefore);
            expect(constraintNamesOf(original)).toEqual({
                indexes: ["t_email_idx"],
                uniques: ["t_email_key"],
                checks: [],
                foreignKeys: ["t_team_id_fkey"],
            });
        });

        test("an all-empty set yields a definition carrying exactly the lifted constraints", () => {
            const { original } = declareOriginal(new CountedReferenceThunk());
            const extended = original.withConstraints(NO_TABLE_LEVEL_CONSTRAINTS);

            expect(constraintNamesOf(extended)).toEqual(constraintNamesOf(original));
        });

        test("a table-level set colliding with a lifted name throws from the NEW construction, and the original stays intact", () => {
            const { original } = declareOriginal(new CountedReferenceThunk());
            const colliding: TableConstraints = {
                ...NO_TABLE_LEVEL_CONSTRAINTS,
                uniqueConstraints: [{ name: "t_email_key", columns: [{ propertyName: "email", columnName: "email" }], nullsAreNotDistinct: false }],
            };
            const error = captureSchemaDefinitionError(() => original.withConstraints(colliding));

            expect(error.message).toContain("two indexes or constraints on 't' resolve to the name 't_email_key'");
            expect(error.message).toEndWith(COLUMN_FACT_REMEDY);
            expect(error.tableName).toBe("t");
            expect(constraintNamesOf(original)).toEqual({
                indexes: ["t_email_idx"],
                uniques: ["t_email_key"],
                checks: [],
                foreignKeys: ["t_team_id_fkey"],
            });
        });

        test("two calls yield two independent definitions, each with its own lists", () => {
            const { original } = declareOriginal(new CountedReferenceThunk());
            const first = original.withConstraints(tableLevelConstraints());
            const second = original.withConstraints(tableLevelConstraints());

            expect(first).not.toBe(second);
            expect(first.indexes).not.toBe(second.indexes);
            expect(first.uniqueConstraints).not.toBe(second.uniqueConstraints);
            expect(first.checkConstraints).not.toBe(second.checkConstraints);
            expect(first.foreignKeys).not.toBe(second.foreignKeys);
            expect(constraintNamesOf(first)).toEqual(constraintNamesOf(second));
        });
    });
});
