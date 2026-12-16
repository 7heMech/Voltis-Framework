import { describe, expect, test } from "bun:test";

import { AliasedExpression, Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { NullPlacement } from "#voltis/modules/Database/Query/Ast/NullPlacement";
import { PostgresDialect } from "#voltis/modules/Database/Sql/PostgresDialect";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { SPLICE_INTO } from "#voltis/modules/Database/Sql/SpliceProtocol";
import { SortDirection } from "#voltis/modules/Database/Query/Ast/SortDirection";
import { and } from "#voltis/modules/Database/Query/Helpers/and";
import { coalesce } from "#voltis/modules/Database/Query/Helpers/coalesce";
import { archive, teams, users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { or } from "#voltis/modules/Database/Query/Helpers/or";
import { sum } from "#voltis/modules/Database/Query/Helpers/sum";
import type { SpliceSink } from "#voltis/modules/Database/Sql/Types/SpliceSink";

/**
 * The expression core. Two rules here are load-bearing for the whole
 * builder and are pinned hardest: every operand passes through ONE
 * funnel (so a refusal added there closes every operator at once), and
 * an ASSIGNMENT is not a comparison (so `set x = null` means SQL NULL
 * while `x = null` is the silent-nothing bug the funnel refuses).
 */

const dialect = new PostgresDialect();

/** Built for its nodes alone: the subquery cases below never execute, so the default target refuses every call. */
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

function emptySink(): SpliceSink
{
    return { textPieces: [], parameters: [], declaredLock: null, encryptedParameters: [] };
}

describe("Expression", () => {
    describe("comparisons", () => {
        test("a value comparand BINDS, and the column contributes its own node on the left", () => {
            expect(users.email.eq("ada@example.com").node).toEqual({
                kind: "binary",
                operator: "=",
                left: { kind: "column", table: "users", column: "email", property: "email" },
                right: { kind: "bind", value: "ada@example.com", castTo: null },
            });
        });

        test("an EXPRESSION comparand contributes its node instead of binding", () => {
            const condition = users.email.eq(users.name as never);

            expect(condition.node).toMatchObject({ right: { kind: "column", column: "name" } });
        });

        test("the referenced aliases are the union of both sides, in first-seen order", () => {
            expect(users.email.eq(teams.name as never).referencedAliases).toEqual(["users", "teams"]);
        });

        test("comparing against a column of the same table adds no second alias", () => {
            expect(users.email.eq(users.name as never).referencedAliases).toEqual(["users"]);
        });

        test("a comparison is a boolean expression in the boolean family, and is never never-null", () => {
            const condition = users.email.eq("a");

            expect(condition.family).toBe(ColumnFamily.Boolean);
            expect(condition.isNeverNull).toBe(false);
        });
    });

    describe("the operand funnel refuses what a comparison cannot mean", () => {
        test.each([
            ["eq", (): unknown => users.name.eq(null as never)],
            ["ne", (): unknown => users.name.ne(null as never)],
            ["gt", (): unknown => users.loginCount.gt(null as never)],
            ["between", (): unknown => users.loginCount.between(null as never, 5)],
            ["plus", (): unknown => users.loginCount.plus(null as never)],
            ["like", (): unknown => users.email.like(null as never)],
            ["concat", (): unknown => users.email.concat(null as never)],
        ])("%s refuses a null operand, and the message names the operators that DO mean null", (_label, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain("a null operand makes the expression unknown for every row");
            expect(error.message).toContain("isNull() / isNotNull()");
            expect(error.message).toContain("isDistinctFrom() / isNotDistinctFrom()");
            expect(error.message).toContain("coalesce()");
        });

        test("the null-safe pair is the one position that means null, and binds it", () => {
            expect(users.name.isDistinctFrom(null).node).toMatchObject({
                operator: "is distinct from",
                right: { kind: "bind", value: null },
            });
            expect(users.name.isNotDistinctFrom(null).node).toMatchObject({ operator: "is not distinct from" });
        });

        test.each([
            ["undefined", undefined, "undefined is not a database value", "use null for SQL NULL"],
            ["a promise", Promise.resolve("x"), "a Promise is not a database value", "await it before binding"],
            ["a class instance", new Map(), "an instance of a class is not a database value", "an ordering, a builder or another class instance"],
        ])("%s is refused by the value domain, naming what it is and the remedy", (_label, value, whatPhrase, remedyPhrase) => {
            const error = captureQueryBuildError(() => users.email.eq(value as never));

            expect(error.message).toContain(whatPhrase);
            expect(error.message).toContain(remedyPhrase);
        });

        test("an ORDERING is refused as an operand — it is a class instance, not a value", () => {
            const error = captureQueryBuildError(() => users.email.eq(users.email.asc() as never));

            expect(error.message).toContain("is not a database value");
        });

        test("an ENCRYPTED operand is refused on every operator that funnels, naming the column", () => {
            const error = captureQueryBuildError(() => users.email.eq(users.journal as never));

            expect(error.message).toContain("the encrypted column 'journal' of 'users' cannot be an operand");
            expect(error.message).toContain("the database holds only its ciphertext");
        });

        test.each([
            ["concat", (): unknown => users.email.concat(users.journal as never)],
            ["like", (): unknown => users.email.like(users.journal as never)],
            ["ne", (): unknown => users.email.ne(users.journal as never)],
        ])("%s refuses the encrypted operand through the same funnel", (_label, work) => {
            expect(captureQueryBuildError(work).message).toContain("cannot be an operand");
        });

        test("a bare value operand of the right kind passes — the funnel refuses kinds, not what the text says", () => {
            expect(users.email.eq("\u{1F642} and more").node).toMatchObject({ right: { kind: "bind", value: "\u{1F642} and more" } });
        });

        test("Regression: a string holding a lone surrogate is refused at the funnel — it has no UTF-8 form, and was sent a byte short", () => {
            const error = captureQueryBuildError(() => users.email.eq("a\uD800b"));

            expect(error.message).toContain("a string holding a lone surrogate is not a database value");
            expect(error.message).toContain("has no UTF-8 form");
        });
    });

    describe("assignment is not comparison", () => {
        test("Regression: assigning null binds SQL NULL, while COMPARING against null stays refused", () => {
            // A write means the column becomes NULL; a comparison
            // against NULL is unknown for every row. One funnel served
            // both, so `set x = null` — which three of the module's own
            // messages instruct — was refused.
            expect(Expression.valueNodeFor(users.name, null)).toEqual({ kind: "bind", value: null, castTo: null });
            expect(captureQueryBuildError(() => users.name.eq(null as never)).message).toContain("a null operand makes the expression unknown");
        });

        test("every other value assigns exactly as it compares", () => {
            expect(Expression.valueNodeFor(users.email, "ada@example.com")).toEqual({ kind: "bind", value: "ada@example.com", castTo: null });
        });

        test("undefined stays refused on the assignment route — absence is never SQL NULL", () => {
            const error = captureQueryBuildError(() => Expression.valueNodeFor(users.email, undefined));

            expect(error.message).toContain("undefined is not a database value");
        });

        test("an ALIASED expression cannot be assigned as a value, and the refusal names the alias", () => {
            const error = captureQueryBuildError(() => Expression.valueNodeFor(users.loginCount, sum(users.loginCount).as("total")));

            expect(error.message).toContain("an aliased expression cannot be assigned as a value — as('total') names a selected column");
            expect(error.message).toContain("assign the expression itself");
        });

        test.each([
            ["a table reference", (): unknown => Expression.valueNodeFor(users.email, users)],
            ["a column set", (): unknown => Expression.valueNodeFor(users.email, users.$except(users.email))],
        ])("%s is refused as a value, pointing at single() for a scalar subquery", (_label, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain("a query object cannot be assigned as a value");
            expect(error.message).toContain("single()");
        });
    });

    describe("in() and notIn()", () => {
        test("a list binds as ONE array parameter rather than N binds", () => {
            expect(users.email.in(["a", "b"]).node).toEqual({
                kind: "in_list",
                expression: { kind: "column", table: "users", column: "email", property: "email" },
                list: { kind: "bind", value: ["a", "b"], castTo: null },
                negated: false,
            });
        });

        test("notIn() is the same shape, negated", () => {
            expect(users.email.notIn(["a"]).node).toMatchObject({ negated: true });
        });

        test("an EMPTY list is accepted and binds an empty array — the server answers false, which is the honest result", () => {
            expect(users.email.in([]).node).toMatchObject({ list: { kind: "bind", value: [] } });
        });

        test.each([
            ["in", 1, (): unknown => users.email.in(["a", null as never])],
            ["notIn", 0, (): unknown => users.email.notIn([null as never])],
        ])("%s() refuses a null element, naming its position and the operator that means it", (verb, position, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain(`the list given to ${verb}() holds null at position ${position}`);
            expect(error.message).toContain("a null never matches in a list; test for it with isNull() instead");
        });

        test("a list holding a non-value is refused by the domain, before anything binds", () => {
            const error = captureQueryBuildError(() => users.email.in([Promise.resolve("x") as never]));

            expect(error.message).toContain("an array holding a non-value element is not a database value");
        });

        test("a single-column subquery over a plaintext column builds an in_subquery node carrying the statement", () => {
            const condition = users.email.in(builders.from(users).select(users.email).single());

            expect(condition.node).toMatchObject({
                kind: "in_subquery",
                expression: { kind: "column", table: "users", column: "email" },
                statement: { kind: "select" },
                negated: false,
            });
            expect(users.email.notIn(builders.from(users).select(users.email).single()).node).toMatchObject({ kind: "in_subquery", negated: true });
            expect(condition.referencedAliases).toEqual(["users"]);
        });

        test.each([
            ["in", (): unknown => users.email.in(builders.from(users).select(users.journal).single() as never)],
            ["notIn", (): unknown => users.email.notIn(builders.from(users).select(users.journal).single() as never)],
        ])("%s() refuses a subquery whose one selected column is encrypted — a plaintext matched against tokens finds nothing", (verb, work) => {
            // The left-hand column is plaintext, so the comparable
            // guard passes and the refusal is the subquery guard's own:
            // it reads the family of the statement's one projected item.
            const error = captureQueryBuildError(work);

            expect(error.message).toContain(`${verb}() cannot match against a subquery that selects an encrypted column`);
            expect(error.message).toContain("no plaintext would ever match; read the rows and compare in the application");
        });
    });

    describe("isNull() and isNotNull()", () => {
        test("each emits its unary operator over the expression's own node", () => {
            expect(users.name.isNull().node).toEqual({
                kind: "unary",
                operator: "is null",
                operand: { kind: "column", table: "users", column: "name", property: "name" },
            });
            expect(users.name.isNotNull().node).toMatchObject({ operator: "is not null" });
        });

        test("they are available on a NON-nullable column too — a runtime guard would refuse a legal, if pointless, query", () => {
            expect(users.email.isNull().node).toMatchObject({ operator: "is null" });
        });
    });

    describe("not(), isTrue() and isFalse() wrap a condition in a unary operator", () => {
        test.each([
            ["not", "not", (): { readonly node: unknown; readonly referencedAliases: readonly string[] } => users.active.eq(true).not()],
            ["isTrue", "is true", (): { readonly node: unknown; readonly referencedAliases: readonly string[] } => users.active.isTrue()],
            ["isFalse", "is false", (): { readonly node: unknown; readonly referencedAliases: readonly string[] } => users.active.isFalse()],
        ])("%s() emits %p over the expression's own node and keeps its references", (_label, operator, build) => {
            const condition = build();

            expect(condition.node).toMatchObject({ kind: "unary", operator });
            expect((condition.node as { readonly operand: { readonly kind: string } }).operand.kind).toMatch(/^(binary|column)$/);
            expect(condition.referencedAliases).toEqual(["users"]);
        });

        test("isTrue() over a nullable boolean answers false for NULL — the three-valued gap `= true` leaves open", () => {
            // `x is true` is false for NULL; `x = true` is unknown. The
            // node records the operator so the grammar emits the former.
            expect(users.active.isTrue().node).toMatchObject({ operator: "is true", operand: users.active.node });
        });
    });

    describe("ordering", () => {
        test("asc() and desc() build an order item over the expression's node", () => {
            expect(users.email.asc().node).toEqual({
                kind: "order_item",
                expression: { kind: "column", table: "users", column: "email", property: "email" },
                direction: SortDirection.Ascending,
                nulls: null,
                isNeverNull: false,
                temporalKind: null,
            });
            expect(users.email.desc().node.direction).toBe(SortDirection.Descending);
        });

        test("the never-null fact travels from the expression onto the order item", () => {
            expect(coalesce(users.name, "unknown").asc().node.isNeverNull).toBe(true);
            expect(users.name.asc().node.isNeverNull).toBe(false);
        });

        test("a COLUMN reference is never-null only through the declaration, never on the expression itself", () => {
            // A column carries no nullability of its own: the keyset
            // guard resolves a column's from the declaration and the
            // join shape, because an outer join makes a NOT NULL column
            // null in the result being walked. Only a derived
            // expression can promise otherwise.
            expect(users.id.isNeverNull).toBe(false);
            expect(users.id.asc().node.isNeverNull).toBe(false);
        });

        test("nullsFirst() and nullsLast() set the placement without changing the direction", () => {
            expect(users.name.asc().nullsFirst().node).toMatchObject({ direction: SortDirection.Ascending, nulls: NullPlacement.First });
            expect(users.name.desc().nullsLast().node).toMatchObject({ direction: SortDirection.Descending, nulls: NullPlacement.Last });
        });

        test("an ordering carries the aliases its expression referenced", () => {
            expect(users.email.asc().referencedAliases).toEqual(["users"]);
        });
    });

    describe("as()", () => {
        test("names the output key and copies the expression's runtime facts", () => {
            const aliased = users.loginCount.as("logins");

            expect(aliased.$as).toBe("logins");
            expect(aliased.node).toBe(users.loginCount.node);
            expect(aliased.family).toBe(users.loginCount.family);
            expect(aliased.decode).toBe(users.loginCount.decode);
            expect(aliased.isNeverNull).toBe(users.loginCount.isNeverNull);
        });

        test("an aliased expression is NOT an Expression — it names a selected column and cannot be composed further", () => {
            const aliased = users.email.as("e");

            expect(aliased).toBeInstanceOf(AliasedExpression);
            expect(aliased).not.toBeInstanceOf(Expression);
        });

        test.each([
            ["an empty alias", ""],
            ["an alias holding NUL", "a\x00b"],
        ])("%s is refused", (_label, aliasName) => {
            expect(captureQueryBuildError(() => users.email.as(aliasName)).message)
                .toContain("an output alias must be a non-empty name without NUL characters");
        });

        test("'__proto__' is refused by its own guard — assigned on a row it would set the prototype, not a key", () => {
            const error = captureQueryBuildError(() => users.email.as("__proto__"));

            expect(error.message).toContain("an output alias cannot be '__proto__'");
            expect(error.message).toContain("it sets the prototype, not a property");
        });

        test("'constructor' is allowed — it lands as an ordinary own property", () => {
            expect(users.email.as("constructor").$as).toBe("constructor");
        });
    });

    describe("boolean combination flattens only its own operator", () => {
        test("and() inside and() flattens into one operand list", () => {
            const combined = and(users.active.eq(true), and(users.email.eq("a"), users.name.isNull()));

            expect(combined.node).toMatchObject({ kind: "logical", operator: "and" });
            expect(combined.node.kind === "logical" && combined.node.operands.length).toBe(3);
        });

        test("or() inside and() is kept nested — flattening it would change what the query means", () => {
            const combined = and(users.active.eq(true), or(users.email.eq("a"), users.name.isNull()));

            expect(combined.node.kind === "logical" && combined.node.operands.length).toBe(2);
            expect(combined.node.kind === "logical" && combined.node.operands[1]).toMatchObject({ kind: "logical", operator: "or" });
        });

        test("the combined condition carries every operand's aliases", () => {
            expect(and(users.active.eq(true), archive.email.eq("a")).referencedAliases).toEqual(["users", "archive"]);
        });
    });

    describe("mergeAliases()", () => {
        test("unions in first-seen order and de-duplicates", () => {
            expect(Expression.mergeAliases(["a", "b"], ["b", "c"], ["a"])).toEqual(["a", "b", "c"]);
        });

        test("empty lists contribute nothing", () => {
            expect(Expression.mergeAliases([], ["a"], [])).toEqual(["a"]);
        });
    });

    describe("describeEncrypted()", () => {
        test("names a column reference by column and table", () => {
            expect(Expression.describeEncrypted(users.journal)).toBe("the encrypted column 'journal' of 'users'");
        });

        test("falls back to a generic phrase for a value that is not a column reference", () => {
            expect(Expression.describeEncrypted(users.loginCount.plus(1))).toBe("an encrypted column's value");
        });
    });

    describe("the splice protocol", () => {
        test("an expression writes its own text and pushes its binds into the sink it is given", () => {
            const sink = emptySink();

            users.email.eq("x")[SPLICE_INTO](sink, dialect);

            expect(sink.textPieces.join("")).toBe("(\"users\".\"email\" = $1)");
            expect(sink.parameters).toEqual(["x"]);
        });

        test("the numbering CONTINUES the sink's — one statement, one bind sequence", () => {
            const sink = emptySink();

            sink.parameters.push("already-bound");
            users.email.eq("x")[SPLICE_INTO](sink, dialect);

            expect(sink.textPieces.join("")).toBe("(\"users\".\"email\" = $2)");
            expect(sink.parameters).toEqual(["already-bound", "x"]);
        });
    });
});
