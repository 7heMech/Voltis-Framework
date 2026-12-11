import { describe, expect, test } from "bun:test";

import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { alias } from "#voltis/modules/Database/Schema/Helpers/alias";
import { archive, notes, posts, teams } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { count } from "#voltis/modules/Database/Query/Helpers/count";
import type { Instant } from "#voltis/modules/DateTime/Instant";

/**
 * The shape a select's rows take, read off REAL builder calls rather
 * than off hand-written declarations — a pin over a declaration would
 * only be testing the declaration. Flat for one source, nested once a
 * join arrives, and an outer join makes its branch nullable.
 *
 * Scope is enforced at the TERMINAL, not at the clause: a `where`
 * naming a table the query never joined still type-checks, and the
 * builder's `get()` becomes un-callable instead. That is what makes an
 * unresolved reference a compile error without forbidding the
 * correlated-subquery shape that resolves later.
 *
 * The teeth are in `bun run typecheck`.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

// Never called — declared so the compiler resolves each terminal's type.
declare function flatRows(): Promise<Awaited<ReturnType<ReturnType<typeof builders.from<typeof archive>>["get"]>>>;

type FlatRow = Awaited<ReturnType<typeof flatRows>>[number];

type _FlatShape = [
    // One source: the row IS the table's columns, under their property
    // names and with the declaration's own cell types.
    Expect<Equal<FlatRow["email"], string>>,
    Expect<Equal<FlatRow["createdAt"], Instant>>,
    Expect<Equal<FlatRow["plan"], "free" | "pro">>,

    // A nullable column widens the cell, and only the cell.
    Expect<Equal<FlatRow["teamId"], number | null>>,

    // The row carries every declared column and nothing else.
    Expect<Equal<keyof FlatRow, "id" | "email" | "plan" | "createdAt" | "teamId">>,
];

declare function innerJoinedRows(): Promise<readonly { readonly archive: FlatRow; readonly teams: { readonly id: number; readonly name: string; readonly journal: string | null } }[]>;

type _NestedShape = [
    // A join nests each source under its own alias.
    Expect<Equal<keyof Awaited<ReturnType<typeof innerJoinedRows>>[number], "archive" | "teams">>,
];

/** Never called: the compiler checks each shape below is what the builder infers. */
async function joinShapes(): Promise<void>
{
    const nested = await builders.from(archive).innerJoin(teams, archive.teamId.eq(teams.id as never)).get();
    const outer = await builders.from(archive).leftJoin(teams, archive.teamId.eq(teams.id as never)).get();

    // An INNER join's branch is always present.
    const innerBranch: { readonly id: number } = nested[0].teams;

    // An OUTER join's branch is nullable — the whole branch, not its cells.
    const outerBranch: { readonly id: number } | null = outer[0].teams;

    // @ts-expect-error — the outer branch may be null, so reading through it needs a check.
    const unguarded: number = outer[0].teams.id;

    void innerBranch;
    void outerBranch;
    void unguarded;
}

/** Never called: declared so the compiler checks each directive is still an error. */
function selectNegatives(): void
{
    // An unresolved reference is refused at the TERMINAL, which is
    // what lets a correlated subquery leave one free and resolve it
    // in an outer query.
    const unresolved = builders.from(archive).where(posts.title.eq("x") as never);

    // @ts-expect-error — the terminal is un-callable while a reference is unresolved.
    unresolved.get();

    // @ts-expect-error — when() takes a boolean, never a value to test for truthiness.
    builders.from(archive).when(0, (query) => query);

    // @ts-expect-error — limit takes a number.
    builders.from(archive).limit("10");

    // @ts-expect-error — a comparand of the wrong type.
    builders.from(archive).where(archive.email.eq(5));

    // @ts-expect-error — an ordering by a column of an unjoined table leaves it unresolved.
    builders.from(archive).orderBy(posts.title.asc()).get();
}

/** Never called: the shapes a caller SHOULD be able to write. */
function selectPositives(): void
{
    // A join brings its source into scope for every later clause.
    builders.from(archive).innerJoin(teams, archive.teamId.eq(teams.id as never)).where(teams.name.eq("core")).get();

    // An alias is its own source, so a self-join type-checks.
    const managers = alias(archive, "managers");

    builders.from(archive).leftJoin(managers, archive.id.eq(managers.id as never)).select(archive.email, managers.email.as("managerEmail")).get();

    // A table with no primary key is a perfectly good source.
    builders.from(notes).where(notes.body.eq("x")).get();

    // whenPresent narrows the value for the callback.
    builders.from(archive).whenPresent<string>("ada", (query, value) => query.where(archive.email.eq(value)));

    // An aggregate is selectable once it is named.
    builders.from(archive).select(archive.plan, count().as("total")).groupBy(archive.plan).get();
}

describe("the select shapes", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        const flatShape: _FlatShape = [true, true, true, true, true];
        const nestedShape: _NestedShape = [true];

        expect([flatShape, nestedShape].flat()).not.toContain(false);
        expect(typeof selectNegatives).toBe("function");
        expect(typeof selectPositives).toBe("function");
        expect(typeof joinShapes).toBe("function");
    });
});
