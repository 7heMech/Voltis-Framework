import { describe, expect, test } from "bun:test";

import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { RecordingQueryTarget, driverResult } from "@voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { excluded } from "@voltis/modules/Database/Query/Helpers/excluded";
import { articles, memberships, teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "@voltis/modules/Database/Schema/Helpers/timestamps";
import type { AssignmentNode } from "@voltis/modules/Database/Query/Ast/WriteNode";
import type { InsertStatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";

/**
 * The upsert arm. `doUpdateFromExcluded()` is the one-line upsert, and
 * its column domain is the insert's OWN supplied columns: in Postgres
 * `excluded.<col>` for a column the insert never named holds that
 * column's applied DEFAULT, so copying every declared column would
 * silently reset data nobody mentioned.
 */

function harness(): QueryBuilderFactory
{
    const target = new RecordingQueryTarget();

    target.scriptDefaultResult(driverResult([], []));

    return new QueryBuilderFactory(buildQueryBuilderDependencies(target));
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
 * A primary key the insert SUPPLIES: a plain integer, no identity and
 * no default, so the key sits in the insert's own column list and the
 * copy has to leave it out by the primary-key rule. `teams` and
 * `articles` key on a serial or a generated identity the cases over
 * them never supply, so there the rule is never the reason the key is
 * missing. The other columns are optional on insert, so a key-only
 * row is legal.
 */
const invoices = table("invoices", {
    id: integer().primaryKey(),
    reference: text().nullable(),
    total: integer().default(0),
});

/**
 * The assignments of a `do update` arm — an empty list for any other
 * arm, so a shape assertion reads as the list it pins.
 */
function assignmentsOf(insert: { readonly node: InsertStatementNode }): readonly AssignmentNode[]
{
    const action = insert.node.onConflict?.action;

    return action?.kind === "do_update" ? action.assignments : [];
}

describe("OnConflictArmBuilder", () => {
    describe("doNothing() and doUpdate()", () => {
        test("doNothing() emits the bare arm", () => {
            expect(harness().insert(teams).values({ name: "a" }).onConflict(teams.id).doNothing().toSql().text)
                .toContain("on conflict (\"id\") do nothing");
        });

        test("doUpdate() takes the proposed row through excluded()", () => {
            expect(
                harness().insert(teams).values({ name: "a" }).onConflict(teams.id).doUpdate({ set: { name: excluded(teams.name) } }).toSql().text
            ).toContain("do update set \"name\" = excluded.\"name\"");
        });

        test("doUpdate() takes a where clause on the arm", () => {
            expect(
                harness().insert(teams).values({ name: "a" }).onConflict(teams.id)
                    .doUpdate({ set: { name: excluded(teams.name) }, where: teams.name.ne("locked") })
                    .toSql().text
            ).toContain("where");
        });
    });

    describe("doUpdateFromExcluded()", () => {
        test("Regression: it needs the insert's rows FIRST — its column domain is what the insert supplies", () => {
            // Reading the target's whole column set instead reset every
            // unmentioned column to its default on a conflict.
            const error = captureQueryBuildError(() => harness().insert(teams).onConflict(teams.id).doUpdateFromExcluded());

            expect(error.message).toContain("doUpdateFromExcluded() reads the insert's own column list");
            expect(error.message).toContain("call values() or columns(...).from() first");
        });

        test("the no-argument form copies the insert's supplied columns, minus the conflict columns and the key", () => {
            const compiled = harness()
                .insert(teams).values({ name: "core", journal: "note" })
                .onConflict(teams.id).doUpdateFromExcluded()
                .toSql();

            expect(compiled.text).toContain("\"name\" = excluded.\"name\"");
            expect(compiled.text).toContain("\"journal\" = excluded.\"journal\"");
            expect(compiled.text).not.toContain("\"id\" = excluded.\"id\"");
        });

        test("a column the conflict target names is excluded from the copy", () => {
            const compiled = harness()
                .insert(teams).values({ name: "core", journal: "note" })
                .onConflict(teams.name).doUpdateFromExcluded()
                .toSql();

            expect(compiled.text).not.toContain("\"name\" = excluded.\"name\"");
            expect(compiled.text).toContain("\"journal\" = excluded.\"journal\"");
        });

        test("a LISTED column the insert does not supply is refused, explaining what excluded would carry", () => {
            const error = captureQueryBuildError(() =>
                harness().insert(teams).values({ name: "a" }).onConflict(teams.id).doUpdateFromExcluded(teams.journal as never)
            );

            expect(error.message).toContain("doUpdateFromExcluded() cannot copy 'journal' — the insert does not supply it");
            expect(error.message).toContain("would carry the column's default rather than a proposed value");
        });

        // On a table with the `timestamps` option the assembled INSERT
        // supplies both times itself, so excluded.<time> carries the
        // insert's stamp, not only a default: the reason says so.
        test.each([
            ["createdAt", "created_at"],
            ["updatedAt", "updated_at"],
        ])("a listed time the timestamps option stamps (%s) is refused for that reason, not as a column left to its default", (propertyName, columnName) => {
            const stampedNotes = table("stamped_notes", {
                id: integer().primaryKey(),
                body: text(),
                ...timestamps(),
            }, { timestamps: true });
            const listedColumn = propertyName === "createdAt" ? stampedNotes.createdAt : stampedNotes.updatedAt;

            const error = captureQueryBuildError(() =>
                harness().insert(stampedNotes).values({ id: 1, body: "a" }).onConflict(stampedNotes.id).doUpdateFromExcluded(listedColumn as never)
            );

            expect(error.message).toContain(`doUpdateFromExcluded() cannot copy '${propertyName}' — the table's timestamps option stamps it`);
            expect(error.message).toContain(`excluded.${columnName} would carry the insert's own stamp or the column's default`);
            expect(error.message).not.toContain("the insert does not supply it");
        });

        test("a domain with nothing left is refused rather than emitting an empty set clause", () => {
            const error = captureQueryBuildError(() =>
                harness().insert(teams).values({ name: "a" }).onConflict(teams.name).doUpdateFromExcluded()
            );

            expect(error.message).toContain("every column the insert supplies is a conflict column or the primary key");
        });

        test("a column of another table is refused, naming both", () => {
            const error = captureQueryBuildError(() =>
                harness().insert(teams).values({ name: "a" }).onConflict(teams.id).doUpdateFromExcluded(users.email as never)
            );

            expect(error.message).toContain("doUpdateFromExcluded() takes columns of 'teams' — received a column of 'users'");
        });

        test("under a named constraint the primary key is still excluded — a key is never copied from the proposal", () => {
            const compiled = harness()
                .insert(teams).values({ name: "core", journal: "note" })
                .onConflictOnConstraint("teams_name_key").doUpdateFromExcluded()
                .toSql();

            expect(compiled.text).not.toContain("\"id\" = excluded.\"id\"");
            expect(compiled.text).toContain("\"name\" = excluded.\"name\"");
        });

        test("a primary key the insert SUPPLIES is left out of the no-argument copy by the key rule alone, while the supplied non-key columns are copied — the proposed key would move the existing row's", () => {
            // A named constraint names no column, so nothing but the
            // primary-key rule can be the reason `id` is missing here.
            const insert = harness()
                .insert(invoices).values({ id: 7, reference: "inv-7", total: 10 })
                .onConflictOnConstraint("invoices_reference_key").doUpdateFromExcluded();

            expect(insert.node.columns).toEqual(["id", "reference", "total"]);
            expect(assignmentsOf(insert)).toEqual([
                { kind: "assignment", column: "reference", value: { kind: "excluded", column: "reference" } },
                { kind: "assignment", column: "total", value: { kind: "excluded", column: "total" } },
            ]);
        });

        test("a supplied key and the conflict columns are left out together, leaving only the columns neither rule names", () => {
            const insert = harness()
                .insert(invoices).values({ id: 7, reference: "inv-7", total: 10 })
                .onConflict(invoices.reference).doUpdateFromExcluded();

            expect(assignmentsOf(insert)).toEqual([
                { kind: "assignment", column: "total", value: { kind: "excluded", column: "total" } },
            ]);
        });

        test("every column of a supplied COMPOSITE key is left out — the rule walks the whole key, not its first column", () => {
            const insert = harness()
                .insert(memberships).values({ userId: 1, teamId: 2, role: "admin" })
                .onConflictOnConstraint("memberships_pkey").doUpdateFromExcluded();

            expect(insert.node.columns).toEqual(["user_id", "team_id", "role"]);
            expect(assignmentsOf(insert)).toEqual([
                { kind: "assignment", column: "role", value: { kind: "excluded", column: "role" } },
            ]);
        });

        test("a supplied key that is the ONLY supplied column leaves the domain empty by the key rule alone, and the refusal says so", () => {
            const error = captureQueryBuildError(() =>
                harness().insert(invoices).values({ id: 7 }).onConflictOnConstraint("invoices_pkey").doUpdateFromExcluded()
            );

            expect(error.message).toContain("doUpdateFromExcluded() finds no column to update");
            expect(error.message).toContain("every column the insert supplies is a conflict column or the primary key");
        });
    });
});

describe("OnConflictArmBuilder — a generated column has no write key", () => {
    // `articles.id` is an identity generated always and `articles.slug`
    // a stored generation expression; `articles.legacyNumber` is an
    // identity generated BY DEFAULT, which an arm may still set. Every
    // refused call casts the value or the column reference because the
    // type level already rules it out; the type-tier negatives are
    // pinned in the write-shape type file.
    const GENERATED_REFUSAL = "the database generates its value; omit the key and read it back with returning()";

    describe("doUpdateFromExcluded()", () => {
        test.each([
            ["an identity column generated always", articles.id, "id"],
            ["a column with a generation expression", articles.slug, "slug"],
        ])("listing %s is refused as generated BEFORE it is judged unsupplied — the insert could never supply it", (_label, column, propertyName) => {
            // The cast reaches the runtime refusal past `WritableColumnOfTarget`.
            const error = captureQueryBuildError(() =>
                harness().insert(articles).values({ title: "t" }).onConflict(articles.id).doUpdateFromExcluded(column as never)
            );

            expect(error.message).toContain(`doUpdateFromExcluded() cannot set '${propertyName}' of 'articles' — ${GENERATED_REFUSAL}`);
            expect(error.message).not.toContain("the insert does not supply it");
        });

        test("the no-argument form copies the supplied columns — the by-default identity included — and never the key or the generated column", () => {
            const insert = harness()
                .insert(articles).values({ title: "t", legacyNumber: 3 })
                .onConflict(articles.id).doUpdateFromExcluded();
            const onConflict = insert.node.onConflict;

            expect(onConflict?.action.kind).toBe("do_update");
            expect(onConflict?.action.kind === "do_update" ? onConflict.action.assignments : []).toEqual([
                { kind: "assignment", column: "title", value: { kind: "excluded", column: "title" } },
                { kind: "assignment", column: "legacy_number", value: { kind: "excluded", column: "legacy_number" } },
            ]);
        });
    });

    describe("doUpdate({ set })", () => {
        test("setting a column with a generation expression is refused under the arm's own verb", () => {
            const error = captureQueryBuildError(() =>
                harness().insert(articles).values({ title: "t" }).onConflict(articles.id).doUpdate({ set: { slug: "x" } as never })
            );

            expect(error.message).toContain(`doUpdate({ set }) cannot set 'slug' of 'articles' — ${GENERATED_REFUSAL}`);
        });

        test("setting an identity column generated BY DEFAULT from the proposed row is allowed", () => {
            const insert = harness()
                .insert(articles).values({ title: "t", legacyNumber: 3 })
                .onConflict(articles.id).doUpdate({ set: { legacyNumber: excluded(articles.legacyNumber) } });
            const onConflict = insert.node.onConflict;

            expect(onConflict?.action.kind).toBe("do_update");
            expect(onConflict?.action.kind === "do_update" ? onConflict.action.assignments : []).toEqual([
                { kind: "assignment", column: "legacy_number", value: { kind: "excluded", column: "legacy_number" } },
            ]);
        });
    });
});
