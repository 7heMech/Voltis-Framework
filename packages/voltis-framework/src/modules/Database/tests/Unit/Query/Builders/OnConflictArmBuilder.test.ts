import { describe, expect, test } from "bun:test";

import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { RecordingQueryTarget, driverResult } from "@voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { excluded } from "@voltis/modules/Database/Query/Helpers/excluded";
import { teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";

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
    });
});
