import { describe, expect, test } from "bun:test";

import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { archive, posts, teams } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { recursive } from "#voltis/modules/Database/Query/Helpers/recursive";

/**
 * `with()` and the named queries it holds. A named query is a source
 * like any other once declared, which is what lets a data-modifying
 * one stand in a `with` clause — and what makes the statement carrying
 * it write-natured.
 */

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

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

describe("WithClauseBuilder", () => {
    test("a declared member is emitted as a CTE ahead of the statement", () => {
        const query = builders.with(builders.from(archive).select(archive.email).as("recent")).from(archive);

        expect(query.toSql().text).toStartWith("with \"recent\" as (select \"archive\".\"email\" as \"email\" from \"archive\") select");
    });

    test("with() and no member is refused rather than emitting an empty clause", () => {
        expect(captureQueryBuildError(() => builders.with()).message).toContain("with() needs at least one named query");
    });

    test("two members under one name are refused, naming it", () => {
        const first = builders.from(archive).select(archive.email).as("a");
        const second = builders.from(archive).select(archive.plan).as("a");

        expect(captureQueryBuildError(() => builders.with(first, second as never)).message).toContain("with() names 'a' twice");
    });

    test("with() takes several members at once and more through a second with(), each emitted in declaration order", () => {
        const recent = builders.from(archive).select(archive.email).as("recent");
        const named = builders.from(teams).select(teams.name).as("named");
        const later = builders.from(posts).select(posts.title).as("later");

        expect(builders.with(recent, named).with(later).from(later).toSql().text)
            .toStartWith("with \"recent\" as (select \"archive\".\"email\" as \"email\" from \"archive\"), \"named\" as (select \"teams\".\"name\" as \"name\" from \"teams\"), \"later\" as (");
    });

    test.each([
        ["insert", (): { toSql(): { readonly text: string } } => builders.with(builders.from(archive).select(archive.email).as("recent")).insert(teams).values({ name: "a" })],
        ["update", (): { toSql(): { readonly text: string } } => builders.with(builders.from(archive).select(archive.email).as("recent")).update(teams).set({ name: "a" }).where(teams.id.eq(1))],
        ["delete", (): { toSql(): { readonly text: string } } => builders.with(builders.from(archive).select(archive.email).as("recent")).delete(teams).where(teams.id.eq(1))],
        ["merge", (): { toSql(): { readonly text: string } } => builders.with(builders.from(archive).select(archive.email).as("recent")).merge(teams).using(archive, teams.id.eq(archive.id as never)).whenMatched().thenDoNothing()],
    ])("every write verb carries the with clause it was opened under — %s", (verb, build) => {
        const text = build().toSql().text;

        expect(text).toStartWith("with \"recent\" as (");
        expect(text).toContain(verb === "insert" ? " insert into " : ` ${verb} `);
    });

    test("a data-modifying member stands in the clause, carrying its returning list", () => {
        const query = builders.with(builders.insert(teams).values({ name: "a" }).returning().as("ins")).from(archive);

        expect(query.toSql().text).toContain("with \"ins\" as (insert into \"teams\"");
        expect(query.toSql().text).toContain("returning");
    });
});

describe("NamedQuery", () => {
    test("as() names the query, and the name is what the CTE is written under", () => {
        expect(builders.from(archive).select(archive.email).as("recent").$alias).toBe("recent");
    });

    test.each([
        ["an empty name", ""],
        ["a name holding NUL", "a\x00b"],
    ])("%s is refused", (_label, name) => {
        expect(captureQueryBuildError(() => builders.from(archive).select(archive.email).as(name)).message)
            .toContain("a query name must be a non-empty name without NUL characters");
    });

    test("Regression: a '__proto__' query name is refused at the call — a named query's alias is a nested row's key", () => {
        expect(captureQueryBuildError(() => builders.from(archive).select(archive.email).as("__proto__")).message)
            .toContain("a query name cannot be '__proto__' — as a row key it would set the prototype, not a property");
    });

    test("a named query leaves no free alias — its own sources are resolved inside it", () => {
        expect(builders.from(archive).select(archive.email).as("recent").$freeAliases).toEqual([]);
    });

    test("its columns are the projection's items, so a query over it selects by output key", () => {
        const named = builders.from(archive).select(archive.email, archive.plan).as("recent");

        expect(named.$columns.map((column) => column.$column)).toEqual(["email", "plan"]);
    });

    test("recursive() marks the query, so the clause emits `with recursive`", () => {
        const base = builders.from(archive).select(archive.id);
        const recursive = base.toNamedQuery("walk", { isRecursive: true });

        expect(recursive.$isRecursive).toBe(true);
    });

    test("a non-recursive named query says so", () => {
        expect(builders.from(archive).select(archive.email).as("recent").$isRecursive).toBe(false);
    });
});

describe("recursive()", () => {
    test("names the union of the base and the step, marked recursive, with the base's columns as the member's own", () => {
        const tree = recursive(
            "walk",
            builders.from(archive).select(archive.id, archive.teamId).where(archive.teamId.isNull()),
            (self) => builders.from(archive).innerJoin(self, archive.teamId.eq(self.id as never)).select(archive.id, archive.teamId)
        );

        expect(tree.$alias).toBe("walk");
        expect(tree.$isRecursive).toBe(true);
        expect(tree.$columns.map((column) => column.$column)).toEqual(["id", "teamId"]);
        expect(tree.$toCteNode()).toMatchObject({
            kind: "cte",
            name: "walk",
            recursive: true,
            statement: { kind: "set_operation", operator: "union all", orderBy: [], limit: null, offset: null },
        });
    });

    test("the step's reference to the member is not a free alias — the member resolves itself; every other free alias is kept", () => {
        const tree = recursive(
            "walk",
            builders.from(archive).select(archive.id),
            (self) => builders.from(archive).innerJoin(self, archive.id.eq(self.id as never)).select(archive.id)
        );

        expect(tree.$freeAliases).toEqual([]);
    });

    test("the self reference the step receives is the base under the member's name, so its columns are typed from the base's row", () => {
        const received: { readonly $alias: string; readonly $columns: readonly { readonly $column: string }[] }[] = [];
        const base = builders.from(archive).select(archive.id, archive.email);

        recursive("walk", base, (self) => {
            received.push(self);

            return builders.from(archive).innerJoin(self, archive.id.eq(self.id as never)).select(archive.id, archive.email);
        });

        expect(received).toHaveLength(1);
        expect(received[0].$alias).toBe("walk");
        expect(received[0].$columns.map((column) => column.$column)).toEqual(["id", "email"]);
    });
});
