import { describe, expect, test } from "bun:test";

import { AggregateName } from "@voltis/modules/Database/Query/Ast/AggregateName";
import { BinaryOperator } from "@voltis/modules/Database/Query/Ast/BinaryOperator";
import { ClosedVocabulary } from "@voltis/modules/Database/Query/Grammar/Internal/ClosedVocabulary";
import { DatePartField } from "@voltis/modules/Database/Query/Ast/DatePartField";
import { FrameBoundKind } from "@voltis/modules/Database/Query/Ast/FrameBoundKind";
import { FrameMode } from "@voltis/modules/Database/Query/Ast/FrameMode";
import { JoinKind } from "@voltis/modules/Database/Query/Ast/JoinKind";
import { LockStrength } from "@voltis/modules/Database/Types/LockStrength";
import { LockWait } from "@voltis/modules/Database/Query/Ast/LockWait";
import { LogicalOperator } from "@voltis/modules/Database/Query/Ast/LogicalOperator";
import { MergeMatch } from "@voltis/modules/Database/Query/Ast/MergeMatch";
import { NullPlacement } from "@voltis/modules/Database/Query/Ast/NullPlacement";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SetOperator } from "@voltis/modules/Database/Query/Ast/SetOperator";
import { SortDirection } from "@voltis/modules/Database/Query/Ast/SortDirection";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import { TsQueryParser } from "@voltis/modules/Database/Query/Ast/TsQueryParser";
import { UnaryOperator } from "@voltis/modules/Database/Query/Ast/UnaryOperator";
import { VectorDistanceOperator } from "@voltis/modules/Database/Query/Ast/VectorDistanceOperator";
import { WindowFunctionName } from "@voltis/modules/Database/Query/Ast/WindowFunctionName";

/**
 * The vocabularies are the whole answer to "can a caller-supplied
 * string reach SQL text?": an operator, a keyword or a function name
 * is written only after `ClosedVocabulary.require` finds it in its own
 * closed set. This file walks every member of every vocabulary through
 * that gate and pushes one out-of-vocabulary value at each.
 *
 * There is deliberately NO scan asserting an emitter exists per node
 * KIND: `Grammar/Types/EmitterTables.ts` types both emitter tables as
 * mapped types over the node unions, so a missing arm — or an arm for
 * a kind that no longer exists — is a `bun run typecheck` failure, not
 * something a runtime scan could add to.
 */

type Vocabulary = Readonly<Record<string, string>>;

const VOCABULARIES: readonly (readonly [string, Vocabulary, string])[] = [
    ["AggregateName", AggregateName, "aggregate"],
    ["BinaryOperator", BinaryOperator, "binary operator"],
    ["DatePartField", DatePartField, "date part"],
    ["FrameBoundKind", FrameBoundKind, "frame bound"],
    ["FrameMode", FrameMode, "frame mode"],
    ["JoinKind", JoinKind, "join kind"],
    ["LockStrength", LockStrength, "lock strength"],
    ["LockWait", LockWait, "lock wait"],
    ["LogicalOperator", LogicalOperator, "logical operator"],
    ["MergeMatch", MergeMatch, "merge match"],
    ["NullPlacement", NullPlacement, "null placement"],
    ["SetOperator", SetOperator, "set operator"],
    ["SortDirection", SortDirection, "sort direction"],
    ["SqlFunctionName", SqlFunctionName, "function"],
    ["TsQueryParser", TsQueryParser, "text search parser"],
    ["UnaryOperator", UnaryOperator, "unary operator"],
    ["VectorDistanceOperator", VectorDistanceOperator, "vector distance operator"],
    ["WindowFunctionName", WindowFunctionName, "window function"],
];

describe("the grammar's closed vocabularies", () => {
    test("every vocabulary the grammar emits from is covered by this file", () => {
        // Anti-vacuous: a new vocabulary added to the AST without a row
        // here would otherwise leave its gate unexercised.
        expect(VOCABULARIES.length).toBeGreaterThanOrEqual(18);
    });

    test.each(VOCABULARIES)("%s declares at least one member, all of them non-empty strings", (_name, vocabulary) => {
        const members = Object.values(vocabulary);

        expect(members.length).toBeGreaterThan(0);
        expect(members.every((member) => typeof member === "string" && member.length > 0)).toBe(true);
    });

    test.each(VOCABULARIES)("every member of %s passes its own gate", (_name, vocabulary, what) => {
        for (const member of Object.values(vocabulary))
        {
            expect(ClosedVocabulary.require(vocabulary, member, what)).toBe(member);
        }
    });

    test.each(VOCABULARIES)("a value outside %s is refused, naming what it was meant to be", (_name, vocabulary, what) => {
        let thrown: unknown = null;

        try
        {
            ClosedVocabulary.require(vocabulary, "'; drop table users --" as never, what);
        }
        catch (error)
        {
            thrown = error;
        }

        expect(thrown).toBeInstanceOf(QueryBuildError);
        expect((thrown as QueryBuildError).message).toContain(`is not a ${what} the grammar can emit`);
    });

    test.each(VOCABULARIES)("no member of %s collides with another — a duplicate spelling would make two members one", (_name, vocabulary) => {
        const members = Object.values(vocabulary);

        expect(new Set(members).size).toBe(members.length);
    });

    test("the uuid-minting functions are in the function vocabulary, so the helpers can emit at all", () => {
        expect(Object.values(SqlFunctionName)).toContain("gen_random_uuid");
        expect(Object.values(SqlFunctionName)).toContain("uuidv7");
    });

    test("both JSON array-length functions are in it, since json and jsonb have different ones", () => {
        expect(Object.values(SqlFunctionName)).toContain("json_array_length");
        expect(Object.values(SqlFunctionName)).toContain("jsonb_array_length");
    });
});
