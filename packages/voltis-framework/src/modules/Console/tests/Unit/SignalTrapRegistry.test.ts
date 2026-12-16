import { afterEach, describe, expect, test } from "bun:test";

import { SignalTrapRegistry } from "#voltis/modules/Console/Invocation/SignalTrapRegistry";
import type { TrappableSignal } from "#voltis/modules/Console/Types/TrappableSignal";

/**
 * Emission safety: `process.emit(...)` runs only the JavaScript
 * listeners registered for that event — it never raises a real OS
 * signal — but any pre-existing runtime listener would run too. These
 * tests therefore only ever emit SIGUSR1/SIGUSR2 (no test-runner
 * behaviour rides on them), and only after trapping the signal with a
 * test-owned handler. SIGINT/SIGTERM are exercised through listener
 * counts alone.
 */

const registriesToDispose: SignalTrapRegistry[] = [];

function createRegistry(): SignalTrapRegistry
{
    const registry = new SignalTrapRegistry();
    registriesToDispose.push(registry);

    return registry;
}

function listenerCount(signal: TrappableSignal): number
{
    return process.listenerCount(signal);
}

function emitTrappedSignal(signal: TrappableSignal): void
{
    process.emit(signal, signal);
}

describe("SignalTrapRegistry", () => {
    afterEach(() => {
        // Safety net so a failed assertion mid-test can never leak
        // process listeners into the rest of the suite.
        for (const registry of registriesToDispose)
        {
            registry.dispose();
        }

        registriesToDispose.length = 0;
    });

    describe("trap — installing listeners", () => {
        test("trapping a single signal installs exactly one process listener for it", () => {
            const baselineCount = listenerCount("SIGUSR2");
            const registry = createRegistry();

            registry.trap("SIGUSR2", () => {});

            expect(listenerCount("SIGUSR2")).toBe(baselineCount + 1);
        });

        test("trapping several signals in one call installs one listener per signal", () => {
            const baselineUsr1Count = listenerCount("SIGUSR1");
            const baselineUsr2Count = listenerCount("SIGUSR2");
            const registry = createRegistry();

            registry.trap(["SIGUSR1", "SIGUSR2"], () => {});

            expect(listenerCount("SIGUSR1")).toBe(baselineUsr1Count + 1);
            expect(listenerCount("SIGUSR2")).toBe(baselineUsr2Count + 1);
        });

        test("two separate trap calls on the same signal stack, and one emission fires both handlers", () => {
            const registry = createRegistry();
            const baselineCount = listenerCount("SIGUSR2");
            let firstHandlerFired = false;
            let secondHandlerFired = false;

            registry.trap("SIGUSR2", () => {
                firstHandlerFired = true;
            });
            registry.trap("SIGUSR2", () => {
                secondHandlerFired = true;
            });

            expect(listenerCount("SIGUSR2")).toBe(baselineCount + 2);

            emitTrappedSignal("SIGUSR2");

            expect(firstHandlerFired).toBe(true);
            expect(secondHandlerFired).toBe(true);
        });

        test("the handler receives the name of the signal that actually fired, not the first signal in the trap list", () => {
            const registry = createRegistry();
            const receivedSignals: TrappableSignal[] = [];

            registry.trap(["SIGUSR1", "SIGUSR2"], (signal) => {
                receivedSignals.push(signal);
            });

            // A naive implementation that closes over the whole list (or
            // its first element) would report SIGUSR1 here.
            emitTrappedSignal("SIGUSR2");

            expect(receivedSignals).toEqual(["SIGUSR2"]);
        });

        test("the handler fires once per emission — repeated signals invoke it repeatedly", () => {
            const registry = createRegistry();
            let handlerInvocationCount = 0;

            registry.trap("SIGUSR1", () => {
                handlerInvocationCount += 1;
            });

            emitTrappedSignal("SIGUSR1");
            emitTrappedSignal("SIGUSR1");

            expect(handlerInvocationCount).toBe(2);
        });
    });

    describe("dispose — removing listeners", () => {
        test("dispose removes every installed listener across all trapped signals, restoring the process listener counts", () => {
            const trappedSignals: readonly TrappableSignal[] = ["SIGINT", "SIGTERM", "SIGHUP", "SIGUSR2"];
            const baselineCounts = trappedSignals.map((signal) => listenerCount(signal));
            const registry = createRegistry();

            registry.trap(trappedSignals, () => {});
            registry.trap("SIGUSR2", () => {});

            registry.dispose();

            for (const [signalIndex, signal] of trappedSignals.entries())
            {
                expect(listenerCount(signal)).toBe(baselineCounts[signalIndex] as number);
            }
        });

        test("a disposed trap no longer fires when its signal is emitted", () => {
            const registry = createRegistry();
            let handlerFired = false;

            registry.trap("SIGUSR2", () => {
                handlerFired = true;
            });
            registry.dispose();

            emitTrappedSignal("SIGUSR2");

            expect(handlerFired).toBe(false);
        });

        test("dispose removes only its own listeners — an external listener on the same signal survives", () => {
            const externalListener = (): void => {};
            process.on("SIGUSR1", externalListener);

            try
            {
                const countWithExternalListener = listenerCount("SIGUSR1");
                const registry = createRegistry();

                registry.trap("SIGUSR1", () => {});
                registry.dispose();

                expect(listenerCount("SIGUSR1")).toBe(countWithExternalListener);
                expect(process.listeners("SIGUSR1")).toContain(externalListener);
            }
            finally
            {
                process.removeListener("SIGUSR1", externalListener);
            }
        });

        test("dispose is idempotent — a second dispose neither throws nor disturbs listener counts", () => {
            const baselineCount = listenerCount("SIGUSR2");
            const registry = createRegistry();

            registry.trap("SIGUSR2", () => {});
            registry.dispose();
            registry.dispose();

            expect(listenerCount("SIGUSR2")).toBe(baselineCount);
        });

        test("the registry accepts new traps after dispose — fresh bookkeeping, fully removable again", () => {
            const baselineCount = listenerCount("SIGUSR2");
            const registry = createRegistry();

            registry.trap("SIGUSR2", () => {});
            registry.dispose();

            registry.trap("SIGUSR2", () => {});
            expect(listenerCount("SIGUSR2")).toBe(baselineCount + 1);

            registry.dispose();
            expect(listenerCount("SIGUSR2")).toBe(baselineCount);
        });
    });
});
