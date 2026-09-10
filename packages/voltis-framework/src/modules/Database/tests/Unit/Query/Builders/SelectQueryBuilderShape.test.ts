import { describe, expect, test } from "bun:test";

import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { archive, teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { count } from "@voltis/modules/Database/Query/Helpers/count";
import type { FromState } from "@voltis/modules/Database/Query/Builders/Types/SelectQueryTransitions";
import type { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";

/**
 * A builder is IMMUTABLE: every method returns a new builder over a new
 * node, so a base query handed to two callers cannot be changed by
 * either. This file drives the shape and the guards; the SQL those
 * nodes emit belongs to the grammar suite, and what the terminals do
 * with a target belongs beside them.
 */

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

/** A select over the shared archive table — the shape every immutability row receives. */
function archiveSelect(): SelectQueryBuilder<FromState<typeof archive>>
{
    return builders.from(archive);
}

type ArchiveSelect = ReturnType<typeof archiveSelect>;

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

describe("SelectQueryBuilder — shape", () => {
    describe("immutability", () => {
        test.each([
            ["where", (base: ArchiveSelect): unknown => base.where(archive.email.eq("a"))],
            ["orderBy", (base: ArchiveSelect): unknown => base.orderBy(archive.id.asc())],
            ["limit", (base: ArchiveSelect): unknown => base.limit(1)],
            ["offset", (base: ArchiveSelect): unknown => base.offset(1)],
            ["select", (base: ArchiveSelect): unknown => base.select(archive.email)],
            ["addSelect", (base: ArchiveSelect): unknown => base.addSelect(archive.email)],
            ["distinct", (base: ArchiveSelect): unknown => base.distinct()],
            ["groupBy", (base: ArchiveSelect): unknown => base.groupBy(archive.plan)],
            ["having", (base: ArchiveSelect): unknown => base.having(count().gt(1))],
            ["innerJoin", (base: ArchiveSelect): unknown => base.innerJoin(teams, archive.teamId.eq(teams.id as never))],
            ["lockForUpdate", (base: ArchiveSelect): unknown => base.lockForUpdate()],
            ["reorder", (base: ArchiveSelect): unknown => base.reorder(archive.id.desc())],
            ["inRandomOrder", (base: ArchiveSelect): unknown => base.inRandomOrder()],
            ["latest", (base: ArchiveSelect): unknown => base.latest()],
        ])("%s returns a NEW builder and leaves the base's node untouched", (_label, apply) => {
            const base = archiveSelect();
            const before = structuredClone(base.node);

            const derived = apply(base);

            expect(derived).not.toBe(base);
            expect(base.node).toEqual(before);
        });

        test("tap() returns the SAME builder — it is a side effect, not a transform", () => {
            const base = builders.from(archive);
            let observed: unknown = null;

            const returned = base.tap((query) => {
                observed = query;
            });

            expect(returned).toBe(base);
            expect(observed).toBe(base);
        });

        test("pipe() hands the builder to its transform and returns what that returns", () => {
            const base = builders.from(archive);
            const piped = base.pipe((query) => query.where(archive.email.eq("a")));

            expect(piped).not.toBe(base);
            expect(piped.node).not.toEqual(base.node);
        });
    });

    describe("when() and unless() take a BOOLEAN", () => {
        test("when(true) applies the callback and when(false) does not", () => {
            const applied = builders.from(archive).when(true, (query) => query.where(archive.email.eq("a")));
            const skipped = builders.from(archive).when(false, (query) => query.where(archive.email.eq("a")));

            expect(applied.node).not.toEqual(builders.from(archive).node);
            expect(skipped.node).toEqual(builders.from(archive).node);
        });

        test("unless() is the mirror", () => {
            const applied = builders.from(archive).unless(false, (query) => query.where(archive.email.eq("a")));

            expect(applied.node).not.toEqual(builders.from(archive).node);
        });

        test.each([
            ["a number", 0],
            ["an empty string", ""],
            ["null", null],
            ["undefined", undefined],
        ])("Regression: %s is REFUSED rather than read as a truthiness test", (_label, condition) => {
            // Reading these as truthy would silently apply a filter for
            // `false` and skip it for `0` — wrong rows, no diagnostic.
            const error = captureQueryBuildError(() =>
                builders.from(archive).when(condition as never, (query) => query.where(archive.email.eq("a")))
            );

            expect(error.message).toContain("when() takes a boolean — received");
            expect(error.message).toContain("test a value's presence with whenPresent() / whenAbsent()");
        });
    });

    describe("whenPresent() and whenAbsent() test PRESENCE", () => {
        test.each([
            ["a string", "ada"],
            ["zero", 0],
            ["an empty string", ""],
            ["false", false],
        ])("whenPresent applies for %s — present is not the same as truthy", (_label, value) => {
            const applied = builders.from(archive).whenPresent(value, (query) => query.where(archive.email.eq("a")));

            expect(applied.node).not.toEqual(builders.from(archive).node);
        });

        test.each([
            ["null", null],
            ["undefined", undefined],
        ])("whenPresent skips for %s", (_label, value) => {
            const skipped = builders.from(archive).whenPresent(value, (query) => query.where(archive.email.eq("a")));

            expect(skipped.node).toEqual(builders.from(archive).node);
        });

        test("whenPresent narrows the value for the callback, which is what a boolean condition cannot do", () => {
            let received: unknown = null;

            builders.from(archive).whenPresent<string>("ada", (query, value) => {
                received = value;

                return query;
            });

            expect(received).toBe("ada");
        });

        test("whenAbsent is the mirror — it applies only when the value is null or undefined", () => {
            const applied = builders.from(archive).whenAbsent(null, (query) => query.where(archive.email.eq("a")));
            const skipped = builders.from(archive).whenAbsent(0, (query) => query.where(archive.email.eq("a")));

            expect(applied.node).not.toEqual(builders.from(archive).node);
            expect(skipped.node).toEqual(builders.from(archive).node);
        });
    });

    describe("clauses", () => {
        test("where() conjoins rather than replacing", () => {
            const twice = builders.from(archive).where(archive.email.eq("a")).where(archive.plan.eq("pro"));
            const node = twice.node as { readonly where: { readonly kind: string; readonly operands: readonly unknown[] } };

            expect(node.where.kind).toBe("logical");
            expect(node.where.operands).toHaveLength(2);
        });

        test("orderBy() appends while reorder() replaces", () => {
            const appended = builders.from(archive).orderBy(archive.id.asc()).orderBy(archive.email.asc());
            const replaced = builders.from(archive).orderBy(archive.id.asc()).reorder(archive.email.asc());

            expect((appended.node as { readonly orderBy: readonly unknown[] }).orderBy).toHaveLength(2);
            expect((replaced.node as { readonly orderBy: readonly unknown[] }).orderBy).toHaveLength(1);
        });

        test("latest() and oldest() infer the createdAt column and order by it", () => {
            const latest = builders.from(archive).latest().node as { readonly orderBy: readonly { readonly direction: string }[] };
            const oldest = builders.from(archive).oldest().node as { readonly orderBy: readonly { readonly direction: string }[] };

            expect(latest.orderBy[0].direction).toBe("desc");
            expect(oldest.orderBy[0].direction).toBe("asc");
        });

        test("latest() on a table with no createdAt is refused, naming what it looked for", () => {
            expect(captureQueryBuildError(() => builders.from(teams).latest()).message).toContain("createdAt");
        });

        test("distinctOn() with no expression is refused", () => {
            expect(captureQueryBuildError(() => builders.from(archive).distinctOn()).message).toContain("distinctOn()");
        });

        test.each([
            ["a negative count", -1],
            ["a fraction", 1.5],
            ["NaN", Number.NaN],
            ["a count past the safe-integer ceiling", 2 ** 53],
        ])("limit() of %s is refused by the option domain", (_label, value) => {
            const error = captureQueryBuildError(() => builders.from(archive).limit(value));

            expect(error.message).toContain("limit takes a non-negative safe integer — received");
        });

        test("limit(0) is legal — it asks for no rows, which is a real question", () => {
            expect(() => builders.from(archive).limit(0)).not.toThrow();
        });
    });

    describe("the encrypted dedupe matrix", () => {
        test.each([
            ["distinct", "de-duplicate", (): unknown => (builders.from(users).select(users.journal) as never as { distinct(): unknown }).distinct()],
            ["distinctOn", "de-duplicate", (): unknown => builders.from(users).distinctOn(users.journal as never)],
            ["groupBy", "group", (): unknown => builders.from(users).groupBy(users.journal as never)],
        ])("%s over an encrypted column is refused — every token differs, so nothing would collapse", (verb, _hint, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain(`${verb}() cannot use`);
            expect(error.message).toContain("ciphertext is randomised per encryption");
        });

        test.each([
            ["union", (): unknown => (builders.from(users).select(users.journal) as never as { union(other: unknown): unknown }).union(builders.from(users).select(users.journal))],
            ["intersect", (): unknown => (builders.from(users).select(users.journal) as never as { intersect(other: unknown): unknown }).intersect(builders.from(users).select(users.journal))],
            ["except", (): unknown => (builders.from(users).select(users.journal) as never as { except(other: unknown): unknown }).except(builders.from(users).select(users.journal))],
        ])("%s over an encrypted projection is refused, pointing at the non-deduping twin", (verb, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain(`${verb}() cannot use`);
            expect(error.message).toContain(`${verb}All()`);
        });

        test.each([
            ["unionAll", (): unknown => (builders.from(users).select(users.journal) as never as { unionAll(other: unknown): unknown }).unionAll(builders.from(users).select(users.journal))],
            ["intersectAll", (): unknown => (builders.from(users).select(users.journal) as never as { intersectAll(other: unknown): unknown }).intersectAll(builders.from(users).select(users.journal))],
            ["exceptAll", (): unknown => (builders.from(users).select(users.journal) as never as { exceptAll(other: unknown): unknown }).exceptAll(builders.from(users).select(users.journal))],
        ])("%s is allowed — it de-duplicates nothing, so ciphertext costs it nothing", (_label, work) => {
            expect(work).not.toThrow();
        });

        test("a plaintext projection passes every one of those guards", () => {
            expect(() => builders.from(archive).select(archive.email).distinct()).not.toThrow();
        });
    });

    describe("locks", () => {
        test("noWait and skipLocked cannot combine — the server has no such mode", () => {
            // The options type already rules the pair out; the runtime
            // guard is the doubled half, for a caller that got past it.
            const locking = builders.from(archive) as never as { lockForUpdate(options: unknown): unknown };

            expect(captureQueryBuildError(() => locking.lockForUpdate({ noWait: true, skipLocked: true })).message)
                .toContain("noWait");
        });

        test("a lock is recorded on the node rather than refused at the builder — the connection decides", () => {
            expect(() => builders.from(archive).lockForUpdate()).not.toThrow();
        });
    });

    describe("joins and free aliases", () => {
        test("a join adds its source, and the builder's free aliases stay empty for declared tables", () => {
            const joined = builders.from(archive).innerJoin(teams, archive.teamId.eq(teams.id as never));

            expect((joined.node as { readonly joins: readonly unknown[] }).joins).toHaveLength(1);
            expect(joined.freeAliases).toEqual([]);
        });

        test("a cross join carries no on condition", () => {
            const crossed = builders.from(archive).crossJoin(teams).node as { readonly joins: readonly { readonly on: unknown }[] };

            expect(crossed.joins[0].on).toBeNull();
        });
    });

    describe("naming", () => {
        test("as() produces a named query keyed by its alias", () => {
            const named = builders.from(archive).select(archive.email).as("recent");

            expect(named.$alias ?? (named as unknown as { readonly $name: string }).$name).toBe("recent");
        });

        test("single() over a two-item projection is refused — a scalar subquery has one column", () => {
            const twoItems = builders.from(archive).select(archive.email, archive.plan) as never as { single(): unknown };

            expect(captureQueryBuildError(() => twoItems.single()).message).toContain("single()");
        });
    });
});
