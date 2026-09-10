import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryGrammarResolver } from "@voltis/modules/Database/Query/Grammar/QueryGrammarResolver";
import { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";
import { archive, audit, memberships, notes, posts, teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { alias } from "@voltis/modules/Database/Schema/Helpers/alias";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { coalesce } from "@voltis/modules/Database/Query/Helpers/coalesce";
import { count } from "@voltis/modules/Database/Query/Helpers/count";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import type { CompiledQuery } from "@voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { FromState } from "@voltis/modules/Database/Query/Builders/Types/SelectQueryTransitions";
import type { SourceLike } from "@voltis/modules/Database/Query/Builders/Types/SourceLike";
import type { StatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";

/**
 * The grammar is where SQL text is asserted, byte for byte, and this
 * file owns the SELECT half. Every string below was read as Postgres
 * before it was pinned: a golden that nobody read is a record of what
 * the code does, not of what it should do.
 */

const grammar = QueryGrammarResolver.resolve(new PostgresDialect());
const dependencies = buildQueryBuilderDependencies();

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

    throw new Error("expected the compilation to throw QueryBuildError, but it returned");
}

function compiledFrom(node: StatementNode): CompiledQuery
{
    return grammar.compile(node);
}

/** A select over the shared schema, read for its node alone — the target refuses execution. */
function selectFrom<Source extends SourceLike>(source: Source): SelectQueryBuilder<FromState<Source>>
{
    return SelectQueryBuilder.from(dependencies, source, null);
}

describe("PostgresQueryGrammar — select", () => {
    describe("the projection and its map", () => {
        test("a single source with nothing selected expands every column under positional output aliases", () => {
            const compiled = compiledFrom(selectFrom(archive).node);

            expect(compiled.statement.text).toBe(
                "select \"archive\".\"id\" as \"c0\", \"archive\".\"email\" as \"c1\", \"archive\".\"plan\" as \"c2\", " +
                "\"archive\".\"created_at\" as \"c3\", \"archive\".\"team_id\" as \"c4\" from \"archive\""
            );
            expect(compiled.statement.parameters).toEqual([]);
        });

        test("the map is FLAT for one source, keyed by property name rather than by column name", () => {
            const compiled = compiledFrom(selectFrom(archive).node);

            expect(compiled.projection.entries.map((entry) => entry.path)).toEqual([
                ["id"], ["email"], ["plan"], ["createdAt"], ["teamId"],
            ]);
        });

        test("each entry carries the family and decode its cell reads with", () => {
            const compiled = compiledFrom(selectFrom(users).node);
            const bigCountNumber = compiled.projection.entries.find((entry) => entry.path[0] === "bigCountNumber");

            expect(bigCountNumber?.family).toBe(ColumnFamily.Numeric);
            expect(bigCountNumber?.decode).toBe(DeclaredDecode.Number);
        });

        test("an encrypted column's entry carries its cipher facts, which is how the assembler knows to decrypt", () => {
            const compiled = compiledFrom(selectFrom(users).node);
            const journal = compiled.projection.entries.find((entry) => entry.path[0] === "journal");

            expect(journal?.encryption).toEqual({ purpose: "database.column:users.journal", plaintextKind: "text" });
        });

        test("a plaintext column's entry carries no cipher facts at all", () => {
            const compiled = compiledFrom(selectFrom(users).node);
            const email = compiled.projection.entries.find((entry) => entry.path[0] === "email");

            expect(email?.encryption ?? null).toBeNull();
        });

        test("an explicit select() projects exactly what was listed, keyed by output key", () => {
            const compiled = compiledFrom(selectFrom(archive).select(archive.email, count().as("n")).node);

            expect(compiled.statement.text).toBe("select \"archive\".\"email\" as \"c0\", count(*) as \"c1\" from \"archive\"");
            expect(compiled.projection.entries.map((entry) => entry.path)).toEqual([["email"], ["n"]]);
        });

        test("a table under the AsIs naming rule emits its property names as columns, override included", () => {
            expect(compiledFrom(selectFrom(audit).node).statement.text).toBe(
                "select \"audit\".\"auditId\" as \"c0\", \"audit\".\"actorName\" as \"c1\", \"audit\".\"happened_at\" as \"c2\" from \"audit\""
            );
        });
    });

    describe("sources and joins", () => {
        test.each([
            ["innerJoin", "inner join"],
            ["leftJoin", "left join"],
            ["rightJoin", "right join"],
            ["fullJoin", "full join"],
        ])("%s emits %p with its on condition", (verb, keyword) => {
            const byVerb: Record<string, () => { readonly node: StatementNode }> = {
                innerJoin: () => selectFrom(archive).innerJoin(teams, archive.teamId.eq(teams.id as never)),
                leftJoin: () => selectFrom(archive).leftJoin(teams, archive.teamId.eq(teams.id as never)),
                rightJoin: () => selectFrom(archive).rightJoin(teams, archive.teamId.eq(teams.id as never)),
                fullJoin: () => selectFrom(archive).fullJoin(teams, archive.teamId.eq(teams.id as never)),
            };

            expect(compiledFrom(byVerb[verb]().node).statement.text)
                .toContain(`${keyword} "teams" on "archive"."team_id" = "teams"."id"`);
        });

        test("a cross join emits no on clause", () => {
            expect(compiledFrom(selectFrom(archive).crossJoin(teams).node).statement.text).toContain("cross join \"teams\"");
        });

        test("a joined query's map is NESTED, one branch per source alias", () => {
            const compiled = compiledFrom(selectFrom(archive).innerJoin(teams, archive.teamId.eq(teams.id as never)).node);

            expect(compiled.projection.entries.map((entry) => entry.path)).toEqual([
                ["archive", "id"], ["archive", "email"], ["archive", "plan"], ["archive", "createdAt"], ["archive", "teamId"],
                ["teams", "id"], ["teams", "name"], ["teams", "journal"],
            ]);
        });

        test("a self-join through an alias qualifies each side by its own alias", () => {
            const managers = alias(archive, "managers");

            expect(compiledFrom(selectFrom(archive).leftJoin(managers, archive.id.eq(managers.id as never)).select(archive.email, managers.email.as("managerEmail")).node).statement.text)
                .toBe("select \"archive\".\"email\" as \"c0\", \"managers\".\"email\" as \"c1\" from \"archive\" left join \"archive\" as \"managers\" on \"archive\".\"id\" = \"managers\".\"id\"");
        });

        test("a schema-qualified source emits both parts", () => {
            const qualified = table("widgets", { id: serial().primary() }, { schema: "app" });

            expect(compiledFrom(selectFrom(qualified).node).statement.text).toContain("from \"app\".\"widgets\"");
        });

        test("a table with NO primary key still expands every column — there is no key to key the branch on", () => {
            expect(compiledFrom(selectFrom(notes).node).statement.text)
                .toBe("select \"notes\".\"body\" as \"c0\", \"notes\".\"written_at\" as \"c1\" from \"notes\"");
        });

        test("a composite-key table projects its key columns like any other", () => {
            expect(compiledFrom(selectFrom(memberships).node).statement.text)
                .toBe("select \"memberships\".\"user_id\" as \"c0\", \"memberships\".\"team_id\" as \"c1\", \"memberships\".\"role\" as \"c2\" from \"memberships\"");
        });
    });

    describe("the clauses", () => {
        test("where, order, limit and offset emit in SQL order with their values bound", () => {
            const compiled = compiledFrom(
                selectFrom(archive).where(archive.email.eq("ada@example.com")).orderBy(archive.createdAt.desc()).limit(10).offset(5).node
            );

            expect(compiled.statement.text).toContain(
                "from \"archive\" where \"archive\".\"email\" = $1 order by \"archive\".\"created_at\" desc limit $2 offset $3"
            );
            expect(compiled.statement.parameters).toEqual(["ada@example.com", 10, 5]);
        });

        test("several where() calls flatten into one and-list rather than nesting", () => {
            const compiled = compiledFrom(
                selectFrom(archive).where(archive.email.eq("a")).where(archive.plan.eq("pro")).node
            );

            expect(compiled.statement.text).toContain("where \"archive\".\"email\" = $1 and \"archive\".\"plan\" = $2");
        });

        test("group by and having emit after the sources", () => {
            const compiled = compiledFrom(
                selectFrom(archive).select(archive.plan, count().as("n")).groupBy(archive.plan).having(count().gt(1)).node
            );

            expect(compiled.statement.text).toBe(
                "select \"archive\".\"plan\" as \"c0\", count(*) as \"c1\" from \"archive\" group by \"archive\".\"plan\" having count(*) > $1"
            );
            expect(compiled.statement.parameters).toEqual([1]);
        });

        test("distinct emits before the select list", () => {
            expect(compiledFrom(selectFrom(archive).select(archive.plan).distinct().node).statement.text)
                .toBe("select distinct \"archive\".\"plan\" as \"c0\" from \"archive\"");
        });

        test("distinct on emits its expressions, and the ordering must lead with them", () => {
            const compiled = compiledFrom(
                selectFrom(archive).select(archive.plan, archive.email).distinctOn(archive.plan).orderBy(archive.plan.asc(), archive.email.asc()).node
            );

            expect(compiled.statement.text).toContain("select distinct on (\"archive\".\"plan\")");
        });

        test("a nulls placement rides its own order item", () => {
            expect(compiledFrom(selectFrom(archive).orderBy(archive.createdAt.desc().nullsLast()).node).statement.text)
                .toContain("order by \"archive\".\"created_at\" desc nulls last");
        });

        test("an ordering by a derived expression emits the expression, not an output alias", () => {
            expect(compiledFrom(selectFrom(archive).orderBy(coalesce(archive.email, "zzz").asc()).node).statement.text)
                .toContain("order by coalesce(\"archive\".\"email\", $1) asc");
        });
    });

    describe("count and exists", () => {
        test("a plain count compiles inline, without wrapping the query", () => {
            const compiled = grammar.compileCount(selectFrom(archive).node, null);

            expect(compiled.statement.text).toBe("select count(*) as \"c0\" from \"archive\"");
        });

        test("a count over a DISTINCT query wraps it, because the distinct decides which rows there are", () => {
            const compiled = grammar.compileCount(selectFrom(archive).select(archive.plan).distinct().node, null);

            expect(compiled.statement.text).toContain("\"voltis_count\"");
        });

        test("exists compiles to an exists over the query", () => {
            expect(grammar.compileExists(selectFrom(archive).node, false).statement.text).toContain("exists (");
        });

        test("notExists negates it", () => {
            expect(grammar.compileExists(selectFrom(archive).node, true).statement.text).toContain("not exists (");
        });
    });

    describe("scope", () => {
        test("a condition naming a table the query never joined is refused, listing what IS in scope", () => {
            const error = captureQueryBuildError(() => compiledFrom(selectFrom(archive).where(posts.title.eq("x") as never).node));

            expect(error.message).toContain("posts");
            expect(error.message).toContain("archive");
        });

        test("an outer scope resolves a correlated reference the statement leaves free", () => {
            const correlated = selectFrom(teams).where(teams.id.eq(archive.teamId as never)).node;

            expect(() => grammar.compile(correlated, { outerScope: ["archive"] })).not.toThrow();
        });

        test("without that outer scope the same statement is refused", () => {
            const correlated = selectFrom(teams).where(teams.id.eq(archive.teamId as never)).node;

            expect(captureQueryBuildError(() => grammar.compile(correlated)).message).toContain("archive");
        });
    });

    describe("session state", () => {
        test("a builder's select never dirties the session — it declares nothing the connection must be reset for", () => {
            expect(compiledFrom(selectFrom(archive).node).statement.dirtiesSessionState ?? false).toBe(false);
        });
    });
});
