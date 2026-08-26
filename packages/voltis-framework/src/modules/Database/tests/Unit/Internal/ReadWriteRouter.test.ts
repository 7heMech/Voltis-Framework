import { describe, expect, test } from "bun:test";

import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { ReadWriteRouter } from "@voltis/modules/Database/Internal/ReadWriteRouter";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

function containerWithRequestState(): ServiceContainer
{
    const container = createTestServiceContainer();

    // The same registration the framework module makes: request-scoped,
    // so each frame's store memoises its own instance.
    container.registerFrameworkRequestScopedFactory(
        DatabaseRequestState,
        () => new DatabaseRequestState(),
        "DatabaseRequestState"
    );

    return container;
}

type RouterOptions = {
    readonly connectionName?: string;
    readonly hasReadSide?: boolean;
    readonly isStickyEnabled?: boolean;
};

function buildRouter(container: ServiceContainer, options: RouterOptions = {}): ReadWriteRouter
{
    return new ReadWriteRouter(
        options.connectionName ?? "primary",
        options.hasReadSide ?? true,
        options.isStickyEnabled ?? true,
        container
    );
}

type Barrier = {
    readonly reached: Promise<void>;
    readonly reach: () => void;
};

/**
 * A one-shot gate two concurrent frames use to hand control to each
 * other at an exact point, so the interleaving under test is
 * deterministic rather than a race the scheduler may not reproduce.
 */
function createBarrier(): Barrier
{
    let reach = (): void => undefined;
    const reached = new Promise<void>((resolve) => { reach = (): void => resolve(); });

    return { reached, reach };
}

describe("ReadWriteRouter", () => {
    describe("priority: pin beats sticky beats natural side", () => {
        test("an explicit read pin wins over a write-natured operation — and records NO sticky flag", async () => {
            const container = containerWithRequestState();
            const router = buildRouter(container);

            await runInTestRequestScope(async () =>
            {
                const pinnedSide = await router.resolveSideForOperation(ConnectionSide.Write, ConnectionSide.Read);
                expect(pinnedSide).toBe(ConnectionSide.Read);

                // The write never landed on the write side, so the
                // invocation has nothing to stay sticky FOR: the next
                // natural read routes read.
                const followUpSide = await router.resolveSideForOperation(ConnectionSide.Read, null);
                expect(followUpSide).toBe(ConnectionSide.Read);
            });
        });

        test("an explicit write pin on a read-natured operation routes write — and records NO sticky flag either", async () => {
            const container = containerWithRequestState();
            const router = buildRouter(container);

            await runInTestRequestScope(async () =>
            {
                const pinnedSide = await router.resolveSideForOperation(ConnectionSide.Read, ConnectionSide.Write);
                expect(pinnedSide).toBe(ConnectionSide.Write);

                // Only a WRITE-natured operation that lands on the
                // write side flags — a read is a read wherever it is
                // pinned to run.
                const followUpSide = await router.resolveSideForOperation(ConnectionSide.Read, null);
                expect(followUpSide).toBe(ConnectionSide.Read);
            });
        });

        test("a write pinned to the write side still flags — the pin agrees with the nature", async () => {
            const container = containerWithRequestState();
            const router = buildRouter(container);

            await runInTestRequestScope(async () =>
            {
                await router.resolveSideForOperation(ConnectionSide.Write, ConnectionSide.Write);

                const followUpSide = await router.resolveSideForOperation(ConnectionSide.Read, null);
                expect(followUpSide).toBe(ConnectionSide.Write);
            });
        });
    });

    describe("sticky read-your-writes", () => {
        test("an unpinned write flags the invocation: every later natural read stays on the write side", async () => {
            const container = containerWithRequestState();
            const router = buildRouter(container);

            await runInTestRequestScope(async () =>
            {
                expect(await router.resolveSideForOperation(ConnectionSide.Read, null)).toBe(ConnectionSide.Read);

                expect(await router.resolveSideForOperation(ConnectionSide.Write, null)).toBe(ConnectionSide.Write);

                expect(await router.resolveSideForOperation(ConnectionSide.Read, null)).toBe(ConnectionSide.Write);
                expect(await router.resolveSideForOperation(ConnectionSide.Read, null)).toBe(ConnectionSide.Write);
            });
        });

        test("the flag is recorded at ROUTING time — whether the write later fails is invisible here, so a failing write still flags", async () => {
            const container = containerWithRequestState();
            const router = buildRouter(container);

            await runInTestRequestScope(async () =>
            {
                // The router's whole involvement ends when it answers
                // "write side" — execution outcomes never reach it.
                await router.resolveSideForOperation(ConnectionSide.Write, null);

                expect(await router.resolveSideForOperation(ConnectionSide.Read, null)).toBe(ConnectionSide.Write);
            });
        });

        test("an explicit read pin AFTER a sticky write still routes read — pins outrank sticky", async () => {
            const container = containerWithRequestState();
            const router = buildRouter(container);

            await runInTestRequestScope(async () =>
            {
                await router.resolveSideForOperation(ConnectionSide.Write, null);

                expect(await router.resolveSideForOperation(ConnectionSide.Read, ConnectionSide.Read))
                    .toBe(ConnectionSide.Read);
            });
        });

        test("sticky flags are per connection name — a write on one connection never redirects another's reads", async () => {
            const container = containerWithRequestState();
            const ordersRouter = buildRouter(container, { connectionName: "orders" });
            const reportsRouter = buildRouter(container, { connectionName: "reports" });

            await runInTestRequestScope(async () =>
            {
                await ordersRouter.resolveSideForOperation(ConnectionSide.Write, null);

                expect(await ordersRouter.resolveSideForOperation(ConnectionSide.Read, null))
                    .toBe(ConnectionSide.Write);
                expect(await reportsRouter.resolveSideForOperation(ConnectionSide.Read, null))
                    .toBe(ConnectionSide.Read);
            });
        });

        test("frames are isolated: a write in one invocation never leaks sticky into the next", async () => {
            const container = containerWithRequestState();
            const router = buildRouter(container);

            await runInTestRequestScope(async () =>
            {
                await router.resolveSideForOperation(ConnectionSide.Write, null);
                expect(await router.resolveSideForOperation(ConnectionSide.Read, null)).toBe(ConnectionSide.Write);
            });

            await runInTestRequestScope(async () =>
            {
                expect(await router.resolveSideForOperation(ConnectionSide.Read, null)).toBe(ConnectionSide.Read);
            });
        });

        test("frames interleaved IN FLIGHT stay isolated: one invocation's sticky never routes another's concurrent read", async () => {
            // The sequential case above cannot see this hazard. Here
            // both frames are open at once and the reading frame runs
            // while the writing frame sits SUSPENDED at an await —
            // the moment ambient state would be read by the wrong
            // invocation if sticky lived anywhere but the frame's own
            // store, and the moment a lost async context would hand
            // the writer a fresh state on resuming.
            const container = containerWithRequestState();
            const router = buildRouter(container);

            const writeRecorded = createBarrier();
            const concurrentReadFinished = createBarrier();

            const writingFrame = runInTestRequestScope(async () =>
            {
                const writeSide = await router.resolveSideForOperation(ConnectionSide.Write, null);
                writeRecorded.reach();

                // Suspend inside the frame, across the whole of the
                // other frame's read, then resume and read again.
                await concurrentReadFinished.reached;

                return {
                    writeSide,
                    readAfterResuming: await router.resolveSideForOperation(ConnectionSide.Read, null),
                };
            });

            const readingFrame = runInTestRequestScope(async () =>
            {
                await writeRecorded.reached;

                const readSide = await router.resolveSideForOperation(ConnectionSide.Read, null);
                concurrentReadFinished.reach();

                return readSide;
            });

            const [writingOutcome, concurrentReadSide] = await Promise.all([writingFrame, readingFrame]);

            // The writer keeps its own sticky across the suspension...
            expect(writingOutcome.writeSide).toBe(ConnectionSide.Write);
            expect(writingOutcome.readAfterResuming).toBe(ConnectionSide.Write);

            // ...and the frame that never wrote reads the replica,
            // even though it ran while the writer's flag was set.
            expect(concurrentReadSide).toBe(ConnectionSide.Read);
        });

        test("sticky: false never records a flag — reads route read even straight after a write", async () => {
            const container = containerWithRequestState();
            const router = buildRouter(container, { isStickyEnabled: false });
            const frameStore = new RequestScopedInstanceStore();

            await runInTestRequestScope(async () =>
            {
                await router.resolveSideForOperation(ConnectionSide.Write, null);

                expect(await router.resolveSideForOperation(ConnectionSide.Read, null)).toBe(ConnectionSide.Read);

                // The state instance itself confirms nothing was
                // recorded — not merely that routing ignored it.
                const requestState = await container.resolve(DatabaseRequestState, frameStore);
                expect(requestState.hasStickyWrite("primary")).toBe(false);
            }, { store: frameStore });
        });
    });

    describe("entries with no read side", () => {
        test("every operation routes write, and no sticky state is ever recorded", async () => {
            const container = containerWithRequestState();
            const router = buildRouter(container, { hasReadSide: false });
            const frameStore = new RequestScopedInstanceStore();

            await runInTestRequestScope(async () =>
            {
                expect(await router.resolveSideForOperation(ConnectionSide.Read, null)).toBe(ConnectionSide.Write);
                expect(await router.resolveSideForOperation(ConnectionSide.Write, null)).toBe(ConnectionSide.Write);

                // With one pool there is nothing to misroute — the
                // flag would be dead weight, so none is written.
                const requestState = await container.resolve(DatabaseRequestState, frameStore);
                expect(requestState.hasStickyWrite("primary")).toBe(false);
            }, { store: frameStore });
        });
    });

    describe("outside any request scope", () => {
        test("frameless routing is a clean no-op — writes route write, reads route read, nothing throws", async () => {
            const container = containerWithRequestState();
            const router = buildRouter(container);

            expect(await router.resolveSideForOperation(ConnectionSide.Write, null)).toBe(ConnectionSide.Write);
            expect(await router.resolveSideForOperation(ConnectionSide.Read, null)).toBe(ConnectionSide.Read);
        });

        test("a frameless write leaves no flag behind for a LATER frame to trip over", async () => {
            const container = containerWithRequestState();
            const router = buildRouter(container);

            await router.resolveSideForOperation(ConnectionSide.Write, null);

            await runInTestRequestScope(async () =>
            {
                expect(await router.resolveSideForOperation(ConnectionSide.Read, null)).toBe(ConnectionSide.Read);
            });
        });
    });
});
