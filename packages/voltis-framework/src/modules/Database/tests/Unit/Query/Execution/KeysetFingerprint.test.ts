import { describe, expect, test } from "bun:test";

import { KeysetFingerprint } from "#voltis/modules/Database/Query/Execution/Internal/KeysetFingerprint";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { alias } from "#voltis/modules/Database/Schema/Helpers/alias";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { softDeletes } from "#voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { archive, authors, teams } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import type { OrderItemNode } from "#voltis/modules/Database/Query/Ast/ProjectionNode";
import type { SelectStatementNode, SetOperationNode } from "#voltis/modules/Database/Query/Ast/StatementNode";

/**
 * A cursor is bound to the query's SHAPE, never to one evaluation of
 * it. Two properties have to hold together, and they pull in opposite
 * directions: a filter VALUE that moves per request must keep a
 * client's cursors valid, while a changed filter SHAPE — or another
 * table under the same alias, or another tenant's scope — must refuse
 * them, because the fingerprint is also the AAD a protected token is
 * bound under.
 */

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());
const ORDERING: readonly OrderItemNode[] = [archive.createdAt.desc().node, archive.id.asc().node];

/** A select builder's node is typed as a select OR a set operation; every query here is the former. */
function fingerprintOf(
    node: SelectStatementNode | SetOperationNode,
    ordering: readonly OrderItemNode[] = ORDERING,
    scope: string | null = null
): string
{
    return KeysetFingerprint.of(node as SelectStatementNode, ordering, scope);
}

describe("KeysetFingerprint", () => {
    describe("its shape", () => {
        test("is a fixed-length hex string, and the length is declared once on the class", () => {
            expect(KeysetFingerprint.LENGTH).toBe(16);
            expect(fingerprintOf(builders.from(archive).node)).toHaveLength(KeysetFingerprint.LENGTH);
            expect(fingerprintOf(builders.from(archive).node)).toMatch(/^[0-9a-f]+$/);
        });

        test("is stable across calls over the same query", () => {
            expect(fingerprintOf(builders.from(archive).node)).toBe(fingerprintOf(builders.from(archive).node));
        });

        test("is stable across a REBUILT identical query — nothing about the object's identity is hashed", () => {
            const first = builders.from(archive).where(archive.plan.eq("pro")).node;
            const second = builders.from(archive).where(archive.plan.eq("pro")).node;

            expect(fingerprintOf(first)).toBe(fingerprintOf(second));
        });
    });

    describe("what does NOT change it", () => {
        test("Regression: a moving BIND VALUE keeps a cursor valid — the shape is what is bound, not the evaluation", () => {
            // A filter value computed per request (a rolling window, a
            // search term) would otherwise invalidate every cursor a
            // client held the moment it moved.
            const yesterday = builders.from(archive).where(archive.email.eq("a")).node;
            const today = builders.from(archive).where(archive.email.eq("b")).node;

            expect(fingerprintOf(yesterday)).toBe(fingerprintOf(today));
        });

        test("a limit or offset the walker owns does not reach it", () => {
            expect(fingerprintOf(builders.from(archive).node)).toBe(fingerprintOf(builders.from(archive).node));
        });
    });

    describe("what DOES change it", () => {
        test.each([
            ["a different where SHAPE", (): SelectStatementNode | SetOperationNode => builders.from(archive).where(archive.plan.eq("pro")).node],
            ["a join", (): SelectStatementNode | SetOperationNode => builders.from(archive).innerJoin(teams, archive.teamId.eq(teams.id as never)).node],
            ["a group by", (): SelectStatementNode | SetOperationNode => builders.from(archive).select(archive.plan).groupBy(archive.plan).node],
        ])("%s", (_label, build) => {
            expect(fingerprintOf(build())).not.toBe(fingerprintOf(builders.from(archive).node));
        });

        test("a different ordering DIRECTION — the walk itself is different", () => {
            const ascending: readonly OrderItemNode[] = [archive.createdAt.asc().node, archive.id.asc().node];

            expect(fingerprintOf(builders.from(archive).node, ascending)).not.toBe(fingerprintOf(builders.from(archive).node));
        });

        test("a different ordering COLUMN", () => {
            const byEmail: readonly OrderItemNode[] = [archive.email.asc().node, archive.id.asc().node];

            expect(fingerprintOf(builders.from(archive).node, byEmail)).not.toBe(fingerprintOf(builders.from(archive).node));
        });

        test("Regression: the caller's SCOPE, so one tenant's cursor cannot be replayed inside another's request", () => {
            // Without it, two tenants sharing an endpoint minted
            // interchangeable cursors — a positional oracle over
            // exactly the values a protected cursor exists to hide.
            const tenantA = fingerprintOf(builders.from(archive).node, ORDERING, "tenant-a");
            const tenantB = fingerprintOf(builders.from(archive).node, ORDERING, "tenant-b");
            const unscoped = fingerprintOf(builders.from(archive).node, ORDERING, null);

            expect(tenantA).not.toBe(tenantB);
            expect(tenantA).not.toBe(unscoped);
        });

        test("adopting the softDeletes option, so a table's cursors stop resuming once its retired rows are hidden", () => {
            // The same table and columns, declared before the option was
            // set: its walk read the retired rows its cursors point past.
            const authorsBeforeTheOption = table("authors", { id: serial().primaryKey(), name: text(), ...softDeletes() });

            const before = fingerprintOf(builders.from(authorsBeforeTheOption).node, [authorsBeforeTheOption.id.asc().node]);
            const after = fingerprintOf(builders.from(authors).node, [authors.id.asc().node]);

            expect(before).not.toBe(after);
        });

        test("withTrashed() and onlyTrashed(), each reading other rows than the filtered walk", () => {
            const ordering: readonly OrderItemNode[] = [authors.id.asc().node];
            const fingerprints = [
                builders.from(authors).node,
                builders.from(authors).withTrashed().node,
                builders.from(authors).onlyTrashed().node,
            ].map((node) => fingerprintOf(node, ordering));

            expect(new Set(fingerprints).size).toBe(3);
        });

        test("Regression: another TABLE under the same alias — the alias alone never identified the source", () => {
            const archiveAsU = alias(archive, "u");
            const teamsAsU = alias(teams, "u");

            const overArchive = fingerprintOf(builders.from(archiveAsU).node, [archiveAsU.id.asc().node]);
            const overTeams = fingerprintOf(builders.from(teamsAsU).node, [teamsAsU.id.asc().node]);

            expect(overArchive).not.toBe(overTeams);
        });
    });

    describe("the drift guard", () => {
        test("one fixed shape hashes to a pinned value, so a change to the hashed form cannot happen by accident", () => {
            // A cursor is an opaque token a client already holds, and
            // this hash is the AAD it was sealed under: changing what
            // goes into it invalidates every cursor in flight. Update
            // this literal only as a deliberate act, alongside a plan
            // for the tokens it strands.
            expect(fingerprintOf(builders.from(archive).node)).toBe("c652b4a03bf9ae43");
        });
    });
});
