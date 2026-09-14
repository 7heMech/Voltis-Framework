import { describe, expect, test } from "bun:test";

import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { StatementNature } from "@voltis/modules/Database/Query/Builders/Internal/StatementNature";
import { archive, teams } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import type { StatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";

/**
 * Where a statement routes is DERIVED from the node it was built
 * from, never hardcoded per builder and never sniffed out of SQL text.
 * The case that made this necessary: a select whose `with` clause
 * carries a delete would otherwise be sent to a replica — the delete
 * running on the wrong node, and read-your-writes never flagging.
 */

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

describe("StatementNature", () => {
    test("a plain select reads", () => {
        expect(StatementNature.of(builders.from(archive).node)).toBe(ConnectionSide.Read);
    });

    test("Regression: a select whose `with` carries a WRITE is write-natured", () => {
        // The write runs wherever the select runs, so a replica must
        // never be asked; and the invocation's later reads have to see
        // it, which only a write nature makes happen.
        const writeCte = builders.with(builders.insert(teams).values({ name: "a" }).returning().as("ins")).from(archive);

        expect(StatementNature.of(writeCte.node)).toBe(ConnectionSide.Write);
    });

    test("a select whose `with` carries only a READ stays a read", () => {
        const readCte = builders.with(builders.from(archive).select(archive.email).as("recent")).from(archive);

        expect(StatementNature.of(readCte.node)).toBe(ConnectionSide.Read);
    });

    test("a SET OPERATION inherits the nature of either side, so a write on the right still writes", () => {
        const writeCte = builders.with(builders.insert(teams).values({ name: "a" }).returning().as("ins")).from(archive);
        const combined = (builders.from(archive) as never as { unionAll(other: unknown): { readonly node: StatementNode } }).unionAll(writeCte);

        expect(StatementNature.of(combined.node)).toBe(ConnectionSide.Write);
    });

    test("a LOCKING select is deliberately NOT a write — the connection refuses it outside a transaction instead", () => {
        expect(StatementNature.of(builders.from(archive).lockForUpdate().node)).toBe(ConnectionSide.Read);
    });

    test.each([
        ["an insert", (): StatementNode => builders.insert(teams).values({ name: "a" }).node],
        ["an update", (): StatementNode => builders.update(teams).set({ name: "a" }).where(teams.id.eq(1)).node],
        ["a delete", (): StatementNode => builders.delete(teams).where(teams.id.eq(1)).node],
        ["a merge", (): StatementNode => builders.merge(teams).using(archive, teams.id.eq(archive.id as never)).whenMatched().thenDoNothing().node],
        ["a truncate", (): StatementNode => builders.truncate(teams).node],
    ])("%s writes", (_label, node) => {
        expect(StatementNature.of(node())).toBe(ConnectionSide.Write);
    });

    test("an explain takes the nature of what it explains, both ways", () => {
        const writeCte = builders.with(builders.insert(teams).values({ name: "a" }).returning().as("ins")).from(archive);

        expect(StatementNature.of({ kind: "explain", statement: builders.from(archive).node, analyze: false, buffers: false, verbose: false }))
            .toBe(ConnectionSide.Read);
        expect(StatementNature.of({ kind: "explain", statement: writeCte.node, analyze: false, buffers: false, verbose: false }))
            .toBe(ConnectionSide.Write);
    });
});
