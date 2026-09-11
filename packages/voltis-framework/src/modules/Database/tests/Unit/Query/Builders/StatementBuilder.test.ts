import { describe, expect, test } from "bun:test";

import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { RecordingQueryTarget, driverResult } from "@voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { StatementBuilder } from "@voltis/modules/Database/Query/Builders/StatementBuilder";
import { UnrestrictedWriteError } from "@voltis/modules/Database/Errors/UnrestrictedWriteError";
import { archive, teams } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import type { QueryBuilderDependencies } from "@voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { StatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";

/**
 * The base every builder shares: explain, the two dump surfaces and
 * `conjoin`. `explain()`'s options are the interesting part — it is a
 * DEBUGGING verb that can perform a write, so the opt-in is explicit
 * and its guard reads the statement's derived nature rather than its
 * top-level kind.
 */

const PLAN_ROW = { "QUERY PLAN": [{ Plan: { "Node Type": "Seq Scan" } }] };

function harness(): { readonly target: RecordingQueryTarget; readonly builders: QueryBuilderFactory }
{
    const target = new RecordingQueryTarget();

    target.scriptDefaultResult(driverResult([PLAN_ROW as never], ["QUERY PLAN"]));

    return { target, builders: new QueryBuilderFactory(buildQueryBuilderDependencies(target)) };
}

async function captureRejection(work: () => Promise<unknown>): Promise<Error>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        return thrown as Error;
    }

    throw new Error("expected the call to reject, but it resolved");
}

/** A builder whose statement IS an explain — nothing in the module builds one, so the guard is reached only this way. */
class ExplainingBuilder extends StatementBuilder
{
    public constructor(dependencies: QueryBuilderDependencies)
    {
        super(dependencies);
    }

    protected compile(): never
    {
        throw new Error("never compiled — the explain guard fires first");
    }

    protected statementNode(): StatementNode
    {
        return { kind: "explain", statement: { kind: "truncate", tables: [teams.$toSourceNode()], restartIdentity: false, cascade: false }, analyze: false, buffers: false, verbose: false };
    }
}

describe("StatementBuilder — explain()", () => {
    test("a statement that is itself an explain cannot be explained", async () => {
        const error = await captureRejection(() => new ExplainingBuilder(buildQueryBuilderDependencies(new RecordingQueryTarget())).explain());

        expect(error).toBeInstanceOf(QueryBuildError);
        expect(error.message).toContain("a statement cannot explain an explain");
    });

    test("the plain form asks for a JSON plan and nothing else", async () => {
        const { target, builders } = harness();

        await builders.from(archive).explain();

        expect(target.executedTextAt(0)).toStartWith("explain (format json) select");
    });

    test("analyze on a READ is allowed and rides the option list", async () => {
        const { target, builders } = harness();

        await builders.from(archive).explain({ analyze: true });

        expect(target.executedTextAt(0)).toStartWith("explain (format json, analyze) select");
    });

    test("buffers and verbose ride the same list, in order", async () => {
        const { target, builders } = harness();

        await builders.from(archive).explain({ analyze: true, buffers: true, verbose: true });

        expect(target.executedTextAt(0)).toStartWith("explain (format json, analyze, buffers, verbose) select");
    });

    test("both analyze options together are refused FIRST, before either is judged against the statement", async () => {
        const { builders } = harness();
        const error = await captureRejection(() =>
            builders.from(archive).explain({ analyze: true, analyzeAndWrite: true } as never)
        );

        expect(error.message).toContain("explain() takes analyze or analyzeAndWrite, never both");
        expect(error.message).toContain("analyze is a read's option, analyzeAndWrite a write's");
    });

    test("analyzeAndWrite on a read is refused — a read performs no write to opt into", async () => {
        const { builders } = harness();
        const error = await captureRejection(() => builders.from(archive).explain({ analyzeAndWrite: true } as never));

        expect(error.message).toContain("explain({ analyzeAndWrite: true }) is a write's option — a read performs no write");
    });

    test("analyze on a WRITE is refused, naming the opt-in and the transaction that makes it safe", async () => {
        const { builders } = harness();
        const error = await captureRejection(() =>
            builders.update(teams).set({ name: "x" }).where(teams.id.eq(1)).explain({ analyze: true })
        );

        expect(error.message).toContain("would perform this write behind a debugging verb");
        expect(error.message).toContain("opt in with explain({ analyzeAndWrite: true })");
        expect(error.message).toContain("inside a transaction you roll back");
    });

    test("analyzeAndWrite on a write runs", async () => {
        const { target, builders } = harness();

        await builders.update(teams).set({ name: "x" }).where(teams.id.eq(1)).explain({ analyzeAndWrite: true } as never);

        expect(target.executedStatements).toHaveLength(1);
    });

    test("Regression: a select carrying a WRITE cte is judged a write, so analyze is refused there too", async () => {
        // Classifying by top-level kind alone permitted `analyze` on a
        // statement that performs a delete, while refusing the option
        // that exists for exactly that case.
        const { builders } = harness();
        const writeCte = builders.with(builders.insert(teams).values({ name: "a" }).returning().as("ins")).from(archive);
        const error = await captureRejection(() => writeCte.explain({ analyze: true }));

        expect(error.message).toContain("would perform this write behind a debugging verb");
    });

    test("the unrestricted-write guard still runs under analyzeAndWrite", async () => {
        const { builders } = harness();
        const error = await captureRejection(() =>
            builders.update(teams).set({ name: "x" }).explain({ analyzeAndWrite: true } as never)
        );

        expect(error).toBeInstanceOf(UnrestrictedWriteError);
    });

    test("the plan the server answered is parsed, not passed through raw", async () => {
        const { builders } = harness();

        expect((await builders.from(archive).explain()).plan.nodeType).toBe("Seq Scan");
    });
});

describe("StatementBuilder — conjoin()", () => {
    test("with nothing existing, the addition stands alone", () => {
        expect(StatementBuilder.conjoin(null, archive.email.eq("a").node)).toEqual(archive.email.eq("a").node);
    });

    test("two conditions combine under and", () => {
        const combined = StatementBuilder.conjoin(archive.email.eq("a").node, archive.plan.eq("pro").node);

        expect(combined).toMatchObject({ kind: "logical", operator: "and" });
    });

    test("a third flattens into the same list rather than nesting", () => {
        const twice = StatementBuilder.conjoin(archive.email.eq("a").node, archive.plan.eq("pro").node);
        const thrice = StatementBuilder.conjoin(twice, archive.id.eq(1).node);

        expect(thrice.kind === "logical" && thrice.operands).toHaveLength(3);
    });
});
