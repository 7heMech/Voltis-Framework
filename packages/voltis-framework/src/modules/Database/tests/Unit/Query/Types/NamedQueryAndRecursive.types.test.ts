import { describe, expect, test } from "bun:test";

import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { archive, teams } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { count } from "@voltis/modules/Database/Query/Helpers/count";

/**
 * A named query is a SOURCE once declared, so the columns it exposes
 * are the ones a later query may select — under their output keys,
 * carrying the families their expressions had. That carry is what lets
 * a query over a CTE keep comparing an enum as an enum.
 *
 * The teeth are in `bun run typecheck`.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

const recent = builders.from(archive).select(archive.email, archive.plan).as("recent");

type _NamedQueryShape = [
    // The named query's own name is a literal, not a widened string.
    Expect<Equal<typeof recent.$alias, "recent">>,

    // A declared query leaves nothing free for an outer query to resolve.
    Expect<Equal<typeof recent.$free, never>>,
];

/** Never called: declared so the compiler checks each directive is still an error. */
function namedQueryNegatives(): void
{
    // @ts-expect-error — the CTE exposes its OUTPUT keys, not the base table's columns.
    builders.with(recent).from(recent).select(archive.createdAt).get();

    // @ts-expect-error — a name is required.
    builders.from(archive).select(archive.email).as();

    // @ts-expect-error — a nested row shape cannot be named; the CTE needs flat columns.
    builders.from(archive).innerJoin(teams, archive.teamId.eq(teams.id as never)).as("joined");
}

/** Never called: the shapes a caller SHOULD be able to write. */
function namedQueryPositives(): void
{
    // A query over the CTE selects by its output keys.
    builders.with(recent).from(recent).select(recent.email).get();

    // The family carries: `plan` is still the enum's literal union.
    builders.with(recent).from(recent).where(recent.plan.eq("pro")).get();

    // A data-modifying named query stands in the clause.
    const inserted = builders.insert(teams).values({ name: "a" }).returning().as("ins");

    builders.with(inserted).from(archive).get();

    // An aggregate needs a name, and the CTE exposes it under that name.
    const totals = builders.from(archive).select(archive.plan, count().as("total")).groupBy(archive.plan).as("totals");

    builders.with(totals).from(totals).select(totals.total).get();
}

describe("named queries", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        const namedQueryShape: _NamedQueryShape = [true, true];

        expect(namedQueryShape).not.toContain(false);
        expect(typeof namedQueryNegatives).toBe("function");
        expect(typeof namedQueryPositives).toBe("function");
    });
});
