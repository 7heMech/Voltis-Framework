import { describe, expect, test } from "bun:test";

import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { RecordingQueryTarget, driverResult } from "@voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { archive, authors, books } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import type { MergeQueryBuilder } from "@voltis/modules/Database/Query/Builders/MergeQueryBuilder";

/**
 * A MERGE reads its source through ON, the one place a soft-delete
 * filter could go, and there a retired source row would count as NOT
 * MATCHED and fire the insert arms. So a soft-delete table is refused
 * as a merge's source unless the merge says `withTrashed()`, and the
 * refusal fires as the statement is built, before any SQL: the fix is
 * a filtered named query, whose own builder holds the filter. A merge's
 * target, like every write's, is never filtered.
 */

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

const MERGE_REFUSAL = "merge() cannot read the soft-delete table 'authors' as its source";

/** A recording target answering every statement with no rows, and the builders over it. */
function recordingHarness(): { readonly target: RecordingQueryTarget; readonly recordingBuilders: QueryBuilderFactory }
{
    const target = new RecordingQueryTarget();

    target.scriptDefaultResult(driverResult([], [], 0));

    return { target, recordingBuilders: new QueryBuilderFactory(buildQueryBuilderDependencies(target)) };
}

/** A merge into `archive` from the soft-delete table `authors`, with one arm. */
function mergeFromAuthors(mergeBuilders: QueryBuilderFactory): MergeQueryBuilder<typeof archive, typeof authors>
{
    return mergeBuilders.merge(archive).using(authors, archive.id.eq(authors.id)).whenMatched().thenDelete();
}

describe("MERGE and the soft-delete read filter", () => {
    describe("a soft-delete table as the source, without withTrashed()", () => {
        test.each([
            ["execute()", (mergeBuilders: QueryBuilderFactory) => mergeFromAuthors(mergeBuilders).execute()],
            ["returning()", async (mergeBuilders: QueryBuilderFactory) => mergeFromAuthors(mergeBuilders).returning()],
            ["toSql()", async (mergeBuilders: QueryBuilderFactory) => mergeFromAuthors(mergeBuilders).toSql()],
            ["dump()", async (mergeBuilders: QueryBuilderFactory) => mergeFromAuthors(mergeBuilders).dump(() => undefined)],
            ["explain()", (mergeBuilders: QueryBuilderFactory) => mergeFromAuthors(mergeBuilders).explain()],
        ])("is refused at %s, and nothing is sent", async (_moment, run) => {
            const { target, recordingBuilders } = recordingHarness();

            const refusal = await FailureCapture.rejection(() => run(recordingBuilders), QueryBuildError);

            expect(refusal.message).toContain(MERGE_REFUSAL);
            expect(target.executedStatements).toEqual([]);
        });

        test("the refusal says why, and names both ways on", () => {
            const refusal = FailureCapture.thrown(() => mergeFromAuthors(builders).toSql(), QueryBuildError);

            expect(refusal.message).toContain("would turn a retired source row into NOT MATCHED and fire the insert arms");
            expect(refusal.message).toContain("merge from a filtered named query (from(table).as(name))");
            expect(refusal.message).toContain("call withTrashed() to merge every row, retired ones included");
        });
    });

    describe("withTrashed()", () => {
        test("merges every source row, retired ones included, with no filter in ON", () => {
            expect(mergeFromAuthors(builders).withTrashed().toSql().text).toBe(
                "merge into \"archive\" using \"authors\" on \"archive\".\"id\" = \"authors\".\"id\" when matched then delete"
            );
        });

        test("may name the source, and only the source: another soft-delete table is one the merge does not read", () => {
            expect(mergeFromAuthors(builders).withTrashed(authors).toSql().text).toBe(mergeFromAuthors(builders).withTrashed().toSql().text);

            const refusal = FailureCapture.thrown(() => mergeFromAuthors(builders).withTrashed(books).toSql(), QueryBuildError);

            expect(refusal.message).toContain("withTrashed() names 'books', which this statement does not read as a soft-delete source");
        });

        test("naming a table without the option is refused at the call", () => {
            const refusal = FailureCapture.thrown(() => mergeFromAuthors(builders).withTrashed(archive), QueryBuildError);

            expect(refusal.message).toContain("withTrashed() names 'archive', whose table() declares no softDeletes option");
        });

        test("survives the arms added after it, as it survives those added before", () => {
            const optOutFirst = builders.merge(archive).using(authors, archive.id.eq(authors.id)).withTrashed()
                .whenMatched(archive.email.eq("x")).thenUpdate({ email: authors.name })
                .whenMatched().thenDelete();
            const optOutLast = builders.merge(archive).using(authors, archive.id.eq(authors.id))
                .whenMatched(archive.email.eq("x")).thenUpdate({ email: authors.name })
                .whenMatched().thenDelete()
                .withTrashed();
            const expectedText =
                "merge into \"archive\" using \"authors\" on \"archive\".\"id\" = \"authors\".\"id\" " +
                "when matched and \"archive\".\"email\" = $1 then update set \"email\" = \"authors\".\"name\" when matched then delete";

            expect(optOutFirst.toSql().text).toBe(expectedText);
            expect(optOutLast.toSql().text).toBe(expectedText);
        });
    });

    test("onlyTrashed() is refused at the call, naming the named query that would keep only the retired rows", () => {
        const refusal = FailureCapture.thrown(() => builders.merge(archive).using(authors, archive.id.eq(authors.id)).onlyTrashed(), QueryBuildError);

        expect(refusal.message).toContain("onlyTrashed() cannot apply to a merge");
        expect(refusal.message).toContain("from(table).onlyTrashed().as(name)");
    });

    test("a filtered named query is accepted as the source, its own builder holding the filter", () => {
        const liveAuthors = builders.from(authors).select(authors.id, authors.name).as("live_authors");
        const merge = builders.merge(archive).using(liveAuthors, archive.id.eq(liveAuthors.id)).whenMatched().thenDelete();

        expect(merge.toSql().text).toBe(
            "merge into \"archive\" using (select \"authors\".\"id\" as \"id\", \"authors\".\"name\" as \"name\" from \"authors\" " +
            "where \"authors\".\"deleted_at\" is null) as \"live_authors\" on \"archive\".\"id\" = \"live_authors\".\"id\" when matched then delete"
        );
    });

    test("a soft-delete table as the merge's target is accepted and never filtered", () => {
        const merge = builders.merge(books).using(archive, books.id.eq(archive.id)).whenMatched().thenDelete();

        expect(merge.toSql().text).toBe("merge into \"books\" using \"archive\" on \"books\".\"id\" = \"archive\".\"id\" when matched then delete");
    });
});
