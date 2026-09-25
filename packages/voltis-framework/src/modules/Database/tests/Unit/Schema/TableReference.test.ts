import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { EncryptedPlaintextKind } from "@voltis/modules/Database/Types/ColumnEncryption";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SPLICE_INTO } from "@voltis/modules/Database/Sql/SpliceProtocol";
import { alias } from "@voltis/modules/Database/Schema/Helpers/alias";
import { index } from "@voltis/modules/Database/Schema/Helpers/index";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { teams, tenantUsers, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { SpliceSink } from "@voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlSpliceable } from "@voltis/modules/Database/Sql/SpliceProtocol";
import type { TableReference } from "@voltis/modules/Database/Schema/TableReference";

/**
 * What `table()` hands userland: one column object per declared
 * property as an own property, the `$`-prefixed metadata beside them,
 * and the source node every later layer reads. The cipher purpose a
 * reference derives is pinned here because it is persisted inside
 * every token: changing how it is derived would strand stored rows.
 *
 * The two-phase `table()` is pinned here too — the provisional
 * reference a constraint callback receives versus the final one it
 * returns. What the callbacks may declare, and the names the table
 * gives them, belong to the constraint and `TableDefinition` suites.
 */

const dialect = new PostgresDialect();

/**
 * Every table reference a two-phase case's callback received, kept so
 * the test can compare it with what `table()` returned.
 */
type HandedReferences = TableReference<string, ColumnDefinitions>[];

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

/** Splices through the protocol into a bare sink, so the emitted text and binds can be read without a compiler. */
function spliceOf(spliceable: SqlSpliceable): { readonly text: string; readonly parameters: readonly unknown[] }
{
    const sink: SpliceSink = { textPieces: [], parameters: [], declaredLock: null, encryptedParameters: [] };

    spliceable[SPLICE_INTO](sink, dialect);

    return { text: sink.textPieces.join(""), parameters: sink.parameters };
}

describe("TableReference", () => {
    describe("the $-prefixed metadata", () => {
        test("carries the table's name, its query-local alias and the definition it was built from", () => {
            expect(users.$name).toBe("users");
            expect(users.$alias).toBe("users");
            expect(users.$definition.name).toBe("users");
        });

        test("$columns is every declared column in declaration order, and $primaryKey the key's columns", () => {
            expect(users.$columns.slice(0, 3).map((column) => column.$column)).toEqual(["id", "email", "name"]);
            expect(users.$primaryKey.map((column) => column.$column)).toEqual(["id"]);
        });

        test("a table with no declared key has an empty $primaryKey — absence is never a guessed column", () => {
            expect(table("stateless", { body: text() }).$primaryKey).toEqual([]);
        });

        test("$freeAliases is empty: a declared table leaves no reference for an outer query to resolve", () => {
            expect(users.$freeAliases).toEqual([]);
        });
    });

    describe("column properties", () => {
        test("each declared property is an own, enumerable, NON-writable property holding its column object", () => {
            const descriptor = Object.getOwnPropertyDescriptor(users, "email");

            expect(descriptor?.enumerable).toBe(true);
            expect(descriptor?.writable).toBe(false);
            expect(descriptor?.configurable).toBe(false);
        });

        test("assigning over a column property fails loud rather than silently replacing the reference", () => {
            expect(() => {
                (users as unknown as Record<string, unknown>)["email"] = "clobbered";
            }).toThrow(TypeError);
        });

        test("every non-$ own key is a declared column, and every declared property is present", () => {
            const ownColumnKeys = Object.keys(users).filter((key) => key.startsWith("$") === false);

            expect(ownColumnKeys).toEqual(users.$definition.columns.map((column) => column.propertyName));
        });

        test("$column() hands back the same object the property does", () => {
            expect(users.$column("email")).toBe(users.email);
        });

        test("$column() on an undeclared property names the table AND the alias it was reached through", () => {
            const aliased = alias(users, "u");
            const error = captureQueryBuildError(() => aliased.$column("nickname" as never));

            expect(error.message).toContain("table 'users' (as 'u') declares no column 'nickname'");
        });
    });

    describe("alias()", () => {
        test("re-qualifies every column while keeping the table name and the definition's identity", () => {
            const aliased = alias(users, "u");

            expect(aliased.$alias).toBe("u");
            expect(aliased.$name).toBe("users");
            expect(aliased.$definition).toBe(users.$definition);
            expect(aliased.email.$table).toBe("u");
        });

        test("builds a fresh reference — the original's columns are untouched", () => {
            alias(users, "u2");

            expect(users.email.$table).toBe("users");
        });

        test("an empty alias is refused", () => {
            const error = captureQueryBuildError(() => alias(users, ""));

            expect(error.message).toContain("a table alias must be a non-empty name without NUL characters");
        });

        test("a NUL inside an alias is refused by the same guard", () => {
            const error = captureQueryBuildError(() => alias(users, "u\x00v"));

            expect(error.message).toContain("a table alias must be a non-empty name without NUL characters");
            expect("u\x00v".charCodeAt(1)).toBe(0);
        });

        test("Regression: a '__proto__' alias is refused at the call — it used to reach row assembly, after the statement had run", () => {
            expect(captureQueryBuildError(() => alias(users, "__proto__")).message)
                .toContain("a table alias cannot be '__proto__' — as a row key it would set the prototype, not a property");
        });
    });

    describe("$except()", () => {
        test("keeps every remaining column in declaration order", () => {
            const remaining = users.$except(users.email, users.name);

            expect(remaining.$columns.slice(0, 3).map((column) => column.$column)).toEqual(["id", "plan", "balance"]);
            expect(remaining.$columns.length).toBe(users.$columns.length - 2);
        });

        test("excluding nothing keeps the whole set", () => {
            expect(users.$except().$columns.length).toBe(users.$columns.length);
        });

        test("the set records the alias it was taken over", () => {
            const aliased = alias(users, "u");

            expect(aliased.$except(aliased.email).$alias).toBe("u");
        });

        test("a column of ANOTHER table is refused, naming both aliases", () => {
            const error = captureQueryBuildError(() => users.$except(teams.id as never));

            expect(error.message).toContain("$except() on 'users' only accepts its own columns — received a column of 'teams'");
        });

        test("over an alias, a column of the UNALIASED table is refused — the alias is the identity that must match", () => {
            const aliased = alias(users, "u");
            const error = captureQueryBuildError(() => aliased.$except(users.email as never));

            expect(error.message).toContain("$except() on 'u' only accepts its own columns — received a column of 'users'");
        });
    });

    describe("$toSourceNode()", () => {
        test("carries the name, the schema and the primary key by property name", () => {
            const node = users.$toSourceNode();

            expect(node.kind).toBe("table");
            expect(node.name).toBe("users");
            expect(node.schema).toBeNull();
            expect(node.alias).toBe("users");
            expect(node.primaryKey).toEqual(["id"]);
        });

        test("a schema-qualified declaration carries its schema", () => {
            expect(tenantUsers.$toSourceNode().schema).toBe("tenant_a");
        });

        test("each column carries its property, its resolved column name, its family and its declared decode", () => {
            const node = users.$toSourceNode();
            const loginCount = node.columns.find((column) => column.property === "loginCount");
            const bigCountNumber = node.columns.find((column) => column.property === "bigCountNumber");

            expect(loginCount).toMatchObject({ property: "loginCount", column: "login_count", family: ColumnFamily.Numeric, decode: DeclaredDecode.None });
            expect(bigCountNumber).toMatchObject({ column: "big_count_number", decode: DeclaredDecode.Number });
        });

        test("only an encrypted column carries cipher facts", () => {
            const node = users.$toSourceNode();

            expect(node.columns.find((column) => column.property === "email")).not.toHaveProperty("encryption");
            expect(node.columns.find((column) => column.property === "journal")?.encryption).toBeDefined();
        });
    });

    describe("the cipher purpose a column reference derives", () => {
        test("an unqualified table derives 'database.column:<table>.<column>' from the SQL names", () => {
            const journal = users.$toSourceNode().columns.find((column) => column.property === "journal");

            expect(journal?.encryption).toEqual({ purpose: "database.column:users.journal", plaintextKind: EncryptedPlaintextKind.Text });
        });

        test("a schema-qualified table carries the schema, so the same table name under two schemas is two purposes", () => {
            const tenantJournal = tenantUsers.$toSourceNode().columns.find((column) => column.property === "journal");

            expect(tenantJournal?.encryption?.purpose).toBe("database.column:tenant_a.users.journal");
            expect(tenantJournal?.encryption?.purpose).not.toBe("database.column:users.journal");
        });

        test("Regression: a table literally named `tenant.users` and `users` under the schema `tenant` are two columns, so their references carry two purposes", () => {
            const dotted = table("tenant.users", { secret: text().encrypted() });
            const qualified = table("users", { secret: text().encrypted() }, { schema: "tenant" });
            const purposeOf = (declared: typeof dotted | typeof qualified): string | undefined =>
                declared.$toSourceNode().columns.find((column) => column.property === "secret")?.encryption?.purpose;

            expect(purposeOf(dotted)).toBe("database.column:tenant\\.users.secret");
            expect(purposeOf(qualified)).toBe("database.column:tenant.users.secret");
            expect(dotted.secret.encryption?.purpose).toBe(purposeOf(dotted));
            expect(qualified.secret.encryption?.purpose).toBe(purposeOf(qualified));
        });

        test("an explicit purpose is used verbatim, and carries the declaration's plaintext kind", () => {
            const profile = users.$toSourceNode().columns.find((column) => column.property === "profile");

            expect(profile?.encryption).toEqual({ purpose: "users.profile", plaintextKind: EncryptedPlaintextKind.Json });
        });

        test("an ALIAS derives the same purpose as the bare reference — the owner is the declared table, never the query-local alias", () => {
            const bare = users.$toSourceNode().columns.find((column) => column.property === "journal");
            const aliased = alias(users, "u").$toSourceNode().columns.find((column) => column.property === "journal");

            expect(aliased?.encryption).toEqual(bare?.encryption);
        });
    });

    describe("the splice protocol", () => {
        test("a plain table writes its escaped name with no binds", () => {
            expect(spliceOf(users)).toEqual({ text: "\"users\"", parameters: [] });
        });

        test("a schema-qualified table writes both parts, each escaped", () => {
            const qualified = table("users", { id: serial().primaryKey() }, { schema: "app" });

            expect(spliceOf(qualified).text).toBe("\"app\".\"users\"");
        });

        test("an aliased table writes the alias clause the grammar emits in a from list", () => {
            expect(spliceOf(alias(users, "u")).text).toBe("\"users\" as \"u\"");
        });
    });

    describe("the two-phase table() — a constraint callback sees a provisional reference", () => {
        test("the reference handed to the callback is NOT the returned one, and its definition holds only the lifted entries", () => {
            const handedReferences: HandedReferences = [];
            const declared = table("t", { id: serial().primaryKey(), email: text().index(), name: text() }, {
                indexes: (t) => {
                    handedReferences.push(t);

                    return [index(t.name)];
                },
            });
            const provisional = handedReferences[0];

            expect(handedReferences).toHaveLength(1);
            expect(provisional).not.toBe(declared);
            expect(provisional.$definition).not.toBe(declared.$definition);
            expect(provisional.$definition.indexes.map((entry) => entry.name)).toEqual(["t_email_idx"]);
            expect(declared.$definition.indexes.map((entry) => entry.name)).toEqual(["t_email_idx", "t_name_idx"]);
        });

        test("the provisional reference is a complete table — the callback writes its declarations against real column objects", () => {
            const handedReferences: HandedReferences = [];

            table("t", { id: serial().primaryKey(), email: text() }, {
                indexes: (t) => {
                    handedReferences.push(t);

                    return [index(t.email)];
                },
            });

            expect(handedReferences[0].$name).toBe("t");
            expect(handedReferences[0].$alias).toBe("t");
            expect(handedReferences[0].$column("email").$column).toBe("email");
            expect(handedReferences[0].$primaryKey.map((column) => column.$column)).toEqual(["id"]);
        });

        test("the callback runs exactly once per table() call — the second phase reuses what the first resolved", () => {
            let callbackRuns = 0;

            table("t", { id: serial().primaryKey(), name: text() }, {
                indexes: (t) => {
                    callbackRuns += 1;

                    return [index(t.name)];
                },
            });

            expect(callbackRuns).toBe(1);
        });

        test("alias() of the final reference shares the SAME definition, so the resolved constraints ride along", () => {
            const declared = table("t", { id: serial().primaryKey(), email: text().index(), name: text() }, {
                indexes: (t) => [index(t.name)],
            });
            const aliased = alias(declared, "t2");

            expect(aliased.$definition).toBe(declared.$definition);
            expect(aliased.$definition.indexes.map((entry) => entry.name)).toEqual(["t_email_idx", "t_name_idx"]);
        });

        test("a callback returning nothing still yields a complete reference carrying the lifted set", () => {
            const declared = table("t", { id: serial().primaryKey(), email: text().index().unique() }, { indexes: () => [] });

            expect(declared.$definition.indexes.map((entry) => entry.name)).toEqual(["t_email_idx"]);
            expect(declared.$definition.uniqueConstraints.map((entry) => entry.name)).toEqual(["t_email_key"]);
            expect(declared.email.$column).toBe("email");
            expect(declared.$primaryKey.map((column) => column.$column)).toEqual(["id"]);
        });

        test("$toSourceNode() carries no constraint facts — the query path reads none of them", () => {
            const declared = table("t", {
                id: serial().primaryKey(),
                email: text().index().unique(),
                teamId: integer().references(() => teams.id, { onDelete: "cascade" }),
            }, {
                indexes: (t) => [index(t.email.lower())],
            });
            const node = declared.$toSourceNode();

            expect(Object.keys(node).sort()).toEqual(["alias", "columns", "kind", "name", "primaryKey", "schema"]);
            expect(node.columns.map((column) => Object.keys(column).sort())).toEqual([
                ["column", "decode", "family", "property"],
                ["column", "decode", "family", "property"],
                ["column", "decode", "family", "property"],
            ]);
            expect(JSON.stringify(node)).not.toContain("t_email_idx");
            expect(JSON.stringify(node)).not.toContain("t_email_key");
            expect(JSON.stringify(node)).not.toContain("t_team_id_fkey");
            expect(JSON.stringify(node)).not.toContain("cascade");
        });
    });
});
