import { describe, expect, test } from "bun:test";

import { SavepointScopeContext } from "#voltis/modules/Database/Transactions/SavepointScopeContext";
import { SavepointScopeFrame } from "#voltis/modules/Database/Transactions/SavepointScopeFrame";
import type { TransactionSession } from "#voltis/modules/Database/Transactions/TransactionSession";

/**
 * The carrier keys by session identity and never calls into it, so a
 * bare object stands in — the cast is the only way to hand one over
 * without constructing a pool and a connection the carrier never
 * touches.
 */
function sessionKey(): TransactionSession
{
    return {} as TransactionSession;
}

describe("SavepointScopeContext", () => {
    test("outside any scope there is no frame — the transaction's top level", () => {
        expect(SavepointScopeContext.frameFor(sessionKey())).toBeNull();
    });

    test("inside a run the session's frame is visible, and the work's value passes through", () => {
        const session = sessionKey();
        const scope = new SavepointScopeFrame("voltis_savepoint_1", null);

        const observed = SavepointScopeContext.run(session, scope, () => SavepointScopeContext.frameFor(session));

        expect(observed).toBe(scope);
        expect(SavepointScopeContext.frameFor(session)).toBeNull();
    });

    test("the frame follows the work across awaits and timers — the async graph, not the call stack", async () => {
        // This is what lets a scope tell its own work from a sibling's
        // under Promise.all: the frame rides the work's async graph
        // however deep it goes.
        const session = sessionKey();
        const scope = new SavepointScopeFrame("voltis_savepoint_1", null);

        const observedAfterTimer = await SavepointScopeContext.run(session, scope, async () =>
        {
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 1));

            return SavepointScopeContext.frameFor(session);
        });

        expect(observedAfterTimer).toBe(scope);
    });

    test("a sibling branch started outside the run never sees the frame", async () => {
        const session = sessionKey();
        const scope = new SavepointScopeFrame("voltis_savepoint_1", null);

        const [insideFrame, siblingFrame] = await Promise.all([
            SavepointScopeContext.run(session, scope, async () =>
            {
                await Promise.resolve();

                return SavepointScopeContext.frameFor(session);
            }),
            (async () =>
            {
                await Promise.resolve();

                return SavepointScopeContext.frameFor(session);
            })(),
        ]);

        expect(insideFrame).toBe(scope);
        expect(siblingFrame).toBeNull();
    });

    test("a nested run replaces the frame for its session and keeps another session's", () => {
        // Two transactions on two connections nest freely; a scope on
        // one must not hide the scope the code is in on the other.
        const firstSession = sessionKey();
        const secondSession = sessionKey();
        const outerScope = new SavepointScopeFrame("voltis_savepoint_1", null);
        const innerScope = new SavepointScopeFrame("voltis_savepoint_2", outerScope);
        const otherSessionScope = new SavepointScopeFrame("voltis_savepoint_1", null);

        const observed = SavepointScopeContext.run(firstSession, outerScope, () =>
            SavepointScopeContext.run(secondSession, otherSessionScope, () =>
                SavepointScopeContext.run(firstSession, innerScope, () => ({
                    first: SavepointScopeContext.frameFor(firstSession),
                    second: SavepointScopeContext.frameFor(secondSession),
                }))
            )
        );

        expect(observed.first).toBe(innerScope);
        expect(observed.second).toBe(otherSessionScope);
    });

    test("a throw inside the run propagates unaltered", () => {
        const session = sessionKey();
        const failure = new Error("the work's own failure");

        expect(() => SavepointScopeContext.run(session, new SavepointScopeFrame("voltis_savepoint_1", null), () =>
        {
            throw failure;
        })).toThrow(failure);
    });
});
