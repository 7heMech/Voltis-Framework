import { describe, expect, test } from "bun:test";

import { AggregateName } from "@voltis/modules/Database/Query/Ast/AggregateName";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrameBoundKind } from "@voltis/modules/Database/Query/Ast/FrameBoundKind";
import { FrameMode } from "@voltis/modules/Database/Query/Ast/FrameMode";
import { LogicalOperator } from "@voltis/modules/Database/Query/Ast/LogicalOperator";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import { WindowFunctionName } from "@voltis/modules/Database/Query/Ast/WindowFunctionName";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryGrammarResolver } from "@voltis/modules/Database/Query/Grammar/QueryGrammarResolver";
import { caseWhen } from "@voltis/modules/Database/Query/Helpers/caseWhen";
import { cast } from "@voltis/modules/Database/Query/Helpers/cast";
import { coalesce } from "@voltis/modules/Database/Query/Helpers/coalesce";
import { count } from "@voltis/modules/Database/Query/Helpers/count";
import { notExists } from "@voltis/modules/Database/Query/Helpers/notExists";
import { rowNumber } from "@voltis/modules/Database/Query/Helpers/rowNumber";
import { sql } from "@voltis/modules/Database/Query/Helpers/sql";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { tsQuery } from "@voltis/modules/Database/Query/Helpers/tsQuery";
import { teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ExpressionNode, FrameBoundNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";

/**
 * One emitter at a time, through `compileExpression`. The interesting
 * ones are those where the obvious emission is subtly wrong against a
 * real server: `extract(second …)` truncates because a numeric cast
 * ROUNDS, `round(x, n)` casts because Postgres has no two-argument
 * round for a float, and a date's shift casts back because
 * `date + interval` answers a timestamp.
 */

const grammar = QueryGrammarResolver.resolve(new PostgresDialect());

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

function emitted(expression: { readonly node: ExpressionNode }): CompiledStatement
{
    return grammar.compileExpression(expression.node);
}

/** A row_number() call over a frame whose START bound is hand-built — the builder's frame validation never lets these shapes through. */
function windowedOverFrameStart(start: FrameBoundNode): ExpressionNode
{
    return {
        kind: "window_function",
        name: WindowFunctionName.RowNumber,
        arguments: [],
        filter: null,
        over: { kind: "window_spec", partitionBy: [], orderBy: [users.id.asc().node], frame: { kind: "frame", mode: FrameMode.Rows, start, end: null } },
    };
}

describe("PostgresQueryGrammar — expressions", () => {
    describe("identifiers and binds", () => {
        test("a column is emitted escaped and qualified by its alias", () => {
            expect(emitted(users.email.eq("a")).text).toBe("\"users\".\"email\" = $1");
        });

        test("a bind's placeholder number IS its 1-based position, so a value is pushed before its placeholder", () => {
            const compiled = emitted(users.loginCount.between(1, 5));

            expect(compiled.text).toBe("\"users\".\"login_count\" between $1 and $2");
            expect(compiled.parameters).toEqual([1, 5]);
        });

        test("a column whose name holds a quote is escaped by doubling it, so no name can end the identifier early", () => {
            const awkward = table("t", { value: text("we\"ird") });

            expect(emitted(awkward.value.isNull()).text).toBe("\"t\".\"we\"\"ird\" is null");
        });
    });

    describe("comparison, membership and logic", () => {
        test("a list is emitted as `= any($n)` over ONE array bind", () => {
            const compiled = emitted(users.email.in(["a", "b"]));

            expect(compiled.text).toBe("\"users\".\"email\" = any($1)");
            expect(compiled.parameters).toEqual([["a", "b"]]);
        });

        test("an empty list still emits `= any`, with an empty array — the server answers false", () => {
            expect(emitted(users.email.in([])).parameters).toEqual([[]]);
        });

        test("a nested or inside an and is parenthesised, so precedence cannot change the meaning", () => {
            expect(emitted(users.active.eq(true).and(users.email.eq("a").or(users.name.isNull()))).text)
                .toBe("\"users\".\"active\" = $1 and (\"users\".\"email\" = $2 or \"users\".\"name\" is null)");
        });

        test("a unary null test emits as a postfix operator", () => {
            expect(emitted(users.name.isNull()).text).toBe("\"users\".\"name\" is null");
        });
    });

    describe("NOT EXISTS operand precedence", () => {
        const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());
        const subquery = builders.from(teams).select(teams.id).where(teams.id.eq(7));
        const absent = notExists(subquery);
        const absenceSql = 'not exists (select "teams"."id" as "id" from "teams" where "teams"."id" = $1)';

        test.each([
            ["empty IN", absent.in([]), `(${absenceSql}) = any($2)`, [7, []]],
            ["empty NOT IN", absent.notIn([]), `(${absenceSql}) <> all($2)`, [7, []]],
            ["IS NULL", absent.isNull(), `(${absenceSql}) is null`, [7]],
            ["IS NOT NULL", absent.isNotNull(), `(${absenceSql}) is not null`, [7]],
            ["null-safe equality", absent.isNotDistinctFrom(null), `(${absenceSql}) is not distinct from $2`, [7, null]],
            ["null-safe inequality", absent.isDistinctFrom(null), `(${absenceSql}) is distinct from $2`, [7, null]],
            ["negation", absent.not(), `not (${absenceSql})`, [7]],
            ["a cast", cast(absent, text()), `(${absenceSql})::text`, [7]],
            ["a comparison's right operand", users.active.eq(absent), `"users"."active" = (${absenceSql})`, [7]],
        ] as const)("Regression: %s applies to the whole NOT EXISTS expression", (_label, expression, expectedText, expectedParameters) => {
            // Without the parentheses, NOT can negate the surrounding
            // operation instead — an empty IN list then admits every row.
            const compiled = emitted(expression);

            expect(compiled.text).toBe(expectedText);
            expect(compiled.parameters).toEqual(expectedParameters);
        });

        test("subquery membership groups NOT EXISTS before the IN operator", () => {
            const compiled = emitted(absent.in(builders.from(users).select(users.active).single()));

            expect(compiled.text).toBe(`(${absenceSql}) in (select "users"."active" as "active" from "users")`);
            expect(compiled.parameters).toEqual([7]);
        });

        test("a standalone predicate and its AND chain keep their natural precedence", () => {
            expect(emitted(absent).text).toBe(absenceSql);

            const compiled = emitted(absent.and(users.active.eq(true)));

            expect(compiled.text).toBe(`${absenceSql} and "users"."active" = $2`);
            expect(compiled.parameters).toEqual([7, true]);
        });
    });

    describe("casts", () => {
        test("an enum comparand is cast to its user-defined type, quoted", () => {
            expect(emitted(users.plan.eq("free")).text).toBe("\"users\".\"plan\" = $1::\"plan\"");
        });

        test("cast() to a built-in type emits it bare", () => {
            expect(emitted(cast(users.loginCount, text())).text).toBe("\"users\".\"login_count\"::text");
        });
    });

    describe("JSON", () => {
        test("field() emits the arrow operator with the key cast to text", () => {
            expect(emitted(users.meta.field("age")).text).toBe("\"users\".\"meta\" -> $1::text");
        });

        test("path() emits the multi-key operator with the path cast to a text array", () => {
            const compiled = emitted(users.meta.path("a", "b"));

            expect(compiled.text).toBe("\"users\".\"meta\" #> $1::text[]");
            expect(compiled.parameters).toEqual([["a", "b"]]);
        });

        test("a leaf comparison parenthesises the descent and lifts the comparand with to_jsonb", () => {
            expect(emitted(users.meta.field("age").eq(1 as never)).text)
                .toBe("(\"users\".\"meta\" -> $1::text) = to_jsonb($2::numeric)");
        });
    });

    describe("vectors and full text", () => {
        test("a distance emits its operator with the vector bound as text under a vector cast", () => {
            const compiled = emitted(users.embedding.l2Distance([1, 2, 3]));

            expect(compiled.text).toBe("\"users\".\"embedding\" <-> $1::vector");
            expect(compiled.parameters).toEqual(["[1,2,3]"]);
        });

        test("matches() emits the websearch parser with the configuration cast to regconfig", () => {
            const compiled = emitted(users.search.matches("cats"));

            expect(compiled.text).toBe("\"users\".\"search\" @@ websearch_to_tsquery($1::regconfig, $2)");
            expect(compiled.parameters).toEqual(["english", "cats"]);
        });

        test("a strict query emits its own parser", () => {
            expect(emitted(users.search.matches(tsQuery("english", "cat") as never)).text)
                .toBe("\"users\".\"search\" @@ to_tsquery($1::regconfig, $2)");
        });
    });

    describe("temporal", () => {
        test("atZone() emits a parenthesised at-time-zone", () => {
            expect(emitted(users.createdAt.atZone("Europe/London")).text)
                .toBe("(\"users\".\"created_at\" at time zone $1)");
        });

        test("a whole date part extracts and casts to int", () => {
            expect(emitted(users.createdAt.atZone("UTC").year()).text)
                .toBe("extract(year from (\"users\".\"created_at\" at time zone $1))::int");
        });

        test("Regression: SECOND floors before the cast — a numeric cast ROUNDS, so :59.6 would answer 60", () => {
            expect(emitted(users.createdAt.atZone("UTC").second()).text)
                .toBe("floor(extract(second from (\"users\".\"created_at\" at time zone $1)))::int");
        });

        test("Regression: a date's shift casts back to date — `date + interval` answers a timestamp", () => {
            const compiled = emitted(users.born.plus(Duration.ofDays(1)));

            expect(compiled.text).toBe("(\"users\".\"born\" + $1::interval)::date");
            expect(compiled.parameters).toEqual(["P1D"]);
        });

        test("Regression: a negative shift SUBTRACTS the magnitude — Postgres reads an interval's sign per field", () => {
            const compiled = emitted(users.createdAt.plus(Duration.ofDays(-1)));

            expect(compiled.text).toBe("\"users\".\"created_at\" - $1::interval");
            expect(compiled.parameters).toEqual(["P1D"]);
        });
    });

    describe("numeric", () => {
        test("Regression: round(places) casts its receiver to numeric — the two-argument form exists for numeric alone", () => {
            expect(emitted(users.balance.round(2)).text).toBe("round(\"users\".\"balance\"::numeric, $1)");
        });

        test("the bare round emits the one-argument form and keeps the receiver's type", () => {
            expect(emitted(users.balance.round()).text).toBe("round(\"users\".\"balance\")");
        });
    });

    describe("functions, cases and aggregates", () => {
        test("coalesce emits its arguments in order", () => {
            expect(emitted(coalesce(users.name, "x")).text).toBe("coalesce(\"users\".\"name\", $1)");
        });

        test("a case emits its branches and the else arm", () => {
            expect(emitted(caseWhen(users.active.eq(true), "yes").else("no")).text)
                .toBe("case when \"users\".\"active\" = $1 then $2 else $3 end");
        });

        test("a distinct aggregate emits the keyword inside the call", () => {
            expect(emitted(count(users.email).distinct()).text).toBe("count(distinct \"users\".\"email\")");
        });

        test("a filtered aggregate emits its filter clause after the call", () => {
            expect(emitted(count().filter(users.active.eq(true))).text)
                .toBe("count(*) filter (where \"users\".\"active\" = $1)");
        });

        test("a window function emits its whole spec", () => {
            expect(emitted(rowNumber().over({ partitionBy: [users.plan], orderBy: [users.id.asc()] })).text)
                .toBe("row_number() over (partition by \"users\".\"plan\" order by \"users\".\"id\" asc)");
        });

        test("Regression: a bare count() windowed emits the star form — count() over (…) is a call the server refuses", () => {
            expect(emitted(count().over({})).text).toBe("count(*) over ()");
            expect(emitted(count().over({ partitionBy: [users.plan] })).text).toBe("count(*) over (partition by \"users\".\"plan\")");
        });

        test("a windowed count over a column keeps its argument", () => {
            expect(emitted(count(users.email).over({})).text).toBe("count(\"users\".\"email\") over ()");
        });
    });

    describe("arrays and patterns", () => {
        test("an array operator binds the whole comparand", () => {
            const compiled = emitted(users.tags.contains(["a"]));

            expect(compiled.text).toBe("\"users\".\"tags\" @> $1");
            expect(compiled.parameters).toEqual([["a"]]);
        });

        test("an escaped like pattern rides the plain operator, the escaping being in the VALUE", () => {
            const compiled = emitted(users.email.startsWith("a%"));

            expect(compiled.text).toBe("\"users\".\"email\" like $1");
            expect(compiled.parameters).toEqual(["a\\%%"]);
        });
    });

    describe("hand-written fragments", () => {
        test("a fragment splices into the SAME bind sequence as the statement around it", () => {
            const compiled = emitted(sql`lower(${users.email}) = ${"x"}`);

            expect(compiled.text).toBe("lower(\"users\".\"email\") = $1");
            expect(compiled.parameters).toEqual(["x"]);
        });

        const search = users.name.eq("match").or(users.email.eq("match"));

        test.each([
            ["OR before AND", sql`${search} and ${users.teamId.eq(1)}`, '("users"."name" = $1 or "users"."email" = $2) and ("users"."team_id" = $3)', ["match", "match", 1]],
            ["OR after AND", sql`${users.teamId.eq(1)} and ${search}`, '("users"."team_id" = $1) and ("users"."name" = $2 or "users"."email" = $3)', [1, "match", "match"]],
            ["OR after NOT", sql`not ${search}`, 'not ("users"."name" = $1 or "users"."email" = $2)', ["match", "match"]],
            ["AND before IS NULL", sql`${users.active.eq(true).and(users.email.eq("x"))} is null`, '("users"."active" = $1 and "users"."email" = $2) is null', [true, "x"]],
            ["addition before multiplication", sql`${users.loginCount.plus(1)} * ${2}`, '("users"."login_count" + $1) * $2', [1, 2]],
            ["NOT before equality", sql`${users.active.not()} = ${false}`, '(not "users"."active") = $1', [false]],
        ] as const)("Regression: interpolated %s preserves the expression's grouping", (_label, fragment, expectedText, expectedParameters) => {
            // Losing the OR's grouping lets one search branch bypass
            // a following tenant filter. Other operators need the same boundary.
            const compiled = emitted(fragment);

            expect(compiled.text).toBe(expectedText);
            expect(compiled.parameters).toEqual(expectedParameters);
        });

        test("interpolated NOT EXISTS stays inside a fragment's empty ANY comparison", () => {
            const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());
            const absent = notExists(builders.from(teams).select(teams.id).where(teams.id.eq(7)));
            const compiled = emitted(sql`${absent} = any(${[]})`);

            expect(compiled.text).toBe('(not exists (select "teams"."id" as "id" from "teams" where "teams"."id" = $1)) = any($2)');
            expect(compiled.parameters).toEqual([7, []]);
        });

        test("nested raw fragments inline SQL clauses while their expression interpolations remain grouped", () => {
            const where = sql`where ${search} and ${users.teamId.eq(1)}`;
            const compiled = emitted(sql`select ${users.id} from ${users} ${where}`);

            expect(compiled.text).toBe('select "users"."id" from "users" where ("users"."name" = $1 or "users"."email" = $2) and ("users"."team_id" = $3)');
            expect(compiled.parameters).toEqual(["match", "match", 1]);
        });

        test("a scalar subquery keeps its own parentheses and shares the surrounding bind sequence", () => {
            const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());
            const teamId = builders.from(teams).select(teams.id).where(teams.id.eq(7)).single();
            const compiled = emitted(sql`${1} + ${teamId} + ${2}`);

            expect(compiled.text).toBe('$1 + (select "teams"."id" as "id" from "teams" where "teams"."id" = $2) + $3');
            expect(compiled.parameters).toEqual([1, 7, 2]);
        });
    });

    describe("nodes the expression position cannot take", () => {
        test("an unknown node kind is refused, naming it", () => {
            expect(captureQueryBuildError(() => grammar.compileExpression({ kind: "nonsense" } as never)).message)
                .toContain("unknown expression node kind 'nonsense'");
        });

        test("a STRUCTURAL node is refused the same way — an order item is not an expression", () => {
            const orderItem = users.email.asc().node;

            expect(captureQueryBuildError(() => grammar.compileExpression(orderItem as never)).message)
                .toContain("unknown expression node kind 'order_item'");
        });
    });

    describe("expression shapes the helpers cannot produce, refused at the grammar", () => {
        test("a logical combination with no operand", () => {
            expect(captureQueryBuildError(() => grammar.compileExpression({ kind: "logical", operator: LogicalOperator.And, operands: [] })).message)
                .toContain("a logical combination needs at least one operand");
        });

        test("current_date is a keyword function — an argument is refused", () => {
            const call: ExpressionNode = { kind: "function", name: SqlFunctionName.CurrentDate, arguments: [users.id.node] };

            expect(captureQueryBuildError(() => grammar.compileExpression(call)).message).toContain("current_date takes no arguments");
        });

        test("an aggregate other than count with no argument, named", () => {
            const call: ExpressionNode = { kind: "aggregate", name: AggregateName.Sum, arguments: [], distinct: false, filter: null };

            expect(captureQueryBuildError(() => grammar.compileExpression(call)).message).toContain("sum() needs an argument");
        });

        test("a window call with no over clause, pointing at .over(...)", () => {
            const call: ExpressionNode = { kind: "window_function", name: WindowFunctionName.RowNumber, arguments: [], filter: null, over: null };

            expect(captureQueryBuildError(() => grammar.compileExpression(call)).message)
                .toContain("row_number() is a window call and needs .over(...) — a window specification, or a window declared on the query");
        });

        test("a preceding frame bound with no offset", () => {
            const call = windowedOverFrameStart({ kind: "frame_bound", bound: FrameBoundKind.Preceding, offset: null });

            expect(captureQueryBuildError(() => grammar.compileExpression(call)).message).toContain("a 'preceding' frame bound needs an offset");
        });

        test("a current-row frame bound carrying an offset", () => {
            const call = windowedOverFrameStart({ kind: "frame_bound", bound: FrameBoundKind.CurrentRow, offset: 1 });

            expect(captureQueryBuildError(() => grammar.compileExpression(call)).message).toContain("a 'current row' frame bound takes no offset");
        });

        test("a well-formed single-bound frame binds its offset and emits the bound after it — the end defaults to the current row", () => {
            const compiled = grammar.compileExpression(windowedOverFrameStart({ kind: "frame_bound", bound: FrameBoundKind.Preceding, offset: 2 }));

            expect(compiled.text).toBe("row_number() over (order by \"users\".\"id\" asc rows $1 preceding)");
            expect(compiled.parameters).toEqual([2]);
        });

        test("a row constructor with no item", () => {
            expect(captureQueryBuildError(() => grammar.compileExpression({ kind: "row", items: [] })).message)
                .toContain("a row constructor needs at least one item");
        });

        test("a case with no when branch", () => {
            expect(captureQueryBuildError(() => grammar.compileExpression({ kind: "case", branches: [], otherwise: null })).message)
                .toContain("a case expression needs at least one when branch");
        });

        test("a JSON path descending by no key", () => {
            const path: ExpressionNode = { kind: "json_path", expression: users.meta.node, path: [], asText: false };

            expect(captureQueryBuildError(() => grammar.compileExpression(path)).message).toContain("a JSON path needs at least one key");
        });

        test("a window's own structure — a spec, a name, a frame, a bound — cannot stand as an expression", () => {
            const spec: ExpressionNode = { kind: "window_spec", partitionBy: [], orderBy: [], frame: null };

            expect(captureQueryBuildError(() => grammar.compileExpression(spec)).message)
                .toContain("a 'window_spec' node is part of a window call and cannot stand as an expression");
        });
    });
});
