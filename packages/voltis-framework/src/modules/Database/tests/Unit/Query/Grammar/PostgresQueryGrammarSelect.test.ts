import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { QueryGrammarResolver } from "@voltis/modules/Database/Query/Grammar/QueryGrammarResolver";
import { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";
import { archive, audit, memberships, notes, posts, teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { alias } from "@voltis/modules/Database/Schema/Helpers/alias";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { coalesce } from "@voltis/modules/Database/Query/Helpers/coalesce";
import { count } from "@voltis/modules/Database/Query/Helpers/count";
import { excluded } from "@voltis/modules/Database/Query/Helpers/excluded";
import { exists } from "@voltis/modules/Database/Query/Helpers/exists";
import { mergeAction } from "@voltis/modules/Database/Query/Helpers/mergeAction";
import { recursive } from "@voltis/modules/Database/Query/Helpers/recursive";
import { rowNumber } from "@voltis/modules/Database/Query/Helpers/rowNumber";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import type { CompiledQuery } from "@voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { FromState } from "@voltis/modules/Database/Query/Builders/Types/SelectQueryTransitions";
import type { SelectStatementNode, StatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";
import type { SourceLike } from "@voltis/modules/Database/Query/Builders/Types/SourceLike";

/**
 * The grammar is where SQL text is asserted, byte for byte, and this
 * file owns the SELECT half. Every string below was read as Postgres
 * before it was pinned: a golden that nobody read is a record of what
 * the code does, not of what it should do.
 */

const grammar = QueryGrammarResolver.resolve(new PostgresDialect());
const dependencies = buildQueryBuilderDependencies();
const builders = new QueryBuilderFactory(dependencies);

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

/** A select node the builder would never produce: the archive select with one field overridden, for the grammar's own guards. */
function archiveSelectWith(patch: Partial<SelectStatementNode>): SelectStatementNode
{
    return { ...(selectFrom(archive).node as SelectStatementNode), ...patch };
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

        test("Regression: a vector column's entry carries its declared dimension count, expanded and selected alike — the decoder checks a cell's width against it", () => {
            const expanded = compiledFrom(selectFrom(users).node);
            const selected = compiledFrom(selectFrom(users).select(users.embedding, users.email).node);
            const [embedding] = selected.projection.entries;

            expect(expanded.projection.entries.find((entry) => entry.path[0] === "embedding")?.dimensions).toBe(3);
            expect(embedding?.path).toEqual(["embedding"]);
            expect(embedding?.dimensions).toBe(3);
            expect(selected.projection.entries.find((entry) => entry.path[0] === "email")?.dimensions ?? null).toBeNull();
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

        test("a lateral join with no on condition emits `on true` — the subquery correlates on the sources before it", () => {
            const latestPost = selectFrom(posts).select(posts.title).where(posts.userId.eq(archive.id as never)).orderBy(posts.id.desc()).limit(1).as("latest_post");
            const compiled = compiledFrom(selectFrom(archive).leftJoinLateral(latestPost as never).select(archive.email, (latestPost as never as { title: typeof posts.title }).title).node);

            expect(compiled.statement.text).toBe(
                "select \"archive\".\"email\" as \"c0\", \"latest_post\".\"title\" as \"c1\" from \"archive\" left join lateral " +
                "(select \"posts\".\"title\" as \"title\" from \"posts\" where \"posts\".\"user_id\" = \"archive\".\"id\" order by \"posts\".\"id\" desc limit $1) " +
                "as \"latest_post\" on true"
            );
            expect(compiled.statement.parameters).toEqual([1]);
        });

        test("an inner lateral join with an on condition emits it — the keyword pair and the condition both ride", () => {
            const latestPost = selectFrom(posts).select(posts.title, posts.userId).where(posts.userId.eq(archive.id as never)).limit(1).as("latest_post");
            const latestColumns = latestPost as never as { readonly userId: typeof posts.userId };
            const compiled = compiledFrom(selectFrom(archive).innerJoinLateral(latestPost as never, latestColumns.userId.eq(archive.id as never) as never).node);

            // The named query's column is reached by its OUTPUT KEY —
            // the nested select aliased it `as "userId"`.
            expect(compiled.statement.text).toContain("inner join lateral (select");
            expect(compiled.statement.text).toContain("as \"latest_post\" on \"latest_post\".\"userId\" = \"archive\".\"id\"");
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
            const qualified = table("widgets", { id: serial().primaryKey() }, { schema: "app" });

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

            expect(error.message).toContain("the query references 'posts', but no source in scope is called that");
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

    describe("named queries as sources", () => {
        test("the declaration itself under its name emits the bare identifier, and the outer select expands the declaration's columns", () => {
            const declared = builders.from(archive).select(archive.email).as("recent");

            expect(builders.with(declared).from(declared).toSql().text).toBe(
                "with \"recent\" as (select \"archive\".\"email\" as \"email\" from \"archive\") select \"recent\".\"email\" as \"c0\" from \"recent\""
            );
        });

        test("a recursive member emits `with recursive`, and the step's self reference — the base under the member's name — emits the name", () => {
            const walk = recursive(
                "walk",
                builders.from(archive).select(archive.id),
                (self) => builders.from(archive).innerJoin(self, archive.teamId.eq(self.id as never)).select(archive.id)
            );

            expect(builders.with(walk).from(walk).toSql().text).toBe(
                "with recursive \"walk\" as ((select \"archive\".\"id\" as \"id\" from \"archive\") union all " +
                "(select \"archive\".\"id\" as \"id\" from \"archive\" inner join \"walk\" on \"archive\".\"team_id\" = \"walk\".\"id\")) " +
                "select \"walk\".\"id\" as \"c0\" from \"walk\""
            );
        });

        test("Regression: a source reusing a with-clause member's NAME for a different query is refused, never silently replaced by the declaration", () => {
            const declared = builders.from(archive).select(archive.email).as("recent");
            const impostor = builders.from(teams).select(teams.name).as("recent");
            const error = captureQueryBuildError(() => builders.with(declared).from(impostor).toSql());

            expect(error.message).toContain("the source 'recent' shadows the with-clause member 'recent' but is a different query");
            expect(error.message).toContain("reference the named query with() declared, or alias the source differently");
        });

        test("the shadowing refusal reaches a joined source and a subquery nested inside the statement alike", () => {
            const declared = builders.from(archive).select(archive.id).as("recent");
            const impostor = builders.from(teams).select(teams.id).as("recent");

            expect(captureQueryBuildError(() =>
                builders.with(declared).from(archive).innerJoin(impostor, archive.id.eq(impostor.id as never)).toSql()
            ).message).toContain("shadows the with-clause member 'recent' but is a different query");
            expect(captureQueryBuildError(() =>
                builders.with(declared).from(archive).where(exists(builders.from(impostor).select(impostor.id))).toSql()
            ).message).toContain("shadows the with-clause member 'recent' but is a different query");
        });

        test("a data-modifying named query standing OUTSIDE a with clause is refused — it cannot be inlined", () => {
            const inserted = builders.insert(teams).values({ name: "a" }).returning(teams.id).as("ins");
            const error = captureQueryBuildError(() => compiledFrom(selectFrom(inserted as never).node));

            expect(error.message).toContain("the named query 'ins' is a data-modifying statement — it stands only in a with clause; declare it with with()");
        });

        test("a with-clause member declaring MORE column names than its query selects is refused, counting both", () => {
            const declared = builders.from(archive).select(archive.email).as("recent");
            const cte = declared.$toCteNode();
            const statement = archiveSelectWith({
                with: { kind: "with", recursive: false, ctes: [{ ...cte, columnNames: ["a", "b"] }] },
                from: declared.$toSourceNode(),
            });

            expect(captureQueryBuildError(() => compiledFrom(statement)).message)
                .toContain("the named query 'recent' declares 2 column name(s) for 1 selected column(s)");
        });

        test("a write declared as a member with NO returning clause exposes no row, so a select over it is refused", () => {
            const writeNode = builders.insert(teams).values({ name: "a" }).node;
            const statement = archiveSelectWith({
                with: { kind: "with", recursive: false, ctes: [{ kind: "cte", name: "ins", statement: writeNode, recursive: false, columnNames: null }] },
                from: { kind: "subquery_source", statement: writeNode, alias: "ins" },
            });

            expect(captureQueryBuildError(() => compiledFrom(statement)).message)
                .toContain("a data-modifying named query needs a returning clause to expose a row — add returning()");
        });

        test("a JOINED query with nothing selected has a nested shape and no row to expose as a source", () => {
            const joined = selectFrom(archive).innerJoin(teams, archive.teamId.eq(teams.id as never)).node as SelectStatementNode;
            const statement = archiveSelectWith({ from: { kind: "subquery_source", statement: joined, alias: "j" } });

            expect(captureQueryBuildError(() => compiledFrom(statement)).message)
                .toContain("a joined query with nothing selected has a nested shape and no row to expose — select the columns it should expose");
        });

        test("a source-less select with nothing selected exposes no row either", () => {
            const bare = archiveSelectWith({ from: null });
            const statement = archiveSelectWith({ from: { kind: "subquery_source", statement: bare, alias: "bare" } });

            expect(captureQueryBuildError(() => compiledFrom(statement)).message)
                .toContain("a select with no source needs an explicit projection");
        });
    });

    describe("set operations", () => {
        test("each side is parenthesised, and the compound orders by the LEFT side's output alias of the column it names", () => {
            const compound = builders.from(archive).select(archive.id).union(builders.from(teams).select(teams.id));
            const compiled = compound.orderBy(archive.id.desc()).limit(3).toSql();

            expect(compiled.text).toBe(
                "(select \"archive\".\"id\" as \"c0\" from \"archive\") union (select \"teams\".\"id\" as \"c0\" from \"teams\") " +
                "order by \"c0\" desc limit $1"
            );
            expect(compiled.parameters).toEqual([3]);
        });

        test("ordering a compound by a column it does NOT select is refused — the compound has no sources of its own", () => {
            const compound = builders.from(archive).select(archive.id).union(builders.from(teams).select(teams.id));
            const error = captureQueryBuildError(() => compound.orderBy(archive.email.asc() as never).toSql());

            expect(error.message).toContain("ordering a set operation needs one of its selected columns — the compound has no sources of its own");
        });
    });

    describe("windows and the on-conflict row", () => {
        test("a window declared on the query is referenced by name, and emitted once in the window clause", () => {
            const compiled = compiledFrom(
                selectFrom(archive).select(rowNumber().over("w").as("n")).window("w", { orderBy: [archive.id.asc()] }).node
            );

            expect(compiled.statement.text).toBe(
                "select row_number() over \"w\" as \"c0\" from \"archive\" window \"w\" as (order by \"archive\".\"id\" asc)"
            );
        });

        test("a window name the query never declared is refused, pointing at window()", () => {
            const error = captureQueryBuildError(() => compiledFrom(selectFrom(archive).select(rowNumber().over("w").as("n")).node));

            expect(error.message).toContain("the query declares no window called 'w' — declare it with .window(name, spec)");
        });

        test("mergeAction() is refused anywhere but a merge's returning list — a select has no merge to report on", () => {
            const error = captureQueryBuildError(() => compiledFrom(selectFrom(archive).select(mergeAction().as("action")).node));

            expect(error.message).toContain("mergeAction() is only meaningful in a merge's returning()");
        });

        test("excluded() is refused anywhere but an on conflict … do update arm — a select has no proposed row", () => {
            const error = captureQueryBuildError(() => compiledFrom(selectFrom(archive).select(excluded(archive.id).as("proposed")).node));

            expect(error.message).toContain("excluded() is only meaningful inside an on conflict … do update arm");
        });
    });

    describe("statement shapes the builder cannot produce, refused at the grammar", () => {
        test("an unknown statement kind is refused, naming it", () => {
            expect(captureQueryBuildError(() => grammar.compile({ kind: "nonsense" } as never)).message)
                .toContain("unknown statement node kind 'nonsense'");
        });

        test("a join with no from source to join to", () => {
            const joined = selectFrom(archive).innerJoin(teams, archive.teamId.eq(teams.id as never)).node as SelectStatementNode;

            expect(captureQueryBuildError(() => compiledFrom({ ...joined, from: null })).message)
                .toContain("a join needs a from source to join to");
        });

        test("an explicit projection with no item", () => {
            expect(captureQueryBuildError(() => compiledFrom(archiveSelectWith({ projection: [] }))).message)
                .toContain("a select needs at least one item");
        });

        test("no source and nothing selected — there is nothing to expand", () => {
            expect(captureQueryBuildError(() => compiledFrom(archiveSelectWith({ from: null }))).message)
                .toContain("a select with no source needs an explicit projection");
        });

        test("a table source declaring no columns", () => {
            expect(captureQueryBuildError(() => compiledFrom(archiveSelectWith({ from: { ...archive.$toSourceNode(), columns: [] } }))).message)
                .toContain("the sources declare no columns to select");
        });

        test("a with clause holding no member", () => {
            expect(captureQueryBuildError(() => compiledFrom(archiveSelectWith({ with: { kind: "with", recursive: false, ctes: [] } }))).message)
                .toContain("a with clause needs at least one named query");
        });

        test("a cross join carrying an on condition", () => {
            const crossed = selectFrom(archive).crossJoin(teams).node as SelectStatementNode;
            const [join] = crossed.joins;

            expect(captureQueryBuildError(() => compiledFrom({ ...crossed, joins: [{ ...join, on: archive.teamId.eq(teams.id as never).node }] })).message)
                .toContain("a cross join takes no on condition");
        });

        test("a non-lateral inner join with no on condition, named by its keyword", () => {
            const joined = selectFrom(archive).innerJoin(teams, archive.teamId.eq(teams.id as never)).node as SelectStatementNode;
            const [join] = joined.joins;

            expect(captureQueryBuildError(() => compiledFrom({ ...joined, joins: [{ ...join, on: null }] })).message)
                .toContain("inner join needs an on condition");
        });

        test("a joined table source declaring a primary key over a property that is not one of its columns", () => {
            const joined = selectFrom(archive).innerJoin(teams, archive.teamId.eq(teams.id as never)).node as SelectStatementNode;
            const [join] = joined.joins;
            const statement = { ...joined, joins: [{ ...join, source: { ...teams.$toSourceNode(), primaryKey: ["ghost"] } }] };

            expect(captureQueryBuildError(() => compiledFrom(statement)).message)
                .toContain("source 'teams' declares a primary key over 'ghost', which is not one of its columns");
        });

        test("a values source whose row holds more cells than it declares columns", () => {
            const statement = archiveSelectWith({
                from: {
                    kind: "values",
                    alias: "v",
                    columns: [{ name: "label", type: { kind: "sql_type", typeName: "text", schemaName: null, isUserDefined: false, isArray: false }, family: ColumnFamily.Text, decode: DeclaredDecode.None }],
                    rows: [[{ kind: "bind", value: "a", castTo: null }, { kind: "bind", value: "b", castTo: null }]],
                },
            });

            expect(captureQueryBuildError(() => compiledFrom(statement)).message)
                .toContain("a values row holds 2 cell(s) for 1 column(s)");
        });
    });

    describe("count over an expression", () => {
        test("count(expression) over a query that must be wrapped is refused — the wrapped form counts rows as a whole", () => {
            const distinct = selectFrom(archive).select(archive.plan).distinct().node as SelectStatementNode;
            const error = captureQueryBuildError(() => grammar.compileCount(distinct, archive.id.node));

            expect(error.message).toContain("count(expression) needs a query without distinct, grouping, having, limits, locks or set operations");
            expect(error.message).toContain("those are counted as a whole with count()");
        });
    });
});
