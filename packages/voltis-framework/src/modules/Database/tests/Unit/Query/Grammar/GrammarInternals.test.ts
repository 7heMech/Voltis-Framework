import { describe, expect, test } from "bun:test";

import { BinaryOperator } from "@voltis/modules/Database/Query/Ast/BinaryOperator";
import { ClosedVocabulary } from "@voltis/modules/Database/Query/Grammar/Internal/ClosedVocabulary";
import { LogicalOperator } from "@voltis/modules/Database/Query/Ast/LogicalOperator";
import { NodeEquality } from "@voltis/modules/Database/Query/Grammar/Internal/NodeEquality";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { PostgresQueryGrammar } from "@voltis/modules/Database/Query/Grammar/PostgresQueryGrammar";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryGrammarResolver } from "@voltis/modules/Database/Query/Grammar/QueryGrammarResolver";
import { ScopeStack } from "@voltis/modules/Database/Query/Grammar/ScopeStack";
import { StatementEmission } from "@voltis/modules/Database/Query/Grammar/Internal/StatementEmission";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { SpliceSink } from "@voltis/modules/Database/Sql/Types/SpliceSink";

/**
 * The grammar's internals: the vocabulary gate every operator and
 * keyword passes, node equality, the emission sink's bind discipline
 * and the resolver's memo. The vocabulary gate is what makes "no
 * caller-supplied string reaches SQL text" true rather than hoped —
 * an operator is only emitted if it is a member of its own closed set.
 */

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

describe("ClosedVocabulary", () => {
    test("a declared member is returned as itself, so the check sits inline in the emitter", () => {
        expect(ClosedVocabulary.require(BinaryOperator, BinaryOperator.Equal, "binary operator")).toBe(BinaryOperator.Equal);
    });

    test("a value outside the vocabulary is refused, naming what it was meant to be", () => {
        const error = captureQueryBuildError(() => ClosedVocabulary.require(BinaryOperator, "; drop table users" as never, "binary operator"));

        expect(error.message).toContain("is not a binary operator the grammar can emit");
    });

    test.each([
        ["an inherited method name", "toString"],
        ["a prototype key", "__proto__"],
        ["a constructor key", "constructor"],
    ])("%s is refused — membership is by VALUE, so no inherited key can pass as one", (_label, probe) => {
        expect(captureQueryBuildError(() => ClosedVocabulary.require(BinaryOperator, probe as never, "binary operator")).message)
            .toContain("is not a binary operator the grammar can emit");
    });

    test("every declared member of a vocabulary passes its own gate", () => {
        for (const member of Object.values(LogicalOperator))
        {
            expect(ClosedVocabulary.require(LogicalOperator, member, "logical operator")).toBe(member);
        }
    });

    test("the member set is memoised per vocabulary OBJECT, so repeated checks cost one walk", () => {
        const first = ClosedVocabulary.require(BinaryOperator, BinaryOperator.Equal, "binary operator");
        const second = ClosedVocabulary.require(BinaryOperator, BinaryOperator.Equal, "binary operator");

        expect(first).toBe(second);
    });
});

describe("NodeEquality", () => {
    test("two structurally identical nodes are equal", () => {
        expect(NodeEquality.equal(users.email.node, { ...users.email.node })).toBe(true);
    });

    test("nodes differing in any field are not", () => {
        expect(NodeEquality.equal(users.email.node, users.name.node)).toBe(false);
    });

    test("a difference nested inside an operand is found", () => {
        expect(NodeEquality.equal(users.email.eq("a").node, users.email.eq("b").node)).toBe(false);
    });

    test("arrays compare element-wise and by length", () => {
        expect(NodeEquality.equal(users.email.in(["a"]).node, users.email.in(["a"]).node)).toBe(true);
        expect(NodeEquality.equal(users.email.in(["a"]).node, users.email.in(["a", "b"]).node)).toBe(false);
    });

    test("primitives compare by value, and null is its own value", () => {
        expect(NodeEquality.equal(null, null)).toBe(true);
        expect(NodeEquality.equal(null, undefined)).toBe(false);
        expect(NodeEquality.equal(1, "1")).toBe(false);
    });

    test("a hidden key never stands in for a visible one, whichever side asks", () => {
        // Regression: the key check counted both sides' visible keys, then
        // asked only whether the right side owned each of the left's,
        // hidden or not, so this pair matched one way round only.
        const hidingA = Object.defineProperty({ b: 2 } as Record<string, unknown>, "a", { value: 1, enumerable: false });

        expect([NodeEquality.equal({ a: 1 }, hidingA), NodeEquality.equal(hidingA, { a: 1 })]).toEqual([false, false]);
    });
});

describe("StatementEmission", () => {
    test("a bind pushes its value BEFORE its placeholder, so the number is the position", () => {
        const sink = emptySink();
        const emission = new StatementEmission(sink, ScopeStack.unrestricted(), new PostgresDialect());

        emission.bind("first");
        emission.bind("second");

        expect(sink.textPieces.join("")).toBe("$1$2");
        expect(sink.parameters).toEqual(["first", "second"]);
    });

    test("an encrypted mark records the position of the bind just written", () => {
        const sink = emptySink();
        const emission = new StatementEmission(sink, ScopeStack.unrestricted(), new PostgresDialect());

        emission.bind("plaintext");
        emission.recordEncryptedParameter({ purpose: "p", plaintextKind: "text" });

        expect(sink.encryptedParameters).toEqual([{ index: 1, encryption: { purpose: "p", plaintextKind: "text" } }]);
    });

    test("the FIRST lock recorded wins — a spliced lock cannot overwrite the statement's own", () => {
        const sink = emptySink();
        const emission = new StatementEmission(sink, ScopeStack.unrestricted(), new PostgresDialect());

        emission.recordDeclaredLock("update");
        emission.recordDeclaredLock("share");

        expect(sink.declaredLock).toEqual({ strength: "update" });
    });
});

describe("QueryGrammarResolver", () => {
    test("resolves the Postgres grammar for the Postgres dialect", () => {
        expect(QueryGrammarResolver.resolve(new PostgresDialect())).toBeInstanceOf(PostgresQueryGrammar);
    });

    test("memoises per dialect INSTANCE, so one connection entry shares one grammar", () => {
        const dialect = new PostgresDialect();

        expect(QueryGrammarResolver.resolve(dialect)).toBe(QueryGrammarResolver.resolve(dialect));
    });

    test("a second dialect instance gets its own grammar rather than the first's", () => {
        expect(QueryGrammarResolver.resolve(new PostgresDialect())).not.toBe(QueryGrammarResolver.resolve(new PostgresDialect()));
    });

    test("a dialect the builder has no grammar for is refused, naming what the builder compiles for", () => {
        const foreign = { parameterPlaceholder: (): string => "?", escapeIdentifier: (name: string): string => name };

        expect(captureQueryBuildError(() => QueryGrammarResolver.resolve(foreign as never)).message)
            .toContain("no query grammar exists for this SQL dialect");
    });
});
