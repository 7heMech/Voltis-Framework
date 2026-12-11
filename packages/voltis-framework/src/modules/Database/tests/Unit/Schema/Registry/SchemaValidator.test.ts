import { describe, expect, test } from "bun:test";

import { SchemaFindingKind } from "#voltis/modules/Database/Schema/Registry/Types/SchemaFindingKind";
import { SchemaRegistry } from "#voltis/modules/Database/Schema/Registry/SchemaRegistry";
import { SchemaValidator } from "#voltis/modules/Database/Schema/Registry/SchemaValidator";
import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import { enumType } from "#voltis/modules/Database/Schema/Helpers/enumType";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { foreignKey } from "#voltis/modules/Database/Schema/Helpers/foreignKey";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { index } from "#voltis/modules/Database/Schema/Helpers/index";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { unique } from "#voltis/modules/Database/Schema/Helpers/unique";
import type { EnumSite } from "#voltis/modules/Database/Schema/Registry/Types/EnumSite";
import type { ExportSite } from "#voltis/modules/Database/Schema/Registry/Types/ExportSite";
import type { ForeignKeyTargetThunk } from "#voltis/modules/Database/Schema/Constraints/ForeignKeyDefinition";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { SchemaFinding } from "#voltis/modules/Database/Schema/Registry/Types/SchemaFinding";

/**
 * The validator is pure: a registry in, sorted findings out. Every
 * case here builds its declarations locally, registers them the way
 * the schema scan's loader would — a reference with its export site,
 * an enum with its site — and reads the findings back. A finding is
 * pinned by its kind AND a phrase only that check emits, because
 * several checks report the same `kind`, and "some finding" would
 * pass for the wrong one. No filesystem, no console, no database.
 */

function site(module: string, file: string, exportName: string): ExportSite
{
    return { source: { module, file }, exportName };
}

/** A directly exported enum, the site shape the loader builds for an `enumType()` export of its own. */
function enumSite(module: string, file: string, exportName: string): EnumSite
{
    return { source: { module, file }, exportName, tableName: null, propertyName: null };
}

function validate(registry: SchemaRegistry): readonly SchemaFinding[]
{
    return new SchemaValidator().validate(registry);
}

/** Exactly one finding — a second one would mean the fixture tripped a check it was not written for. */
function findOne(registry: SchemaRegistry): SchemaFinding
{
    const findings = validate(registry);

    expect(findings).toHaveLength(1);

    const finding = findings[0];

    if (finding === undefined)
    {
        throw new Error("unreachable — exactly one finding was asserted");
    }

    return finding;
}

function finding(module: string, file: string, tableName: string | null, kind: SchemaFindingKind, message: string): SchemaFinding
{
    return { kind, source: { module, file }, tableName, message };
}

describe("SchemaValidator", () => {
    describe("a healthy registry", () => {
        test("two tables, a foreign key to a primary key and one enum shared through both yield no findings", () => {
            const registry = new SchemaRegistry();
            const planType = enumType("plan", ["free", "pro"]);
            const teams = table("teams", { id: idPrimaryKey(), slug: text().unique(), plan: planType });
            const users = table("users", { id: idPrimaryKey(), email: text().unique(), plan: planType, teamId: foreignId(() => teams.id) });

            registry.registerEnum(planType, enumSite("shared", "shared/Infrastructure/Persistence/Schema/PlanType.ts", "planType"));
            registry.registerTable(teams, site("shared", "shared/Infrastructure/Persistence/Schema/TeamsTable.ts", "teams"));
            registry.registerTable(users, site("Accounts", "modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts", "users"));

            expect(validate(registry)).toEqual([]);
        });

        test("an empty registry yields no findings", () => {
            expect(validate(new SchemaRegistry())).toEqual([]);
        });
    });

    describe("duplicate tables", () => {
        test("one table name declared by two table() calls in two modules is one finding, attributed to the first site", () => {
            const registry = new SchemaRegistry();
            const billingSite = site("Billing", "modules/Billing/UsersTable.ts", "users");

            registry.registerTable(table("users", { id: idPrimaryKey() }), billingSite);
            registry.registerTable(table("users", { id: idPrimaryKey() }), site("Crm", "modules/Crm/UsersTable.ts", "users"));

            const duplicate = findOne(registry);

            expect(duplicate.kind).toBe(SchemaFindingKind.DuplicateTable);
            expect(duplicate.source).toEqual(billingSite.source);
            expect(duplicate.tableName).toBe("users");
            expect(duplicate.message).toBe(
                "table 'users' is declared 2 times — modules/Billing/UsersTable.ts (users), modules/Crm/UsersTable.ts (users); " +
                "one module owns a table, and the others import its declaration"
            );
        });

        test("three table() calls under one name count as three, listing every site", () => {
            const registry = new SchemaRegistry();

            registry.registerTable(table("users", { id: idPrimaryKey() }), site("Billing", "modules/Billing/UsersTable.ts", "users"));
            registry.registerTable(table("users", { id: idPrimaryKey() }), site("Crm", "modules/Crm/UsersTable.ts", "users"));
            registry.registerTable(table("users", { id: idPrimaryKey() }), site("Hr", "modules/Hr/UsersTable.ts", "staff"));

            const duplicate = findOne(registry);

            expect(duplicate.kind).toBe(SchemaFindingKind.DuplicateTable);
            expect(duplicate.message).toContain("table 'users' is declared 3 times — ");
            expect(duplicate.message).toContain("modules/Hr/UsersTable.ts (staff)");
        });

        test("a re-export of one declaration is not a duplicate — the identity is the definition object", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey() });

            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));
            registry.registerTable(users, site("Accounts", "modules/Accounts/index.ts", "users"));
            registry.registerTable(users, site("Billing", "modules/Billing/index.ts", "accountUsers"));

            expect(validate(registry)).toEqual([]);
        });

        test("a bare 'users' and a 'tenant_a.users' are two identities, not a duplicate", () => {
            const registry = new SchemaRegistry();

            registry.registerTable(table("users", { id: idPrimaryKey() }), site("Accounts", "modules/Accounts/UsersTable.ts", "users"));
            registry.registerTable(table("users", { id: idPrimaryKey() }, { schema: "tenant_a" }), site("Accounts", "modules/Accounts/TenantUsersTable.ts", "tenantUsers"));

            expect(validate(registry)).toEqual([]);
        });

        test("two declarations of a schema-qualified table are reported under the identity key, in the finding and the message", () => {
            const registry = new SchemaRegistry();

            registry.registerTable(table("users", { id: idPrimaryKey() }, { schema: "tenant_a" }), site("Billing", "modules/Billing/UsersTable.ts", "users"));
            registry.registerTable(table("users", { id: idPrimaryKey() }, { schema: "tenant_a" }), site("Crm", "modules/Crm/UsersTable.ts", "users"));

            const duplicate = findOne(registry);

            expect(duplicate.kind).toBe(SchemaFindingKind.DuplicateTable);
            expect(duplicate.tableName).toBe("tenant_a.users");
            expect(duplicate.message).toContain("table 'tenant_a.users' is declared 2 times — ");
        });
    });

    describe("a foreign key whose target cannot be resolved", () => {
        test("a references() thunk that throws is reported with the error's name field and message", () => {
            const registry = new SchemaRegistry();
            const posts = table("posts", {
                id: idPrimaryKey(),
                userId: foreignId(() => { throw new TypeError("boom"); }),
            });

            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const unresolvable = findOne(registry);

            expect(unresolvable.kind).toBe(SchemaFindingKind.ReferenceUnresolvable);
            expect(unresolvable.tableName).toBe("posts");
            expect(unresolvable.message).toBe(
                "the foreign key 'posts_user_id_fkey' of 'posts' could not resolve its target — the references() thunk threw: TypeError: boom"
            );
        });

        test("a thrown error is described by its name FIELD, never its constructor's name", () => {
            /*
             * The name field deliberately diverges from the class name:
             * an implementation reading `constructor.name` would print
             * "BoomError" here and a single mangled letter under a
             * minifier — only the field survives both.
             */
            class BoomError extends Error
            {
                public static readonly displayName = "BoomError";

                public constructor(message: string)
                {
                    super(message);
                    this.name = "BoomFailure";
                }
            }

            const registry = new SchemaRegistry();
            const posts = table("posts", {
                id: idPrimaryKey(),
                userId: foreignId(() => { throw new BoomError("no such table yet"); }),
            });

            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const unresolvable = findOne(registry);

            expect(unresolvable.kind).toBe(SchemaFindingKind.ReferenceUnresolvable);
            expect(unresolvable.message).toEndWith("the references() thunk threw: BoomFailure: no such table yet");
            expect(unresolvable.message).not.toContain("BoomError");
        });

        test.each([
            ["a string", "boom", "threw: boom"],
            ["null", null, "threw: null"],
            ["undefined", undefined, "threw: undefined"],
            ["a number", 42, "threw: 42"],
        ])("a thunk that throws %s is described through String() of the thrown value", (_description, thrown, expectedTail) => {
            const registry = new SchemaRegistry();
            const posts = table("posts", {
                id: idPrimaryKey(),
                userId: foreignId(() => { throw thrown; }),
            });

            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const unresolvable = findOne(registry);

            expect(unresolvable.kind).toBe(SchemaFindingKind.ReferenceUnresolvable);
            expect(unresolvable.message).toContain("could not resolve its target — the references() thunk ");
            expect(unresolvable.message).toEndWith(expectedTail);
        });

        test("a column-level thunk returning undefined references something that is not a column", () => {
            const registry = new SchemaRegistry();
            const posts = table("posts", {
                id: idPrimaryKey(),
                // @ts-expect-error — a references() thunk returns a column; undefined is the adversarial input
                userId: foreignId(() => undefined),
            });

            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const unresolvable = findOne(registry);

            expect(unresolvable.kind).toBe(SchemaFindingKind.ReferenceUnresolvable);
            expect(unresolvable.message).toBe(
                "the foreign key 'posts_user_id_fkey' of 'posts' references something that is not a column — " +
                "a references() thunk returns column references, such as () => teams.id"
            );
        });

        test("a table-level thunk returning an empty list references something that is not a column", () => {
            const registry = new SchemaRegistry();
            const posts = table("posts", { id: idPrimaryKey(), userId: bigint().asNumber() }, {
                foreignKeys: (t) => [foreignKey(t.userId).references(() => [])],
            });

            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const unresolvable = findOne(registry);

            expect(unresolvable.kind).toBe(SchemaFindingKind.ReferenceUnresolvable);
            expect(unresolvable.message).toContain("the foreign key 'posts_user_id_fkey' of 'posts' references something that is not a column — ");
        });

        test("a table-level thunk returning one unwrapped column, not a list, references something that is not a column", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey() });
            const posts = table("posts", { id: idPrimaryKey(), teamId: bigint().asNumber() }, {
                // @ts-expect-error — a table-level thunk returns a list of columns; the bare column is the adversarial input
                foreignKeys: (t) => [foreignKey(t.teamId).references(() => teams.id)],
            });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const unresolvable = findOne(registry);

            expect(unresolvable.kind).toBe(SchemaFindingKind.ReferenceUnresolvable);
            expect(unresolvable.message).toContain("the foreign key 'posts_team_id_fkey' of 'posts' references something that is not a column — ");
        });

        // Each adversarial thunk is typed on its own line so the
        // compiler's refusal is pinned per shape, not once for the list.
        // @ts-expect-error — null is not a column identity
        const nullEntry: ForeignKeyTargetThunk = () => [null];
        // @ts-expect-error — a string is not a column identity
        const dottedString: ForeignKeyTargetThunk = () => ["teams.id"];
        // @ts-expect-error — an object without $column is not a column identity
        const missingColumn: ForeignKeyTargetThunk = () => [{ $table: "teams" }];
        // @ts-expect-error — a numeric $table is not a column identity
        const numericTable: ForeignKeyTargetThunk = () => [{ $table: 1, $column: "id" }];
        // @ts-expect-error — the list itself is a string, not an array
        const bareString: ForeignKeyTargetThunk = () => "teams.id";

        test.each<[string, ForeignKeyTargetThunk]>([
            ["a null entry", nullEntry],
            ["a 'table.column' string", dottedString],
            ["an object missing $column", missingColumn],
            ["an object whose $table is a number", numericTable],
            ["a bare string in place of the list", bareString],
        ])("a table-level thunk returning %s references something that is not a column", (_description, target) => {
            const registry = new SchemaRegistry();
            const posts = table("posts", { id: idPrimaryKey(), teamId: bigint().asNumber() }, {
                foreignKeys: (t) => [foreignKey(t.teamId).references(target)],
            });

            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const unresolvable = findOne(registry);

            expect(unresolvable.kind).toBe(SchemaFindingKind.ReferenceUnresolvable);
            expect(unresolvable.message).toContain("references something that is not a column — a references() thunk returns column references");
        });

        test("one bad entry beside a good one still fails the shape check — every referenced entry must be a column", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: integer(), code: text() }, { primaryKey: ["id", "code"] });
            const posts = table("posts", { id: idPrimaryKey(), teamId: integer("team_id"), teamCode: text("team_code") }, {
                // @ts-expect-error — undefined is not a column identity
                foreignKeys: (t) => [foreignKey(t.teamId, t.teamCode).references(() => [teams.id, undefined])],
            });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const unresolvable = findOne(registry);

            expect(unresolvable.kind).toBe(SchemaFindingKind.ReferenceUnresolvable);
            expect(unresolvable.message).toContain("references something that is not a column");
        });

        test("a composite key whose targets belong to two tables is refused — one foreign key references one table", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey() });
            const users = table("users", { id: idPrimaryKey() });
            const posts = table("posts", { id: idPrimaryKey(), teamId: bigint().asNumber(), userId: bigint().asNumber() }, {
                foreignKeys: (t) => [foreignKey(t.teamId, t.userId).references(() => [teams.id, users.id])],
            });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(users, site("Crm", "modules/Crm/UsersTable.ts", "users"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const unresolvable = findOne(registry);

            expect(unresolvable.kind).toBe(SchemaFindingKind.ReferenceUnresolvable);
            expect(unresolvable.message).toBe(
                "the foreign key 'posts_team_id_user_id_fkey' of 'posts' references columns of 2 different tables (teams, users) — " +
                "one foreign key references one table"
            );
        });
    });

    describe("a foreign key whose target table is not registered", () => {
        test("a column of a table no scanned file exports is reported as unknown, naming the inline-declaration cause", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey() });
            const posts = table("posts", { id: idPrimaryKey(), teamId: foreignId(() => teams.id) });

            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const unknown = findOne(registry);

            expect(unknown.kind).toBe(SchemaFindingKind.ReferenceTargetUnknown);
            expect(unknown.tableName).toBe("posts");
            expect(unknown.message).toBe(
                "the foreign key 'posts_team_id_fkey' of 'posts' references 'teams.id', and no scanned file exports a table named 'teams' — " +
                "a table declared inline, outside Infrastructure/Persistence/Schema/, is invisible to this scan"
            );
        });

        test("two registered tables named 'users', neither owning the referenced column object, make the target ambiguous", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey() });
            const tenantUsers = table("users", { id: idPrimaryKey() }, { schema: "tenant_a" });
            const unregisteredUsers = table("users", { id: idPrimaryKey() });
            const posts = table("posts", { id: idPrimaryKey(), userId: foreignId(() => unregisteredUsers.id) });

            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));
            registry.registerTable(tenantUsers, site("Accounts", "modules/Accounts/TenantUsersTable.ts", "tenantUsers"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const ambiguous = findOne(registry);

            expect(ambiguous.kind).toBe(SchemaFindingKind.ReferenceTargetAmbiguous);
            expect(ambiguous.message).toBe(
                "the foreign key 'posts_user_id_fkey' of 'posts' references 'users.id', and 2 scanned tables are named 'users' (users, tenant_a.users) " +
                "while none of them owns the referenced column object — import the target's declaration and reference its column"
            );
        });

        test("identity beats the name fallback — a thunk to the registered tenant_a.users column resolves with no ambiguity", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey() });
            const tenantUsers = table("users", { id: idPrimaryKey() }, { schema: "tenant_a" });
            const posts = table("posts", { id: idPrimaryKey(), userId: foreignId(() => tenantUsers.id) });

            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));
            registry.registerTable(tenantUsers, site("Accounts", "modules/Accounts/TenantUsersTable.ts", "tenantUsers"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            expect(validate(registry)).toEqual([]);
        });

        test("after resolving by identity, the key check runs against THAT table — tenant_a.users, not the bare users of the same name", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey() });
            const tenantUsers = table("users", { code: text().primaryKey(), id: integer() }, { schema: "tenant_a" });
            const posts = table("posts", { id: idPrimaryKey(), userId: integer("user_id").references(() => tenantUsers.id) });

            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));
            registry.registerTable(tenantUsers, site("Accounts", "modules/Accounts/TenantUsersTable.ts", "tenantUsers"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const notKey = findOne(registry);

            expect(notKey.kind).toBe(SchemaFindingKind.ReferenceNotKey);
            expect(notKey.message).toContain("references 'tenant_a.users' columns (id), which are neither its primary key");
        });

        test("the name fallback resolves an unregistered copy's column when exactly one registered table carries the name", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey() });
            const unregisteredCopy = table("teams", { id: idPrimaryKey() });
            const posts = table("posts", { id: idPrimaryKey(), teamId: foreignId(() => unregisteredCopy.id) });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            expect(validate(registry)).toEqual([]);
        });

        test("a plain { $table, $column } object resolves through the name fallback too — the identity lookup finds no owner", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey() });
            const posts = table("posts", { id: idPrimaryKey(), teamId: bigint().asNumber() }, {
                foreignKeys: (t) => [foreignKey(t.teamId).references(() => [{ $table: "teams", $column: "id" }])],
            });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            expect(validate(registry)).toEqual([]);
        });

        test("after the name fallback, the column check runs against the REGISTERED table — a column only the copy declares is unknown", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { teamId: idPrimaryKey("team_id") });
            const unregisteredCopy = table("teams", { id: idPrimaryKey() });
            const posts = table("posts", { id: idPrimaryKey(), teamId: foreignId(() => unregisteredCopy.id) });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const unknownColumn = findOne(registry);

            expect(unknownColumn.kind).toBe(SchemaFindingKind.ReferenceColumnUnknown);
            expect(unknownColumn.tableName).toBe("posts");
            expect(unknownColumn.message).toBe("the foreign key 'posts_team_id_fkey' of 'posts' references 'teams.id', but 'teams' declares no column 'id'");
        });

        test("a referenced column the registered table does not declare is named in the finding", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey() });
            const unregisteredCopy = table("teams", { id: idPrimaryKey(), nope: text() });
            const posts = table("posts", { id: idPrimaryKey(), teamNope: text("team_nope").references(() => unregisteredCopy.nope) });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const unknownColumn = findOne(registry);

            expect(unknownColumn.kind).toBe(SchemaFindingKind.ReferenceColumnUnknown);
            expect(unknownColumn.message).toContain("references 'teams.nope', but 'teams' declares no column 'nope'");
        });

        test("after the name fallback, the key check runs against the REGISTERED table's constraints, not the copy's", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey(), slug: text() });
            const unregisteredCopy = table("teams", { id: idPrimaryKey(), slug: text().unique() });
            const posts = table("posts", { id: idPrimaryKey(), teamSlug: text("team_slug").references(() => unregisteredCopy.slug) });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const notKey = findOne(registry);

            expect(notKey.kind).toBe(SchemaFindingKind.ReferenceNotKey);
            expect(notKey.message).toContain("references 'teams' columns (slug), which are neither its primary key nor one of its unique constraints");
        });
    });

    describe("a foreign key whose target is not a whole key", () => {
        test("a plain column is neither the primary key nor a unique constraint", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey(), name: text() });
            const posts = table("posts", { id: idPrimaryKey(), teamName: text("team_name").references(() => teams.name) });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const notKey = findOne(registry);

            expect(notKey.kind).toBe(SchemaFindingKind.ReferenceNotKey);
            expect(notKey.tableName).toBe("posts");
            expect(notKey.message).toBe(
                "the foreign key 'posts_team_name_fkey' of 'posts' references 'teams' columns (name), which are neither its primary key " +
                "nor one of its unique constraints — a foreign key references a whole primary key or a whole unique constraint"
            );
        });

        test("a subset of a composite primary key is not the whole key", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { tenant: text(), code: text() }, { primaryKey: ["tenant", "code"] });
            const memberships = table("memberships", { id: idPrimaryKey(), tenant: text() }, {
                foreignKeys: (m) => [foreignKey(m.tenant).references(() => [teams.tenant])],
            });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(memberships, site("Crm", "modules/Crm/MembershipsTable.ts", "memberships"));

            const notKey = findOne(registry);

            expect(notKey.kind).toBe(SchemaFindingKind.ReferenceNotKey);
            expect(notKey.message).toContain("references 'teams' columns (tenant), which are neither its primary key");
        });

        test("a superset of a composite primary key is not the whole key", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { tenant: text(), code: text(), region: text() }, { primaryKey: ["tenant", "code"] });
            const memberships = table("memberships", { id: idPrimaryKey(), tenant: text(), code: text(), region: text() }, {
                foreignKeys: (m) => [foreignKey(m.tenant, m.code, m.region).references(() => [teams.tenant, teams.code, teams.region])],
            });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(memberships, site("Crm", "modules/Crm/MembershipsTable.ts", "memberships"));

            const notKey = findOne(registry);

            expect(notKey.kind).toBe(SchemaFindingKind.ReferenceNotKey);
            expect(notKey.message).toContain("references 'teams' columns (tenant, code, region), which are neither its primary key");
        });

        test("the whole composite primary key in REVERSED order is the key — column order is not part of the match", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { tenant: text(), code: text() }, { primaryKey: ["tenant", "code"] });
            const memberships = table("memberships", { id: idPrimaryKey(), code: text(), tenant: text() }, {
                foreignKeys: (m) => [foreignKey(m.code, m.tenant).references(() => [teams.code, teams.tenant])],
            });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(memberships, site("Crm", "modules/Crm/MembershipsTable.ts", "memberships"));

            expect(validate(registry)).toEqual([]);
        });

        test("one key column named twice is not the whole key — the match is over the set of distinct columns", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { tenant: text(), code: text() }, { primaryKey: ["tenant", "code"] });
            const memberships = table("memberships", { id: idPrimaryKey(), tenant: text(), code: text() }, {
                foreignKeys: (m) => [foreignKey(m.tenant, m.code).references(() => [teams.tenant, teams.tenant])],
            });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(memberships, site("Crm", "modules/Crm/MembershipsTable.ts", "memberships"));

            const notKey = findOne(registry);

            expect(notKey.kind).toBe(SchemaFindingKind.ReferenceNotKey);
            expect(notKey.message).toContain("references 'teams' columns (tenant, tenant), which are neither its primary key");
        });

        test("a column's own unique() is a whole unique constraint, so a reference to it is a key", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey(), slug: text().unique() });
            const posts = table("posts", { id: idPrimaryKey(), teamSlug: text("team_slug").references(() => teams.slug) });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            expect(validate(registry)).toEqual([]);
        });

        test("a table-level unique(a, b) is a whole unique constraint, so a composite reference to both columns is a key", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey(), tenant: text(), code: text() }, {
                uniques: (t) => [unique(t.tenant, t.code)],
            });
            const memberships = table("memberships", { id: idPrimaryKey(), tenant: text(), code: text() }, {
                foreignKeys: (m) => [foreignKey(m.tenant, m.code).references(() => [teams.tenant, teams.code])],
            });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(memberships, site("Crm", "modules/Crm/MembershipsTable.ts", "memberships"));

            expect(validate(registry)).toEqual([]);
        });

        test("a unique INDEX is not a unique constraint — a reference to its column is not a key", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey(), slug: text() }, {
                indexes: (t) => [index(t.slug).unique()],
            });
            const posts = table("posts", { id: idPrimaryKey(), teamSlug: text("team_slug").references(() => teams.slug) });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const notKey = findOne(registry);

            expect(notKey.kind).toBe(SchemaFindingKind.ReferenceNotKey);
            expect(notKey.message).toContain("references 'teams' columns (slug), which are neither its primary key nor one of its unique constraints");
        });

        test("an idPrimaryKey() column is the primary key, so a reference to it is a key", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey() });
            const posts = table("posts", { id: idPrimaryKey(), teamId: foreignId(() => teams.id) });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            expect(validate(registry)).toEqual([]);
        });

        test("a column referencing its own table's key resolves by identity to that same table, and the key check passes", () => {
            const registry = new SchemaRegistry();
            const categories = table("categories", {
                id: idPrimaryKey(),
                parentId: foreignId((): ReferencedColumn => categories.id).nullable(),
            });

            registry.registerTable(categories, site("Catalogue", "modules/Catalogue/CategoriesTable.ts", "categories"));

            expect(validate(registry)).toEqual([]);
        });

        test("a column referencing a non-key column of its own table is judged against that same table", () => {
            const registry = new SchemaRegistry();
            const categories = table("categories", {
                id: idPrimaryKey(),
                code: text(),
                parentCode: text().nullable().references((): ReferencedColumn => categories.code),
            });

            registry.registerTable(categories, site("Catalogue", "modules/Catalogue/CategoriesTable.ts", "categories"));

            const notKey = findOne(registry);

            expect(notKey.kind).toBe(SchemaFindingKind.ReferenceNotKey);
            expect(notKey.tableName).toBe("categories");
            expect(notKey.message).toContain(
                "the foreign key 'categories_parent_code_fkey' of 'categories' references 'categories' columns (code), which are neither its primary key"
            );
        });

        test("a table with no primary key and no unique constraint offers no key at all", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: integer(), name: text() });
            const posts = table("posts", { id: idPrimaryKey(), teamId: integer("team_id").references(() => teams.id) });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const notKey = findOne(registry);

            expect(notKey.kind).toBe(SchemaFindingKind.ReferenceNotKey);
            expect(notKey.message).toContain("references 'teams' columns (id), which are neither its primary key nor one of its unique constraints");
        });

        test("a table with one healthy and one broken foreign key yields exactly one finding, for the broken one", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey() });
            const teams = table("teams", { id: idPrimaryKey(), name: text() });
            const posts = table("posts", {
                id: idPrimaryKey(),
                userId: foreignId(() => users.id),
                teamName: text("team_name").references(() => teams.name),
            });

            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));
            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));

            const notKey = findOne(registry);

            expect(notKey.kind).toBe(SchemaFindingKind.ReferenceNotKey);
            expect(notKey.message).toContain("the foreign key 'posts_team_name_fkey' of 'posts' references 'teams' columns (name)");
        });
    });

    describe("how a reference finding is attributed", () => {
        test("the source is the referencing table's FIRST site, and the table is named by its identity key", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey(), name: text() });
            const posts = table("posts", { id: idPrimaryKey(), teamName: text("team_name").references(() => teams.name) });
            const declaringSite = site("Blog", "modules/Blog/PostsTable.ts", "posts");

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(posts, declaringSite);
            registry.registerTable(posts, site("Blog", "modules/Blog/index.ts", "posts"));

            const notKey = findOne(registry);

            expect(notKey.kind).toBe(SchemaFindingKind.ReferenceNotKey);
            expect(notKey.source).toEqual(declaringSite.source);
            expect(notKey.tableName).toBe("posts");
            expect(notKey.message).toContain(
                "the foreign key 'posts_team_name_fkey' of 'posts' references 'teams' columns (name), which are neither its primary key"
            );
        });

        test("a schema-qualified referencing table is named 'schema.name' in the finding and as the message's subject", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey(), name: text() });
            const tenantUsers = table("users", { id: idPrimaryKey(), teamName: text("team_name").references(() => teams.name) }, { schema: "tenant_a" });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(tenantUsers, site("Accounts", "modules/Accounts/TenantUsersTable.ts", "tenantUsers"));

            const notKey = findOne(registry);

            expect(notKey.kind).toBe(SchemaFindingKind.ReferenceNotKey);
            expect(notKey.tableName).toBe("tenant_a.users");
            expect(notKey.message).toStartWith("the foreign key 'users_team_name_fkey' of 'tenant_a.users' references 'teams' columns (name)");
        });
    });

    describe("enum conflicts", () => {
        test("two enumType() objects naming one type with different value lists, reached through two tables, are one finding", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey(), plan: enumType("plan", ["free", "pro"]) });
            const plans = table("plans", { id: idPrimaryKey(), tier: enumType("plan", ["free", "pro", "enterprise"]) });
            const usersSite = site("A", "modules/A/UsersTable.ts", "users");

            registry.registerTable(users, usersSite);
            registry.registerTable(plans, site("B", "modules/B/PlansTable.ts", "plans"));

            const conflict = findOne(registry);

            expect(conflict.kind).toBe(SchemaFindingKind.EnumConflict);
            expect(conflict.source).toEqual(usersSite.source);
            expect(conflict.tableName).toBe("users");
            expect(conflict.message).toBe(
                "enum type 'plan' is declared with 2 different value lists — " +
                "modules/A/UsersTable.ts (users.plan) with [\"free\",\"pro\"]; modules/B/PlansTable.ts (plans.tier) with [\"free\",\"pro\",\"enterprise\"]; " +
                "declare the type once and import it"
            );
        });

        test("a directly exported enum is described by its export name, and a finding attributed to it names no table", () => {
            const registry = new SchemaRegistry();
            const planSite = enumSite("shared", "shared/PlanType.ts", "planType");

            registry.registerEnum(enumType("plan", ["free", "pro"]), planSite);
            registry.registerTable(table("plans", { id: idPrimaryKey(), tier: enumType("plan", ["free", "pro", "enterprise"]) }), site("Billing", "modules/Billing/PlansTable.ts", "plans"));

            const conflict = findOne(registry);

            expect(conflict.kind).toBe(SchemaFindingKind.EnumConflict);
            expect(conflict.source).toEqual(planSite.source);
            expect(conflict.tableName).toBeNull();
            expect(conflict.message).toContain("— shared/PlanType.ts (planType) with [\"free\",\"pro\"]; modules/Billing/PlansTable.ts (plans.tier) with ");
        });

        test("Regression: a conflict reached first through a schema-qualified table's column names the table as schema.name — in the finding and in the site description", () => {
            // The finding's `tableName` is read off the column site the
            // registry recorded, so it must carry the identity key the
            // duplicate and reference findings carry — a bare `users`
            // here would name one table two ways across the kinds and
            // split it in sort() and the command's per-table grouping.
            const registry = new SchemaRegistry();
            const tenantUsers = table("users", { id: idPrimaryKey(), plan: enumType("plan", ["free", "pro"]) }, { schema: "tenant_a" });
            const plans = table("plans", { id: idPrimaryKey(), tier: enumType("plan", ["free", "pro", "enterprise"]) });
            const tenantUsersSite = site("A", "modules/A/TenantUsersTable.ts", "tenantUsers");

            registry.registerTable(tenantUsers, tenantUsersSite);
            registry.registerTable(plans, site("B", "modules/B/PlansTable.ts", "plans"));

            const conflict = findOne(registry);

            expect(conflict.kind).toBe(SchemaFindingKind.EnumConflict);
            expect(conflict.source).toEqual(tenantUsersSite.source);
            expect(conflict.tableName).toBe("tenant_a.users");
            expect(conflict.message).toContain(
                "— modules/A/TenantUsersTable.ts (tenant_a.users.plan) with [\"free\",\"pro\"]; modules/B/PlansTable.ts (plans.tier) with "
            );
        });

        test("three distinct value lists count as three", () => {
            const registry = new SchemaRegistry();

            registry.registerEnum(enumType("plan", ["free"]), enumSite("A", "modules/A/PlanType.ts", "planType"));
            registry.registerEnum(enumType("plan", ["free", "pro"]), enumSite("B", "modules/B/PlanType.ts", "planType"));
            registry.registerEnum(enumType("plan", ["free", "pro", "enterprise"]), enumSite("C", "modules/C/PlanType.ts", "planType"));

            const conflict = findOne(registry);

            expect(conflict.kind).toBe(SchemaFindingKind.EnumConflict);
            expect(conflict.message).toContain("enum type 'plan' is declared with 3 different value lists — ");
        });

        test("two objects with identical value lists are no conflict — the lists are compared, not the objects", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey(), plan: enumType("plan", ["free", "pro"]) });
            const plans = table("plans", { id: idPrimaryKey(), tier: enumType("plan", ["free", "pro"]) });

            registry.registerTable(users, site("A", "modules/A/UsersTable.ts", "users"));
            registry.registerTable(plans, site("B", "modules/B/PlansTable.ts", "plans"));

            expect(registry.enums()).toHaveLength(2);
            expect(validate(registry)).toEqual([]);
        });

        test("a nullable() clone of one enum carries the same value list, so it is no conflict either", () => {
            const registry = new SchemaRegistry();
            const planType = enumType("plan", ["free", "pro"]);
            const users = table("users", { id: idPrimaryKey(), plan: planType });
            const plans = table("plans", { id: idPrimaryKey(), tier: planType.nullable() });

            registry.registerTable(users, site("A", "modules/A/UsersTable.ts", "users"));
            registry.registerTable(plans, site("B", "modules/B/PlansTable.ts", "plans"));

            expect(validate(registry)).toEqual([]);
        });

        test("the same values in another ORDER are a conflict — an enum's ordering is its declaration order", () => {
            const registry = new SchemaRegistry();

            registry.registerEnum(enumType("plan", ["free", "pro"]), enumSite("A", "modules/A/PlanType.ts", "planType"));
            registry.registerEnum(enumType("plan", ["pro", "free"]), enumSite("B", "modules/B/PlanType.ts", "planType"));

            const conflict = findOne(registry);

            expect(conflict.kind).toBe(SchemaFindingKind.EnumConflict);
            expect(conflict.message).toContain("modules/A/PlanType.ts (planType) with [\"free\",\"pro\"]; modules/B/PlanType.ts (planType) with [\"pro\",\"free\"]");
        });

        test("the same type name under two schemas is two types, not a conflict", () => {
            const registry = new SchemaRegistry();

            registry.registerEnum(enumType("billing.plan", ["free", "pro"]), enumSite("A", "modules/A/PlanType.ts", "planType"));
            registry.registerEnum(enumType("crm.plan", ["trial"]), enumSite("B", "modules/B/PlanType.ts", "planType"));

            expect(validate(registry)).toEqual([]);
        });

        test("a value list is echoed as a JSON array, so a surrogate-pair value survives verbatim", () => {
            const registry = new SchemaRegistry();

            registry.registerEnum(enumType("mood", ["\u{1F642}"]), enumSite("A", "modules/A/MoodType.ts", "moodType"));
            registry.registerEnum(enumType("mood", ["\u{1F642}", "neutral"]), enumSite("B", "modules/B/MoodType.ts", "moodType"));

            const conflict = findOne(registry);

            expect(conflict.kind).toBe(SchemaFindingKind.EnumConflict);
            expect(conflict.message).toContain("(moodType) with [\"\u{1F642}\"]; ");
            expect(conflict.message).toContain("(moodType) with [\"\u{1F642}\",\"neutral\"]; ");
        });
    });

    describe("sort()", () => {
        // All-lowercase ASCII fixtures: `localeCompare` is
        // collation-aware, and a mixed-case or accented fixture would
        // pin the host's collation rather than the validator's order.
        const byMessageA = finding("a", "modules/a/x.ts", "t", SchemaFindingKind.ReferenceNotKey, "a");
        const byMessageB = finding("a", "modules/a/x.ts", "t", SchemaFindingKind.ReferenceNotKey, "b");
        const byKindFirst = finding("a", "modules/a/x.ts", "t", SchemaFindingKind.DuplicateTable, "m");
        const noTable = finding("a", "modules/a/x.ts", null, SchemaFindingKind.EnumConflict, "m");
        const laterFile = finding("a", "modules/a/y.ts", "t", SchemaFindingKind.DuplicateTable, "m");
        const laterModule = finding("b", "modules/b/a.ts", "a", SchemaFindingKind.DuplicateTable, "m");

        /*
         * These two disagree on purpose: by module "a" sorts first, by
         * file "modules/a/a.ts" sorts first. A comparator that skipped
         * the module key and fell through to the file would reverse
         * them, so the pair proves the module key is compared on its
         * own — every other fixture's file order agrees with its module
         * order and could not tell.
         */
        const laterModuleEarlierFile = finding("b", "modules/a/a.ts", "a", SchemaFindingKind.DuplicateTable, "m");
        const earlierModuleLaterFile = finding("a", "modules/z/z.ts", "t", SchemaFindingKind.DuplicateTable, "m");

        test("orders by module, then file, then table name, then kind, then message", () => {
            const sorted = SchemaValidator.sort([
                laterModule, earlierModuleLaterFile, laterFile, byMessageB, laterModuleEarlierFile, byMessageA, byKindFirst, noTable,
            ]);

            expect(sorted).toEqual([
                noTable, byKindFirst, byMessageA, byMessageB, laterFile, earlierModuleLaterFile, laterModuleEarlierFile, laterModule,
            ]);
        });

        test("module is compared before file — a later module's finding sorts after an earlier module's, whatever the file paths say", () => {
            const sorted = SchemaValidator.sort([laterModuleEarlierFile, earlierModuleLaterFile]);

            expect(sorted).toEqual([earlierModuleLaterFile, laterModuleEarlierFile]);
        });

        test("a finding with no table name sorts before any named one within the same file", () => {
            const sorted = SchemaValidator.sort([byKindFirst, noTable]);

            expect(sorted).toEqual([noTable, byKindFirst]);
        });

        test("does not mutate its input — a new list comes back and the given one keeps its order", () => {
            const input = [laterModule, byMessageB, byMessageA];
            const sorted = SchemaValidator.sort(input);

            expect(sorted).not.toBe(input);
            expect(input).toEqual([laterModule, byMessageB, byMessageA]);
            expect(sorted).toEqual([byMessageA, byMessageB, laterModule]);
        });

        test("an empty list sorts to an empty list", () => {
            expect(SchemaValidator.sort([])).toEqual([]);
        });

        test("validate() hands back sorted findings for a registry built out of module order", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey(), name: text() });
            const posts = table("posts", { id: idPrimaryKey(), teamName: text("team_name").references(() => teams.name) });

            // The duplicate check runs before the reference check, so an
            // unsorted result would list the crm duplicate first; the
            // blog reference finding sorts ahead of it by module.
            registry.registerTable(table("users", { id: idPrimaryKey() }), site("crm", "modules/crm/userstable.ts", "users"));
            registry.registerTable(table("users", { id: idPrimaryKey() }), site("crm", "modules/crm/legacyuserstable.ts", "users"));
            registry.registerTable(teams, site("crm", "modules/crm/teamstable.ts", "teams"));
            registry.registerTable(posts, site("blog", "modules/blog/poststable.ts", "posts"));

            const findings = validate(registry);

            expect(findings.map((found) => [found.source.module, found.kind])).toEqual([
                ["blog", SchemaFindingKind.ReferenceNotKey],
                ["crm", SchemaFindingKind.DuplicateTable],
            ]);
        });
    });
});
