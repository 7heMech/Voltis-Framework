import { describe, expect, test } from "bun:test";

import { ExplainPlanParser } from "#voltis/modules/Database/Query/Execution/ExplainPlanParser";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";

/**
 * The server's JSON explain output into a typed plan. What matters is
 * that it is HONEST about what it does not know: a key the parser has
 * no field for is preserved under `extra` rather than dropped, an
 * absent or non-finite number reads `null` rather than being coerced,
 * and a shape that is not an explain plan at all is refused rather
 * than half-parsed.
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

    throw new Error("expected the parse to throw QueryBuildError, but it returned");
}

describe("ExplainPlanParser", () => {
    describe("the shapes the server sends", () => {
        test("the array form the server actually returns is parsed", () => {
            const plan = ExplainPlanParser.parse([{ Plan: { "Node Type": "Seq Scan", "Total Cost": 12.5, "Plan Rows": 3, "Relation Name": "users" } }]);

            expect(plan.plan.nodeType).toBe("Seq Scan");
            expect(plan.plan.totalCost).toBe(12.5);
            expect(plan.plan.planRows).toBe(3);
            expect(plan.plan.relationName).toBe("users");
        });

        test("a bare object root is parsed the same way", () => {
            expect(ExplainPlanParser.parse({ Plan: { "Node Type": "Seq Scan" } }).plan.nodeType).toBe("Seq Scan");
        });

        test("child plans recurse under `plans`, in order", () => {
            const plan = ExplainPlanParser.parse([
                { Plan: { "Node Type": "Hash Join", Plans: [{ "Node Type": "Seq Scan" }, { "Node Type": "Index Scan" }] } },
            ]);

            expect(plan.plan.plans.map((child) => child.nodeType)).toEqual(["Seq Scan", "Index Scan"]);
        });

        test("a leaf node has an empty child list, never a missing one", () => {
            expect(ExplainPlanParser.parse([{ Plan: { "Node Type": "Seq Scan" } }]).plan.plans).toEqual([]);
        });

        test("analyze timings and triggers are carried when the server sends them", () => {
            const plan = ExplainPlanParser.parse([
                { Plan: { "Node Type": "Insert" }, "Planning Time": 0.2, "Execution Time": 1.5, Triggers: [{ "Trigger Name": "t" }] },
            ]);

            expect(plan.planningTimeMs).toBe(0.2);
            expect(plan.executionTimeMs).toBe(1.5);
            expect(plan.triggers).toEqual([{ "Trigger Name": "t" }]);
        });

        test("without them each reads null rather than a guessed zero", () => {
            const plan = ExplainPlanParser.parse([{ Plan: { "Node Type": "Seq Scan" } }]);

            expect(plan.planningTimeMs).toBeNull();
            expect(plan.executionTimeMs).toBeNull();
            expect(plan.triggers).toBeNull();
        });
    });

    describe("the fields it knows", () => {
        test("an absent field reads null, never zero or an empty string", () => {
            const plan = ExplainPlanParser.parse([{ Plan: { "Node Type": "Seq Scan" } }]);

            expect(plan.plan.totalCost).toBeNull();
            expect(plan.plan.relationName).toBeNull();
            expect(plan.plan.sortKey).toBeNull();
        });

        test("a non-finite or non-numeric cost reads null rather than NaN", () => {
            expect(ExplainPlanParser.parse([{ Plan: { "Node Type": "Seq Scan", "Total Cost": "NaN" } }]).plan.totalCost).toBeNull();
        });

        test("a sort key of strings is carried; a mixed list is not a sort key and reads null", () => {
            expect(ExplainPlanParser.parse([{ Plan: { "Node Type": "Sort", "Sort Key": ["a", "b"] } }]).plan.sortKey).toEqual(["a", "b"]);
            expect(ExplainPlanParser.parse([{ Plan: { "Node Type": "Sort", "Sort Key": ["a", 1] } }]).plan.sortKey).toBeNull();
        });

        test("a node with no type reads Unknown, so the plan is still walkable", () => {
            expect(ExplainPlanParser.parse([{ Plan: { "Total Cost": 1 } }]).plan.nodeType).toBe("Unknown");
        });
    });

    describe("keys the parser has no field for", () => {
        test("are preserved under `extra`, camel-cased", () => {
            expect(ExplainPlanParser.parse([{ Plan: { "Node Type": "Seq Scan", "Weird Thing": "x" } }]).plan.extra)
                .toEqual({ weirdThing: "x" });
        });

        test("a key holding punctuation camel-cases without losing its content", () => {
            expect(ExplainPlanParser.parse([{ Plan: { "Node Type": "Seq Scan", "I/O Read Time": 1.5 } }]).plan.extra)
                .toEqual({ iOReadTime: 1.5 });
        });

        test("a plan carrying only known keys has an empty extra", () => {
            expect(ExplainPlanParser.parse([{ Plan: { "Node Type": "Seq Scan" } }]).plan.extra).toEqual({});
        });

        test("a '__proto__' key from the server lands as DATA and never reaches Object.prototype", () => {
            const parsed = ExplainPlanParser.parse([{ Plan: { "Node Type": "Seq Scan", "__proto__": { polluted: true } } }]);

            expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
            expect(parsed.plan.nodeType).toBe("Seq Scan");
        });
    });

    describe("shapes that are not an explain plan", () => {
        test.each([
            ["null", null],
            ["an empty array", []],
            ["an object with no Plan", [{}]],
            ["a string", "nope"],
            ["a number", 5],
        ])("%s is refused, naming the shape it expected", (_label, output) => {
            expect(captureQueryBuildError(() => ExplainPlanParser.parse(output)).message)
                .toContain("explain returned an unexpected shape — expected a JSON plan holding a 'Plan' object");
        });

        test("a CHILD plan that is not an object is refused by the node parser, not the root check — the root was well-formed", () => {
            const output = [{ Plan: { "Node Type": "Hash Join", Plans: [{ "Node Type": "Seq Scan" }, 42] } }];

            expect(captureQueryBuildError(() => ExplainPlanParser.parse(output)).message)
                .toContain("explain returned a plan node that is not an object");
        });
    });
});
