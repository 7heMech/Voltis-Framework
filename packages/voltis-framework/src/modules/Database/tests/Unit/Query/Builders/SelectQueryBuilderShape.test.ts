import { describe, expect, test } from "bun:test";

import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { archive, teams, users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { count } from "#voltis/modules/Database/Query/Helpers/count";
import type { FromState } from "#voltis/modules/Database/Query/Builders/Types/SelectQueryTransitions";
import type { SelectQueryBuilder } from "#voltis/modules/Database/Query/Builders/SelectQueryBuilder";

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

/** A compound loosened to every clause method, so each refusal is reached through the method that names it. */
type CompoundSelect = {
    where(condition: unknown): unknown;
    groupBy(expression: unknown): unknown;
    having(condition: unknown): unknown;
    distinct(): unknown;
    distinctOn(expression: unknown): unknown;
    window(name: string, spec: unknown): unknown;
    select(item: unknown): unknown;
    innerJoin(source: unknown, on: unknown): unknown;
    lockForUpdate(): unknown;
    value(expression: unknown): Promise<unknown>;
    pluck(expression: unknown): Promise<unknown>;
};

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

        test.each([
            ["a bare column", (): unknown => builders.from(archive).orderBy(archive.id as never),
                "orderBy() takes ordering expressions — received the column 'archive.id' with no direction; call .asc() or .desc() on it"],
            ["a derived expression", (): unknown => builders.from(archive).orderBy(archive.id.plus(1) as never),
                "orderBy() takes ordering expressions — received an expression with no direction; call .asc() or .desc() on it"],
            ["a value", (): unknown => builders.from(archive).orderBy("id" as never),
                "orderBy() takes ordering expressions — received a string; order by a column or expression with .asc() or .desc() called on it"],
            ["a bare column through reorder()", (): unknown => builders.from(archive).orderBy(archive.id.asc()).reorder(archive.email as never),
                "reorder() takes ordering expressions — received the column 'archive.email' with no direction; call .asc() or .desc() on it"],
        ])("Regression: %s given to the ordering verbs by a JavaScript caller is refused at the call as QueryBuildError naming what arrived, never as a TypeError from the grammar", (_label, work, message) => {
            expect(captureQueryBuildError(work).message).toBe(`The query cannot be built: ${message}`);
        });

        test("latest() and oldest() infer the createdAt column and order by it", () => {
            const latest = builders.from(archive).latest().node as { readonly orderBy: readonly { readonly direction: string }[] };
            const oldest = builders.from(archive).oldest().node as { readonly orderBy: readonly { readonly direction: string }[] };

            expect(latest.orderBy[0].direction).toBe("desc");
            expect(oldest.orderBy[0].direction).toBe("asc");
        });

        test("latest() on a table with no createdAt is refused, naming what it looked for", () => {
            expect(captureQueryBuildError(() => builders.from(teams).latest()).message)
                .toContain("latest() needs a column — the first source declares no createdAt property to infer one from");
        });

        test("window() records a named window on the node, for a window call to reference by name", () => {
            const node = builders.from(archive).window("w", { orderBy: [archive.id.asc()] }).node as { readonly windows: readonly { readonly name: string }[] };

            expect(node.windows.map((window) => window.name)).toEqual(["w"]);
        });

        test.each([
            ["an empty name", ""],
            ["a name holding NUL", "w\x00"],
        ])("window() with %s is refused", (_label, name) => {
            expect(captureQueryBuildError(() => builders.from(archive).window(name, { orderBy: [archive.id.asc()] })).message)
                .toContain("a window name must be a non-empty name without NUL characters");
        });

        test("declaring the same window name twice is refused, naming it", () => {
            const declared = builders.from(archive).window("w", { orderBy: [archive.id.asc()] });

            expect(captureQueryBuildError(() => declared.window("w", { orderBy: [archive.id.desc()] })).message)
                .toContain("the query already declares a window called 'w'");
        });

        test("window() takes a specification — a window NAME in its place is refused, since a name only refers", () => {
            expect(captureQueryBuildError(() => builders.from(archive).window("w", "other" as never)).message)
                .toContain("window() takes a window specification, not a window name");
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

    describe("the encrypted equality matrix", () => {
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
            ["union", "use unionAll()", (): unknown => (builders.from(users).select(users.journal) as never as { union(other: unknown): unknown }).union(builders.from(users).select(users.journal))],
            ["intersect", "cannot reliably retain matching plaintexts", (): unknown => (builders.from(users).select(users.journal) as never as { intersect(other: unknown): unknown }).intersect(builders.from(users).select(users.journal))],
            ["intersectAll", "cannot reliably retain matching plaintexts", (): unknown => (builders.from(users).select(users.journal) as never as { intersectAll(other: unknown): unknown }).intersectAll(builders.from(users).select(users.journal))],
            ["except", "cannot reliably exclude matching plaintexts", (): unknown => (builders.from(users).select(users.journal) as never as { except(other: unknown): unknown }).except(builders.from(users).select(users.journal))],
            ["exceptAll", "cannot reliably exclude matching plaintexts", (): unknown => (builders.from(users).select(users.journal) as never as { exceptAll(other: unknown): unknown }).exceptAll(builders.from(users).select(users.journal))],
        ])("%s over an encrypted projection is refused because independently encrypted equals do not compare equal", (verb, consequence, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain(`${verb}() cannot use`);
            expect(error.message).toContain(consequence);
        });

        test("unionAll() is allowed — it concatenates rows without comparing their ciphertext", () => {
            expect(() => (builders.from(users).select(users.journal) as never as { unionAll(other: unknown): unknown })
                .unionAll(builders.from(users).select(users.journal))).not.toThrow();
        });

        test("exceptAll() checks the RIGHT projection too — either side can carry independently encrypted values", () => {
            const plaintext = builders.from(users).select(users.name);
            const encrypted = builders.from(teams).select(teams.journal);
            const operation = plaintext as never as { exceptAll(other: unknown): unknown };
            const error = captureQueryBuildError(() => operation.exceptAll(encrypted));

            expect(error.message).toContain("exceptAll() cannot use the encrypted column 'journal'");
        });

        test("exceptAll() over plaintext remains valid", () => {
            expect(() => builders.from(users).select(users.name).exceptAll(builders.from(users).select(users.name))).not.toThrow();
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

            expect(captureQueryBuildError(() => twoItems.single()).message)
                .toContain("single() needs exactly one selected column — the query selects 2");
        });

        test("as() over a JOINED query with nothing selected is refused — a nested shape has no flat row to name", () => {
            const joined = builders.from(archive).innerJoin(teams, archive.teamId.eq(teams.id as never)) as never as { as(name: string): unknown };

            expect(captureQueryBuildError(() => joined.as("j")).message)
                .toContain("a joined query with nothing selected has a nested shape and no flat row — select the columns it should expose");
        });
    });

    describe("what select() takes", () => {
        test("an item that is not a column, an aliased expression, a free function, a table or a column set is refused, naming the verb", () => {
            const select = builders.from(archive) as never as { select(...items: readonly unknown[]): unknown };

            expect(captureQueryBuildError(() => select.select(42)).message)
                .toContain("select() takes column references, aliased expressions, free functions, table references and column sets");
        });

        test("an expression with no key of its own needs an alias — a comparison carries none", () => {
            const select = builders.from(archive) as never as { select(...items: readonly unknown[]): unknown };

            expect(captureQueryBuildError(() => select.select(archive.id.eq(1))).message)
                .toContain("a select() item needs an output key — give the expression an alias with .as(name); columns and free functions carry their own");
        });
    });

    describe("a set operation takes only ordering, limit and offset", () => {
        test.each([
            ["value()", (compound: CompoundSelect): Promise<unknown> => compound.value(archive.id)],
            ["pluck()", (compound: CompoundSelect): Promise<unknown> => compound.pluck(archive.id)],
        ])("Regression: %s on a compound is refused naming ITSELF — pluck() used to be refused under value()'s name", async (verb, apply) => {
            const compound = builders.from(archive).select(archive.id).union(builders.from(teams).select(teams.id)) as never as CompoundSelect;

            await expect(apply(compound)).rejects.toThrow(
                `${verb} applies to a select — a set operation takes only ordering, limit and offset; apply it to a side before combining`
            );
        });

        test.each([
            ["where()", (compound: CompoundSelect): unknown => compound.where(archive.id.eq(1))],
            ["groupBy()", (compound: CompoundSelect): unknown => compound.groupBy(archive.id)],
            ["having()", (compound: CompoundSelect): unknown => compound.having(count().gt(1))],
            ["distinct()", (compound: CompoundSelect): unknown => compound.distinct()],
            ["distinctOn()", (compound: CompoundSelect): unknown => compound.distinctOn(archive.id)],
            ["window()", (compound: CompoundSelect): unknown => compound.window("w", { orderBy: [archive.id.asc()] })],
            ["select()", (compound: CompoundSelect): unknown => compound.select(archive.id)],
            ["a join", (compound: CompoundSelect): unknown => compound.innerJoin(teams, archive.teamId.eq(teams.id))],
            ["a row lock", (compound: CompoundSelect): unknown => compound.lockForUpdate()],
        ])("%s on a compound is refused, pointing at the sides", (clause, apply) => {
            const compound = builders.from(archive).select(archive.id).union(builders.from(teams).select(teams.id)) as never as CompoundSelect;
            const error = captureQueryBuildError(() => apply(compound));

            expect(error.message).toContain(`${clause} applies to a select — a set operation takes only ordering, limit and offset; apply it to a side before combining`);
        });

        test("ordering, limit and offset DO apply to the compound", () => {
            const compound = builders.from(archive).select(archive.id).union(builders.from(teams).select(teams.id));

            expect(() => compound.orderBy(archive.id.asc()).limit(1).offset(1)).not.toThrow();
        });
    });
});
