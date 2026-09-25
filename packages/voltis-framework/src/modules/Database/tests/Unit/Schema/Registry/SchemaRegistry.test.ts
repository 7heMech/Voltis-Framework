import { describe, expect, test } from "bun:test";

import { SchemaRegistry } from "@voltis/modules/Database/Schema/Registry/SchemaRegistry";
import { alias } from "@voltis/modules/Database/Schema/Helpers/alias";
import { enumType } from "@voltis/modules/Database/Schema/Helpers/enumType";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import type { EnumSite } from "@voltis/modules/Database/Schema/Registry/Types/EnumSite";
import type { ExportSite } from "@voltis/modules/Database/Schema/Registry/Types/ExportSite";
import type { RegisteredEnum } from "@voltis/modules/Database/Schema/Registry/Types/RegisteredEnum";
import type { RegisteredTable } from "@voltis/modules/Database/Schema/Registry/Types/RegisteredTable";

/**
 * The registry is fed exactly what the schema scan's loader feeds it:
 * a table reference with the site that exported it, and an enum
 * declaration with its site. Every case here builds the declarations
 * locally and registers them by hand, because the declaration object
 * IS the subject — the registry folds by object identity, never by
 * name — and reads the entries back. No filesystem, no console.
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

describe("SchemaRegistry", () => {
    describe("identity keys", () => {
        test("a table outside a schema is identified by its bare name", () => {
            const users = table("users", { id: idPrimaryKey() });

            expect(SchemaRegistry.tableIdentityKey(users.$definition)).toBe("users");
        });

        test("a table under a schema is identified as schema.name", () => {
            const tenantUsers = table("users", { id: idPrimaryKey() }, { schema: "tenant_a" });

            expect(SchemaRegistry.tableIdentityKey(tenantUsers.$definition)).toBe("tenant_a.users");
        });

        test("an enum type outside a schema is identified by its bare type name", () => {
            expect(SchemaRegistry.enumIdentityKey(enumType("plan", ["free", "pro"]).enumType)).toBe("plan");
        });

        test("an enum type declared as 'schema.name' is identified as schema.name", () => {
            expect(SchemaRegistry.enumIdentityKey(enumType("app.plan", ["free", "pro"]).enumType)).toBe("app.plan");
        });

        test("a table name is carried into the identity key verbatim, a surrogate pair included", () => {
            // U+1F642 SLIGHTLY SMILING FACE — two UTF-16 code units, one
            // character; the key is the name as declared, not a
            // transliteration of it.
            const smiling = table("\u{1F642}", { id: idPrimaryKey() }, { schema: "tenant_a" });

            expect(SchemaRegistry.tableIdentityKey(smiling.$definition)).toBe("tenant_a.\u{1F642}");
        });
    });

    describe("registering tables", () => {
        test("an empty registry holds no tables and no enums", () => {
            const registry = new SchemaRegistry();

            expect(registry.tables()).toEqual([]);
            expect(registry.enums()).toEqual([]);
        });

        test("one registration is one entry carrying the definition, its identity key, the reference and the site", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey(), email: text() });
            const usersSite = site("Accounts", "modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts", "users");

            registry.registerTable(users, usersSite);

            const entries = registry.tables();

            expect(entries).toHaveLength(1);

            const entry = entries[0];

            if (entry === undefined)
            {
                throw new Error("unreachable — one entry was registered");
            }

            expect(entry.definition).toBe(users.$definition);
            expect(entry.identityKey).toBe("users");
            expect(entry.references).toHaveLength(1);
            expect(entry.references[0]).toBe(users);
            expect(entry.sites).toEqual([usersSite]);
        });

        test("the same reference under a second site — a barrel re-export — is one entry with two sites and one reference", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey() });
            const declaringSite = site("Accounts", "modules/Accounts/Infrastructure/Persistence/Schema/UsersTable.ts", "users");
            const barrelSite = site("Accounts", "modules/Accounts/Infrastructure/Persistence/Schema/index.ts", "users");

            registry.registerTable(users, declaringSite);
            registry.registerTable(users, barrelSite);

            const entries = registry.tables();

            expect(entries).toHaveLength(1);
            expect(entries[0]?.sites).toEqual([declaringSite, barrelSite]);
            expect(entries[0]?.references).toHaveLength(1);
            expect(entries[0]?.references[0]).toBe(users);
        });

        test("an alias() of a registered table joins the same entry as a second reference over the one definition", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey() });
            const aliased = alias(users, "u");

            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));
            registry.registerTable(aliased, site("Accounts", "modules/Accounts/UsersTable.ts", "aliasedUsers"));

            const entries = registry.tables();

            expect(entries).toHaveLength(1);
            expect(entries[0]?.definition).toBe(users.$definition);
            expect(entries[0]?.references).toHaveLength(2);
            expect(entries[0]?.references[0]).toBe(users);
            expect(entries[0]?.references[1]).toBe(aliased);
            expect(entries[0]?.sites).toHaveLength(2);
        });

        test("a second table() call under the same name is a second entry — identity is the definition object, never the name", () => {
            const registry = new SchemaRegistry();
            const billingUsers = table("users", { id: idPrimaryKey() });
            const crmUsers = table("users", { id: idPrimaryKey() });

            registry.registerTable(billingUsers, site("Billing", "modules/Billing/UsersTable.ts", "users"));
            registry.registerTable(crmUsers, site("Crm", "modules/Crm/UsersTable.ts", "users"));

            const entries = registry.tables();

            expect(entries).toHaveLength(2);
            expect(entries.map((entry) => entry.identityKey)).toEqual(["users", "users"]);
            expect(entries[0]?.definition).toBe(billingUsers.$definition);
            expect(entries[1]?.definition).toBe(crmUsers.$definition);
        });

        test("tables() lists entries in first-registration order, and a later site never moves an entry", () => {
            const registry = new SchemaRegistry();
            const teams = table("teams", { id: idPrimaryKey() });
            const users = table("users", { id: idPrimaryKey() });
            const posts = table("posts", { id: idPrimaryKey() });

            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));
            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));
            registry.registerTable(posts, site("Blog", "modules/Blog/PostsTable.ts", "posts"));
            registry.registerTable(teams, site("Crm", "modules/Crm/index.ts", "teams"));

            expect(registry.tables().map((entry) => entry.definition.name)).toEqual(["teams", "users", "posts"]);
        });

        test("tables() hands back a snapshot — mutating the returned list leaves the registry untouched", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey() });

            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));

            /*
             * The list is typed readonly; the cast is the adversarial
             * caller writing through it, so the pop lands on the very
             * array the registry handed back — a copy would prove
             * nothing about the registry.
             */
            const handedBack = registry.tables() as RegisteredTable[];

            handedBack.pop();

            expect(handedBack).toHaveLength(0);
            expect(registry.tables()).toHaveLength(1);
            expect(registry.tables()[0]?.definition).toBe(users.$definition);
        });
    });

    describe("registering enums", () => {
        test("a table with an enum column registers the enum under the table's source, attributed to the table and property", () => {
            const registry = new SchemaRegistry();
            const planType = enumType("plan", ["free", "pro"]);
            const users = table("users", { id: idPrimaryKey(), plan: planType });
            const usersSite = site("Accounts", "modules/Accounts/UsersTable.ts", "users");

            registry.registerTable(users, usersSite);

            const entries = registry.enums();

            expect(entries).toHaveLength(1);
            expect(entries[0]?.definition).toBe(planType);
            expect(entries[0]?.identityKey).toBe("plan");
            expect(entries[0]?.sites).toEqual([
                { source: usersSite.source, exportName: null, tableName: "users", propertyName: "plan" },
            ]);
        });

        test("an enum column of a schema-qualified table is attributed to the table's identity key — schema.name, never the bare name", () => {
            // The validator reads an enum finding's `tableName` off this
            // site, and the duplicate and reference findings carry the
            // identity key — so a bare name here would name one table
            // two ways across the finding kinds.
            const registry = new SchemaRegistry();
            const planType = enumType("plan", ["free", "pro"]);
            const tenantUsers = table("users", { id: idPrimaryKey(), plan: planType }, { schema: "tenant_a" });
            const tenantUsersSite = site("Accounts", "modules/Accounts/TenantUsersTable.ts", "tenantUsers");

            registry.registerTable(tenantUsers, tenantUsersSite);

            const entries = registry.enums();

            expect(entries).toHaveLength(1);
            expect(entries[0]?.identityKey).toBe("plan");
            expect(entries[0]?.sites).toEqual([
                { source: tenantUsersSite.source, exportName: null, tableName: "tenant_a.users", propertyName: "plan" },
            ]);
        });

        test("a table with no enum column registers no enum", () => {
            const registry = new SchemaRegistry();

            registry.registerTable(table("users", { id: idPrimaryKey(), email: text() }), site("Accounts", "modules/Accounts/UsersTable.ts", "users"));

            expect(registry.enums()).toEqual([]);
        });

        test("two columns of one table over the same enum object are one entry with a site per column, in column order", () => {
            const registry = new SchemaRegistry();
            const planType = enumType("plan", ["free", "pro"]);
            const users = table("users", { id: idPrimaryKey(), plan: planType, previousPlan: planType });
            const usersSite = site("Accounts", "modules/Accounts/UsersTable.ts", "users");

            registry.registerTable(users, usersSite);

            expect(registry.enums()).toHaveLength(1);
            expect(registry.enums()[0]?.sites.map((enumEntrySite) => enumEntrySite.propertyName)).toEqual(["plan", "previousPlan"]);
        });

        test("a second table sharing the SAME enum object adds a site to the one entry", () => {
            const registry = new SchemaRegistry();
            const planType = enumType("plan", ["free", "pro"]);
            const users = table("users", { id: idPrimaryKey(), plan: planType });
            const plans = table("plans", { id: idPrimaryKey(), tier: planType });
            const usersSite = site("Accounts", "modules/Accounts/UsersTable.ts", "users");
            const plansSite = site("Billing", "modules/Billing/PlansTable.ts", "plans");

            registry.registerTable(users, usersSite);
            registry.registerTable(plans, plansSite);

            const entries = registry.enums();

            expect(entries).toHaveLength(1);
            expect(entries[0]?.sites).toEqual([
                { source: usersSite.source, exportName: null, tableName: "users", propertyName: "plan" },
                { source: plansSite.source, exportName: null, tableName: "plans", propertyName: "tier" },
            ]);
        });

        test("two enumType() objects naming one type are two entries, both under the same identity key", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey(), plan: enumType("plan", ["free", "pro"]) });
            const plans = table("plans", { id: idPrimaryKey(), tier: enumType("plan", ["free", "pro"]) });

            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));
            registry.registerTable(plans, site("Billing", "modules/Billing/PlansTable.ts", "plans"));

            expect(registry.enums()).toHaveLength(2);
            expect(registry.enums().map((entry) => entry.identityKey)).toEqual(["plan", "plan"]);
        });

        test("a modifier clone — planType.nullable() — is a second declaration object and therefore a second entry", () => {
            const registry = new SchemaRegistry();
            const planType = enumType("plan", ["free", "pro"]);
            const users = table("users", { id: idPrimaryKey(), plan: planType });
            const plans = table("plans", { id: idPrimaryKey(), tier: planType.nullable() });

            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));
            registry.registerTable(plans, site("Billing", "modules/Billing/PlansTable.ts", "plans"));

            const entries = registry.enums();

            expect(entries).toHaveLength(2);
            expect(entries[0]?.definition).toBe(planType);
            expect(entries[1]?.definition).not.toBe(planType);
            expect(entries[1]?.definition.values).toEqual(["free", "pro"]);
        });

        test("registerEnum() records a directly exported enum under its export name with no table attribution", () => {
            const registry = new SchemaRegistry();
            const planType = enumType("plan", ["free", "pro"]);
            const planSite = enumSite("shared", "shared/Infrastructure/Persistence/Schema/PlanType.ts", "planType");

            registry.registerEnum(planType, planSite);

            const entries = registry.enums();

            expect(entries).toHaveLength(1);
            expect(entries[0]?.definition).toBe(planType);
            expect(entries[0]?.identityKey).toBe("plan");
            expect(entries[0]?.sites).toEqual([planSite]);
        });

        test("an enum exported directly AND reached through a table's column is one entry with both sites", () => {
            const registry = new SchemaRegistry();
            const planType = enumType("plan", ["free", "pro"]);
            const users = table("users", { id: idPrimaryKey(), plan: planType });
            const planSite = enumSite("shared", "shared/PlanType.ts", "planType");
            const usersSite = site("Accounts", "modules/Accounts/UsersTable.ts", "users");

            registry.registerEnum(planType, planSite);
            registry.registerTable(users, usersSite);

            const entries = registry.enums();

            expect(entries).toHaveLength(1);
            expect(entries[0]?.sites).toEqual([
                planSite,
                { source: usersSite.source, exportName: null, tableName: "users", propertyName: "plan" },
            ]);
        });

        test("a schema-qualified enum type is keyed as schema.name, apart from a bare type of the same name", () => {
            const registry = new SchemaRegistry();

            registry.registerEnum(enumType("app.plan", ["free"]), enumSite("shared", "shared/AppPlanType.ts", "appPlanType"));
            registry.registerEnum(enumType("plan", ["free"]), enumSite("shared", "shared/PlanType.ts", "planType"));

            expect(registry.enums().map((entry) => entry.identityKey)).toEqual(["app.plan", "plan"]);
        });

        test("enums() hands back a snapshot — mutating the returned list leaves the registry untouched", () => {
            const registry = new SchemaRegistry();
            const planType = enumType("plan", ["free", "pro"]);

            registry.registerEnum(planType, enumSite("shared", "shared/PlanType.ts", "planType"));

            // The same adversarial write-through as the tables() case.
            const handedBack = registry.enums() as RegisteredEnum[];

            handedBack.pop();

            expect(handedBack).toHaveLength(0);
            expect(registry.enums()).toHaveLength(1);
            expect(registry.enums()[0]?.definition).toBe(planType);
        });
    });

    describe("findTablesNamed()", () => {
        test("returns every registered table carrying the unqualified name — a bare table and a schema-qualified one alike", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey() });
            const tenantUsers = table("users", { id: idPrimaryKey() }, { schema: "tenant_a" });
            const teams = table("teams", { id: idPrimaryKey() });

            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));
            registry.registerTable(tenantUsers, site("Accounts", "modules/Accounts/TenantUsersTable.ts", "tenantUsers"));
            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));

            const named = registry.findTablesNamed("users");

            expect(named.map((entry) => entry.identityKey)).toEqual(["users", "tenant_a.users"]);
        });

        test("returns an empty list for a name no registered table carries", () => {
            const registry = new SchemaRegistry();

            registry.registerTable(table("users", { id: idPrimaryKey() }), site("Accounts", "modules/Accounts/UsersTable.ts", "users"));

            expect(registry.findTablesNamed("teams")).toEqual([]);
        });

        test("matches the unqualified name exactly — a schema-qualified key, another case and the empty string find nothing", () => {
            const registry = new SchemaRegistry();

            registry.registerTable(table("users", { id: idPrimaryKey() }, { schema: "tenant_a" }), site("Accounts", "modules/Accounts/TenantUsersTable.ts", "tenantUsers"));

            expect(registry.findTablesNamed("tenant_a.users")).toEqual([]);
            expect(registry.findTablesNamed("Users")).toEqual([]);
            expect(registry.findTablesNamed("")).toEqual([]);
        });
    });

    describe("findTableOwningColumn()", () => {
        test("returns the entry one of whose registered references owns the exact column object", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey(), email: text() });
            const teams = table("teams", { id: idPrimaryKey() });

            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));
            registry.registerTable(teams, site("Crm", "modules/Crm/TeamsTable.ts", "teams"));

            const owner = registry.findTableOwningColumn(users.email);

            expect(owner).not.toBeNull();
            expect(owner?.definition).toBe(users.$definition);
        });

        test("an alias's column is unowned until that alias is registered, and then resolves to the table's entry", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey(), email: text() });
            const aliased = alias(users, "u");

            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));

            expect(registry.findTableOwningColumn(aliased.email)).toBeNull();

            registry.registerTable(aliased, site("Accounts", "modules/Accounts/UsersTable.ts", "aliasedUsers"));

            expect(registry.findTableOwningColumn(aliased.email)?.definition).toBe(users.$definition);
        });

        test("a column of an unregistered table is unowned, even when a registered table carries the same name", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey(), email: text() });
            const copy = table("users", { id: idPrimaryKey(), email: text() });

            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));

            expect(registry.findTableOwningColumn(copy.email)).toBeNull();
        });

        test("ownership is judged by identity, not shape — an object with the column's $table and $column is unowned", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey(), email: text() });

            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));

            expect(registry.findTableOwningColumn({ $table: "users", $column: "email" })).toBeNull();
        });

        test("an integer column is found as readily as a text one — the lookup walks every registered column", () => {
            const registry = new SchemaRegistry();
            const users = table("users", { id: idPrimaryKey(), email: text(), teamId: integer("team_id") });

            registry.registerTable(users, site("Accounts", "modules/Accounts/UsersTable.ts", "users"));

            expect(registry.findTableOwningColumn(users.teamId)?.identityKey).toBe("users");
            expect(registry.findTableOwningColumn(users.id)?.identityKey).toBe("users");
        });
    });
});
