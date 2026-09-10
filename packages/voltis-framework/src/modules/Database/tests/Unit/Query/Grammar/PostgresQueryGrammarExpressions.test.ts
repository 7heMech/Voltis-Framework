import { describe, expect, test } from "bun:test";

import { Duration } from "@voltis/modules/DateTime/Duration";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryGrammarResolver } from "@voltis/modules/Database/Query/Grammar/QueryGrammarResolver";
import { caseWhen } from "@voltis/modules/Database/Query/Helpers/caseWhen";
import { cast } from "@voltis/modules/Database/Query/Helpers/cast";
import { coalesce } from "@voltis/modules/Database/Query/Helpers/coalesce";
import { count } from "@voltis/modules/Database/Query/Helpers/count";
import { rowNumber } from "@voltis/modules/Database/Query/Helpers/rowNumber";
import { sql } from "@voltis/modules/Database/Query/Helpers/sql";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { tsQuery } from "@voltis/modules/Database/Query/Helpers/tsQuery";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";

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
});
