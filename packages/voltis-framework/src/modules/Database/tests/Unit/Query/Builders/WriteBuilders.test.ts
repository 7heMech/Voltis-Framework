import { describe, expect, test } from "bun:test";

import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { RecordNotFoundError } from "#voltis/modules/Database/Errors/RecordNotFoundError";
import { RecordingQueryTarget, driverResult, positionalRow } from "#voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { UnrestrictedWriteError } from "#voltis/modules/Database/Errors/UnrestrictedWriteError";
import { archive, articles, posts, teams, users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { mergeAction } from "#voltis/modules/Database/Query/Helpers/mergeAction";
import type { MergeQueryBuilder } from "#voltis/modules/Database/Query/Builders/MergeQueryBuilder";

/**
 * The update, delete, merge, truncate and returning builders. The
 * unrestricted-write guard is the one that matters most: it fires on
 * EXECUTION, never on inspection, so a developer can always look at
 * the statement a mistake would have run.
 */

function harness(): { readonly target: RecordingQueryTarget; readonly builders: QueryBuilderFactory }
{
    const target = new RecordingQueryTarget();

    target.scriptDefaultResult(driverResult([], [], 1));

    return { target, builders: new QueryBuilderFactory(buildQueryBuilderDependencies(target)) };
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

async function captureRejection(work: () => Promise<unknown>): Promise<Error>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        return thrown as Error;
    }

    throw new Error("expected the call to reject, but it resolved");
}

/** A merge into `articles` with its `using` step in place, so each arm case states only the arm. */
function mergeIntoArticles(builders: QueryBuilderFactory): MergeQueryBuilder<typeof articles, typeof posts>
{
    return builders.merge(articles).using(posts, articles.id.eq(posts.id as never));
}

describe("UpdateQueryBuilder", () => {
    describe("set()", () => {
        test("assigns values and expressions alike", () => {
            const { builders } = harness();

            expect(builders.update(teams).set({ name: "x" }).where(teams.id.eq(1)).toSql().parameters).toEqual(["x", 1]);
        });

        test("null assigns SQL NULL — a write means the column becomes null", () => {
            const { builders } = harness();

            expect(builders.update(users).set({ name: null }).where(users.id.eq(1)).toSql().parameters).toEqual([null, 1]);
        });

        test("assigning the same column twice is refused, naming it", () => {
            const { builders } = harness();

            expect(captureQueryBuildError(() => builders.update(teams).set({ name: "a" }).set({ name: "b" } as never)).message)
                .toContain("the update already sets 'name'");
        });

        test("a column the target does not declare is refused by the table", () => {
            const { builders } = harness();

            expect(captureQueryBuildError(() => builders.update(teams).set({ nope: 1 } as never)).message)
                .toContain("declares no column 'nope'");
        });

        test("an empty set is refused rather than emitting an update that changes nothing", () => {
            const { builders } = harness();

            expect(captureQueryBuildError(() => builders.update(teams).set({})).message)
                .toContain("set() needs at least one column");
        });
    });

    describe("increment() and decrement()", () => {
        test("increment() reads the column and adds to it", () => {
            const { builders } = harness();

            expect(builders.update(users).increment(users.loginCount, 1).where(users.id.eq(1)).toSql().text)
                .toContain("set \"login_count\" = \"users\".\"login_count\" + $1");
        });

        test("decrement() binds the NEGATIVE amount and adds it — one emitter serves both directions", () => {
            const { builders } = harness();
            const compiled = builders.update(users).decrement(users.loginCount, 2).where(users.id.eq(1)).toSql();

            expect(compiled.text).toContain("set \"login_count\" = \"users\".\"login_count\" + $1");
            expect(compiled.parameters).toEqual([-2, 1]);
        });

        test("both default to one, so the bare calls read as the shorthand they are", () => {
            const { builders } = harness();

            expect(builders.update(users).increment(users.loginCount).where(users.id.eq(1)).toSql().parameters).toEqual([1, 1]);
            expect(builders.update(users).decrement(users.loginCount).where(users.id.eq(1)).toSql().parameters).toEqual([-1, 1]);
        });

        test.each([
            ["NaN", Number.NaN],
            ["Infinity", Number.POSITIVE_INFINITY],
        ])("an amount of %s is refused — the server would take it as a value, not a mistake", (_label, amount) => {
            const { builders } = harness();

            expect(captureQueryBuildError(() => builders.update(users).increment(users.loginCount, amount)).message)
                .toContain("increment() takes a finite amount — received");
        });

        test("a non-numeric column is refused, naming it", () => {
            const { builders } = harness();

            expect(captureQueryBuildError(() => builders.update(users).increment(users.email as never, 1)).message)
                .toContain("increment() takes a numeric column — 'email' is not one");
        });
    });

    describe("the unrestricted-write guard", () => {
        test.each([
            ["execute()", async (builders: QueryBuilderFactory): Promise<unknown> => builders.update(teams).set({ name: "x" }).execute()],
            ["returning().get()", async (builders: QueryBuilderFactory): Promise<unknown> => builders.update(teams).set({ name: "x" }).returning().get()],
            ["returning().first()", async (builders: QueryBuilderFactory): Promise<unknown> => builders.update(teams).set({ name: "x" }).returning().first()],
            ["returning(id).value()", async (builders: QueryBuilderFactory): Promise<unknown> => builders.update(teams).set({ name: "x" }).returning(teams.id).value()],
            ["returning(id).pluck()", async (builders: QueryBuilderFactory): Promise<unknown> => builders.update(teams).set({ name: "x" }).returning(teams.id).pluck()],
        ])("a where-less update refuses at %s, naming the verb and the table", async (_label, work) => {
            const { target, builders } = harness();
            const error = await captureRejection(() => work(builders));

            expect(error).toBeInstanceOf(UnrestrictedWriteError);
            expect(error.message).toContain("Refusing to update every row of 'teams'");
            expect(target.executedStatements).toHaveLength(0);
        });

        test.each([
            ["toSql", (builders: QueryBuilderFactory): unknown => builders.update(teams).set({ name: "x" }).toSql()],
            ["toDebugSql", (builders: QueryBuilderFactory): unknown => builders.update(teams).set({ name: "x" }).toDebugSql()],
            ["dump", (builders: QueryBuilderFactory): unknown => builders.update(teams).set({ name: "x" }).dump(() => undefined)],
            ["dumpDebugSql", (builders: QueryBuilderFactory): unknown => builders.update(teams).set({ name: "x" }).dumpDebugSql(() => undefined)],
        ])("INSPECTION never trips it — %s still answers, so the mistake can be read", (_label, work) => {
            const { builders } = harness();

            expect(() => work(builders)).not.toThrow();
        });

        test("allowUnrestricted() states the intent and lets it run", async () => {
            const { target, builders } = harness();

            await builders.update(teams).set({ name: "x" }).allowUnrestricted().execute();

            expect(target.executedStatements).toHaveLength(1);
        });

        test("a where clause satisfies it without any opt-in", async () => {
            const { target, builders } = harness();

            await builders.update(teams).set({ name: "x" }).where(teams.id.eq(1)).execute();

            expect(target.executedStatements).toHaveLength(1);
        });
    });

    describe("the conditional and functional methods", () => {
        test.each([
            ["when", (builders: QueryBuilderFactory): unknown => builders.update(teams).set({ name: "x" }).when(true, (query) => query.where(teams.id.eq(1)))],
            ["unless", (builders: QueryBuilderFactory): unknown => builders.update(teams).set({ name: "x" }).unless(false, (query) => query.where(teams.id.eq(1)))],
            ["whenPresent", (builders: QueryBuilderFactory): unknown => builders.update(teams).set({ name: "x" }).whenPresent(1, (query) => query.where(teams.id.eq(1)))],
            ["whenAbsent", (builders: QueryBuilderFactory): unknown => builders.update(teams).set({ name: "x" }).whenAbsent(null, (query) => query.where(teams.id.eq(1)))],
            ["pipe", (builders: QueryBuilderFactory): unknown => builders.update(teams).set({ name: "x" }).pipe((query) => query.where(teams.id.eq(1)))],
        ])("%s reaches the update builder too, so the shape is the same as the select's", (_label, work) => {
            const { builders } = harness();

            expect((work(builders) as { toSql(): { readonly text: string } }).toSql().text).toContain("where");
        });

        test("when(false), unless(true), whenPresent(null) and whenAbsent(value) each leave the update untouched", () => {
            const { builders } = harness();
            const base = builders.update(teams).set({ name: "x" });

            expect(base.when(false, (query) => query.where(teams.id.eq(1))).node).toEqual(base.node);
            expect(base.unless(true, (query) => query.where(teams.id.eq(1))).node).toEqual(base.node);
            expect(base.whenPresent(null, (query) => query.where(teams.id.eq(1))).node).toEqual(base.node);
            expect(base.whenAbsent(1, (query) => query.where(teams.id.eq(1))).node).toEqual(base.node);
        });

        test("when() refuses a non-boolean here as well", () => {
            const { builders } = harness();

            expect(captureQueryBuildError(() => builders.update(teams).set({ name: "x" }).when(0 as never, (query) => query)).message)
                .toContain("when() takes a boolean — received");
        });

        test("tap() hands over the same builder", () => {
            const { builders } = harness();
            const base = builders.update(teams).set({ name: "x" });

            expect(base.tap(() => undefined)).toBe(base);
        });
    });
});

describe("DeleteQueryBuilder", () => {
    test("using() names the other source and where() joins to it", () => {
        const { builders } = harness();

        expect(builders.delete(teams).using(archive).where(teams.id.eq(archive.id as never)).toSql().text)
            .toBe("delete from \"teams\" using \"archive\" where \"teams\".\"id\" = \"archive\".\"id\"");
    });

    test("a where-less delete refuses at execution, naming the verb", async () => {
        const { builders } = harness();
        const error = await captureRejection(() => builders.delete(teams).execute());

        expect(error).toBeInstanceOf(UnrestrictedWriteError);
        expect(error.message).toContain("Refusing to delete every row of 'teams'");
    });

    test("the same six conditional methods reach it", () => {
        const { builders } = harness();

        expect(builders.delete(teams).whenPresent(1, (query) => query.where(teams.id.eq(1))).toSql().text).toContain("where");
    });

    test("execute() declares the write side", async () => {
        const { target, builders } = harness();

        await builders.delete(teams).where(teams.id.eq(1)).execute();

        expect(target.executedStatements[0].naturalSide).toBe(ConnectionSide.Write);
    });
});

describe("DeleteQueryBuilder — the conditional and functional methods", () => {
    test.each([
        ["when", (builders: QueryBuilderFactory): unknown => builders.delete(teams).when(true, (query) => query.where(teams.id.eq(1)))],
        ["unless", (builders: QueryBuilderFactory): unknown => builders.delete(teams).unless(false, (query) => query.where(teams.id.eq(1)))],
        ["whenPresent", (builders: QueryBuilderFactory): unknown => builders.delete(teams).whenPresent(1, (query, id) => query.where(teams.id.eq(id)))],
        ["whenAbsent", (builders: QueryBuilderFactory): unknown => builders.delete(teams).whenAbsent(null, (query) => query.where(teams.id.eq(1)))],
        ["pipe", (builders: QueryBuilderFactory): unknown => builders.delete(teams).pipe((query) => query.where(teams.id.eq(1)))],
    ])("%s reaches the delete builder too, so the shape is the same as the select's", (_label, work) => {
        const { builders } = harness();

        expect((work(builders) as { toSql(): { readonly text: string } }).toSql().text).toContain("where \"teams\".\"id\" = $1");
    });

    test("when(false), unless(true), whenPresent(null) and whenAbsent(value) each leave the query untouched", () => {
        const { builders } = harness();
        const untouched = builders.delete(teams).allowUnrestricted().toSql().text;

        expect(builders.delete(teams).allowUnrestricted().when(false, (query) => query.where(teams.id.eq(1))).toSql().text).toBe(untouched);
        expect(builders.delete(teams).allowUnrestricted().unless(true, (query) => query.where(teams.id.eq(1))).toSql().text).toBe(untouched);
        expect(builders.delete(teams).allowUnrestricted().whenPresent(null, (query) => query.where(teams.id.eq(1))).toSql().text).toBe(untouched);
        expect(builders.delete(teams).allowUnrestricted().whenAbsent(1, (query) => query.where(teams.id.eq(1))).toSql().text).toBe(untouched);
    });

    test("when() refuses a non-boolean here as well", () => {
        const { builders } = harness();

        expect(captureQueryBuildError(() => builders.delete(teams).when("yes" as never, (query) => query)).message)
            .toContain("when() takes a boolean — received");
    });

    test("pipe() with a using() inside widens the scope, and tap() hands over the same builder", () => {
        const { builders } = harness();
        const base = builders.delete(teams);
        const widened = base.pipe((query) => query.using(archive).where(teams.id.eq(archive.id as never)));

        expect(widened.toSql().text).toContain("delete from \"teams\" using \"archive\" where");
        expect(base.tap(() => undefined)).toBe(base);
    });
});

describe("MergeQueryBuilder", () => {
    test("an arm's action must match its arm", () => {
        const { builders } = harness();
        // Each arm's type offers only its own actions; these pin the
        // runtime half of the same refusal.
        const matchedArm = builders.merge(teams).using(archive, teams.id.eq(archive.id as never)).whenMatched() as never as { thenInsert(values: unknown): unknown };
        const notMatchedArm = builders.merge(teams).using(archive, teams.id.eq(archive.id as never)).whenNotMatched() as never as { thenUpdate(values: unknown): unknown };
        const matched = captureQueryBuildError(() => matchedArm.thenInsert({ name: "x" }));
        const notMatched = captureQueryBuildError(() => notMatchedArm.thenUpdate({ name: "x" }));

        expect(matched.message).toContain("thenInsert() is not an action of a 'when matched' arm");
        expect(notMatched.message).toContain("thenUpdate() is not an action of a 'when not matched' arm");
    });

    test("a not-matched-by-source arm deletes the target rows the source no longer carries — the third arm of a full sync", () => {
        const { builders } = harness();
        const compiled = builders.merge(teams).using(archive, teams.id.eq(archive.id as never))
            .whenMatched().thenUpdate({ name: "x" })
            .whenNotMatched().thenInsert({ name: "y" })
            .whenNotMatchedBySource().thenDelete()
            .toSql();

        expect(compiled.text).toContain("when matched then update set \"name\" = $1 when not matched then insert (\"name\") values ($2) when not matched by source then delete");
        expect(compiled.parameters).toEqual(["x", "y"]);
    });

    test("an arm's condition narrows it — `when matched and <condition>`", () => {
        const { builders } = harness();
        const compiled = builders.merge(teams).using(archive, teams.id.eq(archive.id as never))
            .whenMatched(archive.plan.eq("pro")).thenDelete()
            .toSql();

        expect(compiled.text).toContain("when matched and \"archive\".\"plan\" = $1::\"plan\" then delete");
    });

    test("thenDelete() is not an action of a not-matched arm — there is no target row to delete", () => {
        const { builders } = harness();
        const notMatchedArm = builders.merge(teams).using(archive, teams.id.eq(archive.id as never)).whenNotMatched() as never as { thenDelete(): unknown };

        expect(captureQueryBuildError(() => notMatchedArm.thenDelete()).message)
            .toContain("thenDelete() is not an action of a 'when not matched' arm");
    });

    test("thenDoNothing() is legal on either arm", () => {
        const { builders } = harness();

        expect(builders.merge(teams).using(archive, teams.id.eq(archive.id as never)).whenMatched().thenDoNothing().toSql().text)
            .toContain("when matched then do nothing");
    });

    test("a merge with no arm is refused when it COMPILES, rather than emitting a statement that does nothing", () => {
        const { builders } = harness();
        const armless = builders.merge(teams).using(archive, teams.id.eq(archive.id as never));

        expect(captureQueryBuildError(() => armless.returning().toSql()).message)
            .toContain("a merge needs at least one when arm");
    });

    test("running an armless merge refuses too, in the terms of the thing being asked for", async () => {
        const { target, builders } = harness();
        const error = await captureRejection(() => builders.merge(teams).using(archive, teams.id.eq(archive.id as never)).execute());

        expect(error.message).toContain("a merge needs at least one when arm before it can run");
        expect(target.executedStatements).toHaveLength(0);
    });

    test("mergeAction() names what the merge did, in the returning list", () => {
        const { builders } = harness();

        expect(
            builders.merge(teams).using(archive, teams.id.eq(archive.id as never))
                .whenMatched().thenUpdate({ name: "x" })
                .returning(mergeAction().as("action"))
                .toSql().text
        ).toContain("returning merge_action()");
    });
});

describe("TruncateStatement", () => {
    test("its options reach the statement", () => {
        const { builders } = harness();

        expect(builders.truncate(teams, { restartIdentity: true, cascade: true }).toSql().text)
            .toBe("truncate table \"teams\" restart identity cascade");
    });

    test("Regression: it cannot be explained — Postgres plans no truncate — and the refusal is a REJECTION a .catch() sees, not a synchronous throw from a Promise-returning method", async () => {
        const { builders } = harness();
        let synchronousThrow: unknown = null;
        let pending: Promise<unknown> | null = null;

        try
        {
            pending = builders.truncate(teams).explain();
        }
        catch (thrown)
        {
            synchronousThrow = thrown;
        }

        expect(synchronousThrow).toBeNull();
        expect(pending).toBeInstanceOf(Promise);

        const rejection = await captureRejection(() => pending as Promise<unknown>);

        expect(rejection).toBeInstanceOf(QueryBuildError);
        expect(rejection.message).toContain("a truncate cannot be explained — Postgres plans no TRUNCATE");
    });

    test("it declares the write side", async () => {
        const { target, builders } = harness();

        await builders.truncate(teams).execute();

        expect(target.executedStatements[0].naturalSide).toBe(ConnectionSide.Write);
    });
});

describe("ReturningQuery", () => {
    test("its default items are the target's OWN columns, never a star", () => {
        const { builders } = harness();

        expect(builders.insert(teams).values({ name: "a" }).returning().toSql().text)
            .toContain("returning \"teams\".\"id\" as \"c0\", \"teams\".\"name\" as \"c1\", \"teams\".\"journal\" as \"c2\"");
    });

    test("two items landing on one output key are refused, pointing at the fix", () => {
        const { builders } = harness();
        // A duplicate output key is a type error as well; this is the
        // runtime half.
        const insert = builders.insert(teams).values({ name: "a" }) as never as { returning(...items: readonly unknown[]): unknown };
        const error = captureQueryBuildError(() => insert.returning(teams.id.as("k"), teams.name.as("k")));

        expect(error.message).toContain("the returning list lands two items on the output key 'k' — alias one of them");
    });

    test("first() hands back the first returned row by its keys, and null when the write touched nothing", async () => {
        const { target, builders } = harness();

        target.scriptSequence(driverResult([positionalRow(7, "renamed"), positionalRow(9, "renamed")], ["c0", "c1"]));

        const renamed = builders.update(teams).set({ name: "renamed" }).where(teams.name.eq("old")).returning(teams.id, teams.name);
        const untouched = builders.update(teams).set({ name: "renamed" }).where(teams.name.eq("nobody")).returning(teams.id, teams.name);

        expect(await renamed.first()).toEqual({ id: 7, name: "renamed" });
        expect(await untouched.first()).toBeNull();
        expect(target.executedStatements).toHaveLength(2);
    });

    test("firstOrFail() over a returning that matched nothing rejects with RecordNotFoundError", async () => {
        const { builders } = harness();
        const error = await captureRejection(() => builders.insert(teams).values({ name: "a" }).returning().firstOrFail());

        expect(error).toBeInstanceOf(RecordNotFoundError);
        expect(error.message).toContain("expected to find a record");
    });

    test.each([
        ["value()", (query: { value(): Promise<unknown> }): Promise<unknown> => query.value()],
        ["pluck()", (query: { pluck(): Promise<unknown> }): Promise<unknown> => query.pluck()],
    ])("%s over a returning list of two columns is refused, counting them", async (_verb, terminal) => {
        const { target, builders } = harness();
        const twoColumns = builders.insert(teams).values({ name: "a" }).returning(teams.id, teams.name) as never as { value(): Promise<unknown>; pluck(): Promise<unknown> };
        const error = await captureRejection(() => terminal(twoColumns));

        expect(error).toBeInstanceOf(QueryBuildError);
        expect(error.message).toContain("value() and pluck() need exactly one returned column — the statement returns 2");
        expect(target.executedStatements).toHaveLength(0);
    });

    test("the write's own guard runs BEFORE the read terminal's", async () => {
        const { target, builders } = harness();
        const error = await captureRejection(() => builders.update(teams).set({ name: "x" }).returning().firstOrFail());

        expect(error).toBeInstanceOf(UnrestrictedWriteError);
        expect(target.executedStatements).toHaveLength(0);
    });
});

describe("WriteValueBinder — a generated column has no write key", () => {
    // `articles.id` is an identity generated always and `articles.slug`
    // a stored generation expression: neither has an insert or update
    // key, so the lens types them away and the binder refuses them for
    // a JavaScript caller. `articles.legacyNumber` is an identity
    // generated BY DEFAULT, which a write may still set. Every refused
    // call below casts the value or the column reference because the
    // type level already rules it out; the type-tier negatives are
    // pinned in the write-shape type file.
    const GENERATED_REFUSAL = "the database generates its value; omit the key and read it back with returning()";

    describe("set()", () => {
        test("an identity column generated always is refused, naming the column, the table and the way to read it back", () => {
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.update(articles).set({ id: 1 } as never));

            expect(error.message).toContain(`set() cannot set 'id' of 'articles' — ${GENERATED_REFUSAL}`);
        });

        test("a column with a generation expression is refused under its own name", () => {
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.update(articles).set({ slug: "x" } as never));

            expect(error.message).toContain(`set() cannot set 'slug' of 'articles' — ${GENERATED_REFUSAL}`);
        });

        test("an identity column generated BY DEFAULT is writable — the supplied value wins over the sequence", () => {
            const { builders } = harness();
            const update = builders.update(articles).set({ legacyNumber: 5 }).where(articles.id.eq(1));

            expect(update.node.assignments.map((assignment) => assignment.column)).toEqual(["legacy_number"]);
            expect(update.toSql().parameters).toEqual([5, 1]);
        });

        test("an undeclared property is judged BEFORE writability — the reference's own message, not the definition's", () => {
            // The `(as 'articles')` form is the table reference's; a
            // lookup that reached the definition first would omit it.
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.update(articles).set({ nope: 1 } as never));

            expect(error.message).toContain("table 'articles' (as 'articles') declares no column 'nope'");
            expect(error.message).not.toContain(GENERATED_REFUSAL);
        });

        test("undefined is judged FIRST — a generated column set to undefined keeps the undefined message", () => {
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.update(articles).set({ id: undefined } as never));

            expect(error.message).toContain("set() sets 'id' to undefined — undefined is never a value");
            expect(error.message).not.toContain(GENERATED_REFUSAL);
        });

        test.each([
            ["constructor"],
            ["__proto__"],
        ])("a row keyed '%s' is an undeclared column, never a lookup through the prototype", (propertyName) => {
            // A computed key makes an OWN property; a literal `__proto__`
            // key would set the prototype and name no column at all.
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.update(articles).set({ [propertyName]: 1 } as never));

            expect(error.message).toContain(`table 'articles' (as 'articles') declares no column '${propertyName}'`);
        });
    });

    describe("increment() and decrement()", () => {
        test("increment() over an identity column generated always is refused", () => {
            // The cast reaches the runtime refusal past `WritableColumnOfTarget`.
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.update(articles).increment(articles.id as never));

            expect(error.message).toContain(`increment() cannot set 'id' of 'articles' — ${GENERATED_REFUSAL}`);
        });

        test("decrement() over an identity column generated always is refused under its own verb", () => {
            // The cast reaches the runtime refusal past `WritableColumnOfTarget`.
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.update(articles).decrement(articles.id as never));

            expect(error.message).toContain(`decrement() cannot set 'id' of 'articles' — ${GENERATED_REFUSAL}`);
        });

        test("a generated TEXT column reports the generated refusal, not the numeric one — writability is judged before the family", () => {
            // The cast reaches the runtime refusal past `NumericColumnOfTarget`.
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.update(articles).increment(articles.slug as never));

            expect(error.message).toContain(`increment() cannot set 'slug' of 'articles' — ${GENERATED_REFUSAL}`);
            expect(error.message).not.toContain("takes a numeric column");
        });

        test("a column of another table reports the foreign refusal FIRST, even when the property is generated on the target", () => {
            // `users.id` shares its property name with the generated
            // `articles.id`, so a writability check run first would
            // report the generated refusal instead.
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.update(articles).increment(users.id as never));

            expect(error.message).toContain("increment() takes a column of 'articles' — received a column of 'users'");
            expect(error.message).not.toContain(GENERATED_REFUSAL);
        });

        test("an identity column generated BY DEFAULT can be adjusted", () => {
            const { builders } = harness();
            const update = builders.update(articles).increment(articles.legacyNumber).where(articles.id.eq(1));

            expect(update.node.assignments.map((assignment) => assignment.column)).toEqual(["legacy_number"]);
            expect(update.toSql().parameters).toEqual([1, 1]);
        });
    });

    describe("the merge arms", () => {
        test("thenUpdate() over a column with a generation expression is refused", () => {
            const { builders } = harness();
            const error = captureQueryBuildError(() => mergeIntoArticles(builders).whenMatched().thenUpdate({ slug: "x" } as never));

            expect(error.message).toContain(`thenUpdate() cannot set 'slug' of 'articles' — ${GENERATED_REFUSAL}`);
        });

        test("thenInsert() naming an identity column generated always is refused, whatever else the row carries", () => {
            const { builders } = harness();
            const error = captureQueryBuildError(() => mergeIntoArticles(builders).whenNotMatched().thenInsert({ id: 1, title: "t" } as never));

            expect(error.message).toContain(`thenInsert() cannot set 'id' of 'articles' — ${GENERATED_REFUSAL}`);
        });

        test("thenInsert() naming an identity column generated BY DEFAULT binds it beside the plain columns", () => {
            const { builders } = harness();
            const merge = mergeIntoArticles(builders).whenNotMatched().thenInsert({ legacyNumber: 7, title: "t" });
            const [arm] = merge.node.arms;

            expect(arm.action.kind).toBe("insert");
            expect(arm.action.kind === "insert" ? arm.action.columns : []).toEqual(["legacy_number", "title"]);
            expect(merge.toSql().parameters).toEqual([7, "t"]);
        });
    });

    describe("the verb in the message is the call that was made", () => {
        test.each([
            ["set()", (builders: QueryBuilderFactory): unknown => builders.update(articles).set({ id: 1 } as never)],
            ["increment()", (builders: QueryBuilderFactory): unknown => builders.update(articles).increment(articles.id as never)],
            ["decrement()", (builders: QueryBuilderFactory): unknown => builders.update(articles).decrement(articles.id as never)],
            ["thenUpdate()", (builders: QueryBuilderFactory): unknown => mergeIntoArticles(builders).whenMatched().thenUpdate({ id: 1 } as never)],
            ["thenInsert()", (builders: QueryBuilderFactory): unknown => mergeIntoArticles(builders).whenNotMatched().thenInsert({ id: 1 } as never)],
        ])("%s names itself, so the refusal points at the line that made it", (verb, work) => {
            const { builders } = harness();
            const error = captureQueryBuildError(() => work(builders));

            expect(error.message).toContain(`${verb} cannot set 'id' of 'articles' — ${GENERATED_REFUSAL}`);
        });
    });
});
