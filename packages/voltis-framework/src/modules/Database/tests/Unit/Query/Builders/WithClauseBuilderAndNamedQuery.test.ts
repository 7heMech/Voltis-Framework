import { describe, expect, test } from "bun:test";

import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { archive, teams } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";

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
