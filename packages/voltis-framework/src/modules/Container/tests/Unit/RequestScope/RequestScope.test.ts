import { AsyncLocalStorage } from "node:async_hooks";

import { describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { NoActiveRequestScopeError } from "@voltis/modules/Container/RequestScope/Errors/NoActiveRequestScopeError";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";

/**
 * Unit coverage for the ambient frame carrier itself: run/read
 * semantics, the fail-loud require path, the AsyncLocalStorage
 * propagation contract the kernels rely on, nesting (the
 * console-command-inside-an-HTTP-handler shape), concurrency isolation,
 * and the cross-bundle Symbol.for storage key as a drift guard.
 *
 * No container is involved — resolution through a frame's store is the
 * RequestScopedServiceSlot integration suite's territory.
 */

function createTestFrame(channel: RequestScopeChannel = RequestScopeChannel.TEST): RequestScopeFrame
{
    return {
        requestScopedInstanceStore: new RequestScopedInstanceStore(),
        channel: channel,
        channelContext: {},
    };
}

function waitMilliseconds(milliseconds: number): Promise<void>
{
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe("RequestScope (ambient per-invocation frame carrier)", () => {
    describe("run and frame visibility", () => {
        test("run returns a synchronous callback's value unchanged", () => {
            const returned = RequestScope.run(createTestFrame(), () => "handler result");

            expect(returned).toBe("handler result");
        });

        test("run passes an async callback's promise through — the awaited value is the callback's own", async () => {
            const returned = await RequestScope.run(createTestFrame(), async () => {
                await Promise.resolve();
                return 42;
            });

            expect(returned).toBe(42);
        });

        test("currentFrame returns the exact frame object inside run and null outside", () => {
            const frame = createTestFrame();

            expect(RequestScope.currentFrame()).toBeNull();

            RequestScope.run(frame, () => {
                expect(RequestScope.currentFrame()).toBe(frame);
            });

            expect(RequestScope.currentFrame()).toBeNull();
        });

        test("hasActiveFrame reports true only while a frame is active", () => {
            expect(RequestScope.hasActiveFrame()).toBe(false);

            RequestScope.run(createTestFrame(), () => {
                expect(RequestScope.hasActiveFrame()).toBe(true);
            });

            expect(RequestScope.hasActiveFrame()).toBe(false);
        });

        test("hasActiveFrame reports false once the frame's store is disposed — a present frame is not a live scope", () => {
            // Work that outlives its invocation still inherits the frame,
            // but the kernel has disposed the store; the liveness read must
            // say the scope is over while the raw reads keep surfacing the
            // frame for consumers that need to know where they came from.
            const frame = createTestFrame();

            RequestScope.run(frame, () => {
                expect(RequestScope.hasActiveFrame()).toBe(true);

                frame.requestScopedInstanceStore.dispose({ outcome: "completed" });

                expect(RequestScope.hasActiveFrame()).toBe(false);
                expect(RequestScope.currentFrame()).toBe(frame);
                expect(RequestScope.requireFrame()).toBe(frame);
            });
        });

        test("a thrown error propagates out of run unaltered — the same error instance, not a wrapper", () => {
            const original = new Error("handler exploded");

            let caught: unknown = null;

            try
            {
                RequestScope.run(createTestFrame(), () => {
                    throw original;
                });
            }
            catch (thrown)
            {
                caught = thrown;
            }

            expect(caught).toBe(original);
            expect(RequestScope.currentFrame()).toBeNull();
        });
    });

    describe("requireFrame — the fail-loud read", () => {
        test("outside any frame it throws NoActiveRequestScopeError with the default access description", () => {
            let caught: unknown = null;

            try
            {
                RequestScope.requireFrame();
            }
            catch (thrown)
            {
                caught = thrown;
            }

            expect(caught).toBeInstanceOf(NoActiveRequestScopeError);

            const scopeError = caught as NoActiveRequestScopeError;
            expect(scopeError.accessDescription).toBe("RequestScope.requireFrame()");
            expect(scopeError.message).toContain(
                "RequestScope.requireFrame() was called outside an active request scope"
            );
            // The remedy is part of the contract: out-of-band callers are
            // pointed at opening their own frame.
            expect(scopeError.message).toContain("RequestScope.run(...)");
            expect(scopeError.name).toBe("NoActiveRequestScopeError");
            expect(NoActiveRequestScopeError.displayName).toBe("NoActiveRequestScopeError");
        });

        test("a caller-supplied accessDescription is what the error surfaces — facades name themselves, not this accessor", () => {
            let caught: unknown = null;

            try
            {
                RequestScope.requireFrame({ accessDescription: "Cart.*" });
            }
            catch (thrown)
            {
                caught = thrown;
            }

            expect(caught).toBeInstanceOf(NoActiveRequestScopeError);

            const scopeError = caught as NoActiveRequestScopeError;
            expect(scopeError.accessDescription).toBe("Cart.*");
            expect(scopeError.message).toContain("Cart.* was called outside an active request scope");
            expect(scopeError.message).not.toContain("RequestScope.requireFrame() was called");
        });

        test("inside a scope it returns the active frame", () => {
            const frame = createTestFrame();

            RequestScope.run(frame, () => {
                expect(RequestScope.requireFrame()).toBe(frame);
            });
        });
    });

    describe("async propagation — the AsyncLocalStorage contract", () => {
        test("the frame follows the callback's async graph across awaits, microtasks, and setTimeout", async () => {
            // This is the property both kernels rely on: everything a
            // handler awaits — at any depth — still observes the request's
            // frame without it being threaded by parameter.
            const frame = createTestFrame();
            const observedFrames: Array<RequestScopeFrame | null> = [];

            await RequestScope.run(frame, async () => {
                observedFrames.push(RequestScope.currentFrame());

                await Promise.resolve();
                observedFrames.push(RequestScope.currentFrame());

                await new Promise<void>((resolve) => {
                    queueMicrotask(() => {
                        observedFrames.push(RequestScope.currentFrame());
                        resolve();
                    });
                });

                await new Promise<void>((resolve) => {
                    setTimeout(() => {
                        observedFrames.push(RequestScope.currentFrame());
                        resolve();
                    }, 0);
                });
            });

            expect(observedFrames).toEqual([frame, frame, frame, frame]);
            expect(RequestScope.currentFrame()).toBeNull();
        });
    });

    describe("nested frames", () => {
        test("an inner frame shadows the outer for its own callback and the outer is restored afterwards", () => {
            const outerFrame = createTestFrame();
            const innerFrame = createTestFrame();

            RequestScope.run(outerFrame, () => {
                expect(RequestScope.currentFrame()).toBe(outerFrame);

                RequestScope.run(innerFrame, () => {
                    expect(RequestScope.currentFrame()).toBe(innerFrame);
                });

                expect(RequestScope.currentFrame()).toBe(outerFrame);
            });
        });

        test("a console frame nested inside an http frame restores the http frame after the command settles", async () => {
            // The Application.callCommand shape: an HTTP handler dispatches a
            // console command, whose invocation opens its own frame. The
            // command's async graph sees the console frame; the handler's
            // continues with the request's frame — including its own store.
            const httpFrame = createTestFrame(RequestScopeChannel.HTTP);
            const consoleFrame = createTestFrame(RequestScopeChannel.CONSOLE);

            await RequestScope.run(httpFrame, async () => {
                await RequestScope.run(consoleFrame, async () => {
                    await Promise.resolve();

                    const activeFrame = RequestScope.requireFrame();
                    expect(activeFrame).toBe(consoleFrame);
                    expect(activeFrame.channel).toBe(RequestScopeChannel.CONSOLE);
                });

                const restoredFrame = RequestScope.requireFrame();
                expect(restoredFrame).toBe(httpFrame);
                expect(restoredFrame.channel).toBe(RequestScopeChannel.HTTP);
                expect(restoredFrame.requestScopedInstanceStore).toBe(httpFrame.requestScopedInstanceStore);
            });
        });
    });

    describe("concurrent frames stay isolated", () => {
        test("two interleaved async runs each observe their own frame at every step — never the other's", async () => {
            // The core adversarial property: overlapping invocations whose
            // awaits interleave must never observe each other's frame. Each
            // run records what it sees before and after staggered waits.
            const firstFrame = createTestFrame();
            const secondFrame = createTestFrame();
            const firstObservations: Array<RequestScopeFrame | null> = [];
            const secondObservations: Array<RequestScopeFrame | null> = [];

            await Promise.all([
                RequestScope.run(firstFrame, async () => {
                    firstObservations.push(RequestScope.currentFrame());
                    await waitMilliseconds(1);
                    firstObservations.push(RequestScope.currentFrame());
                    await waitMilliseconds(10);
                    firstObservations.push(RequestScope.currentFrame());
                }),
                RequestScope.run(secondFrame, async () => {
                    secondObservations.push(RequestScope.currentFrame());
                    await waitMilliseconds(5);
                    secondObservations.push(RequestScope.currentFrame());
                    await waitMilliseconds(1);
                    secondObservations.push(RequestScope.currentFrame());
                }),
            ]);

            expect(firstObservations).toEqual([firstFrame, firstFrame, firstFrame]);
            expect(secondObservations).toEqual([secondFrame, secondFrame, secondFrame]);
            expect(RequestScope.currentFrame()).toBeNull();
        });
    });

    describe("cross-bundle storage contract (Symbol.for)", () => {
        test("the storage box lives at the documented globalThis key — a drift guard pinning the literal", () => {
            // Two bundle copies of this module must share ONE propagation
            // domain, so the AsyncLocalStorage instance itself sits on
            // globalThis under an engine-registry-keyed symbol. Reading the
            // box through the raw literal proves any copy of the class
            // observes the same active frame — and pins the key against
            // accidental renames, which would silently split the domain.
            const frame = createTestFrame();

            RequestScope.run(frame, () => {
                const globalRecord = globalThis as Record<PropertyKey, unknown>;
                const storageBox = globalRecord[Symbol.for("voltis.framework.RequestScope.storage")] as
                    | { readonly storage: AsyncLocalStorage<RequestScopeFrame> }
                    | undefined;

                expect(storageBox).toBeDefined();
                expect(storageBox?.storage.getStore()).toBe(frame);
            });
        });
    });

    describe("channel literals", () => {
        test("the four channel values are stable wire literals — consumers narrow on these exact strings", () => {
            // Hybrid facades and channel-conditional logic compare against
            // these strings (never instanceof — class identity diverges
            // across bundle copies), so renaming a value is a breaking
            // change for every consumer that narrows on it.
            expect(RequestScopeChannel).toEqual({
                HTTP: "http",
                CONSOLE: "console",
                OUT_OF_BAND: "out-of-band",
                TEST: "test",
            });
        });
    });
});
