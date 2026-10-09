import { describe, expect, test } from "bun:test";

import { SavepointScopeFrame } from "@voltis/modules/Database/Transactions/SavepointScopeFrame";

describe("SavepointScopeFrame", () => {
    describe("nesting", () => {
        test("a scope is within itself and every scope around it, at any depth", () => {
            const outerScope = new SavepointScopeFrame("voltis_savepoint_1", null);
            const middleScope = new SavepointScopeFrame("voltis_savepoint_2", outerScope);
            const innerScope = new SavepointScopeFrame("voltis_savepoint_3", middleScope);

            expect(innerScope.isWithin(innerScope)).toBe(true);
            expect(innerScope.isWithin(middleScope)).toBe(true);
            expect(innerScope.isWithin(outerScope)).toBe(true);
        });

        test("a scope is never within a sibling, nor within a scope nested inside it", () => {
            // Attribution rests on this: a sibling's rollback must not
            // claim work registered next to it, and an outer scope's
            // registrations are not an inner scope's to settle.
            const outerScope = new SavepointScopeFrame("voltis_savepoint_1", null);
            const leftScope = new SavepointScopeFrame("voltis_savepoint_2", outerScope);
            const rightScope = new SavepointScopeFrame("voltis_savepoint_3", outerScope);

            expect(leftScope.isWithin(rightScope)).toBe(false);
            expect(outerScope.isWithin(leftScope)).toBe(false);
        });

        test("two top-level scopes of one transaction are unrelated", () => {
            const firstScope = new SavepointScopeFrame("voltis_savepoint_1", null);
            const laterScope = new SavepointScopeFrame("voltis_savepoint_2", null);

            expect(laterScope.isWithin(firstScope)).toBe(false);
        });
    });

    describe("ending", () => {
        test("a scope starts open and records how it ended", () => {
            const releasedScope = new SavepointScopeFrame("voltis_savepoint_1", null);
            const rolledBackScope = new SavepointScopeFrame("voltis_savepoint_2", null);

            expect(releasedScope.state).toBe("open");

            releasedScope.end("released");
            rolledBackScope.end("rolled back");

            expect(releasedScope.state).toBe("released");
            expect(rolledBackScope.state).toBe("rolled back");
        });

        test("the first ending stands — an abandoned scope stays abandoned when its own exit later reports a rollback", () => {
            // The runner's finally always closes a scope; for one the
            // scope around it already abandoned, that close must not
            // turn "abandoned" into an ordinary rollback, or its
            // stragglers would read as the scope's own failure.
            const scope = new SavepointScopeFrame("voltis_savepoint_2", new SavepointScopeFrame("voltis_savepoint_1", null));

            scope.end("abandoned");
            scope.end("rolled back");
            scope.end("released");

            expect(scope.state).toBe("abandoned");
        });
    });
});
