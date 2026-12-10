import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ProcessTerminationListeners } from "@voltis/modules/Testing/Internal/Process/ProcessTerminationListeners";
import type {
    TerminationListenerSnapshot,
    TerminationSignalName,
    UncaughtFailureEventName,
} from "@voltis/modules/Testing/Internal/Process/ProcessTerminationListeners";

/**
 * How a unit suite delivers the events that end a process's run to the
 * code under test without a real signal or a real failure: SIGTERM, SIGINT
 * and SIGHUP, and an `uncaughtException` or `unhandledRejection`. It pins
 * which listeners count as the code's own, the refusal that keeps a
 * delivery from reaching anything else on the process, and the sweep that
 * leaves no listener behind for the next case. Each case binds plain
 * recording listeners on this process, and the teardown removes every
 * listener bound during it, so no case's listener can hear another's
 * delivery.
 */

let listenersBeforeCase: TerminationListenerSnapshot = ProcessTerminationListeners.none();

/** A listener that records each signal it hears in `heard`. */
function recordingListener(heard: string[], name: string): () => void
{
    return (): void =>
    {
        heard.push(name);
    };
}

beforeEach(() =>
{
    listenersBeforeCase = ProcessTerminationListeners.current();
});

afterEach(() =>
{
    ProcessTerminationListeners.removeBoundSince(listenersBeforeCase);
});

describe("ProcessTerminationListeners", () =>
{
    describe("current() and boundBy()", () =>
    {
        test("current() lists the SIGTERM, SIGINT and SIGHUP listeners on the process, each in binding order", () =>
        {
            const heard: string[] = [];
            const firstTermination = recordingListener(heard, "first");
            const secondTermination = recordingListener(heard, "second");
            const interruption = recordingListener(heard, "interruption");
            const hangUp = recordingListener(heard, "hang-up");

            process.on("SIGTERM", firstTermination);
            process.on("SIGTERM", secondTermination);
            process.on("SIGINT", interruption);
            process.on("SIGHUP", hangUp);

            const current = ProcessTerminationListeners.current();

            expect(current.SIGTERM.slice(-2)).toEqual([firstTermination, secondTermination]);
            expect(current.SIGINT.at(-1)).toBe(interruption);
            expect(current.SIGHUP.at(-1)).toBe(hangUp);
        });

        test("boundBy() hands back what the binding call returned and only the listeners it added", () =>
        {
            const heard: string[] = [];
            const boundEarlier = recordingListener(heard, "earlier");

            process.on("SIGTERM", boundEarlier);
            process.on("SIGINT", boundEarlier);

            const termination = recordingListener(heard, "termination");
            const interruption = recordingListener(heard, "interruption");
            const binding = ProcessTerminationListeners.boundBy(() =>
            {
                process.on("SIGTERM", termination);
                process.on("SIGINT", interruption);

                return "the binding's result";
            });

            expect(binding.result).toBe("the binding's result");
            expect(binding.listeners).toEqual({
                ...ProcessTerminationListeners.none(),
                SIGTERM: [termination],
                SIGINT: [interruption],
            });
        });

        test("current() and boundBy() list the uncaughtException and unhandledRejection listeners too", () =>
        {
            const exceptionListener = (): void => {};
            const rejectionListener = (): void => {};
            const binding = ProcessTerminationListeners.boundBy(() =>
            {
                process.on("uncaughtException", exceptionListener);
                process.on("unhandledRejection", rejectionListener);
            });

            expect(binding.listeners).toEqual({
                ...ProcessTerminationListeners.none(),
                uncaughtException: [exceptionListener],
                unhandledRejection: [rejectionListener],
            });
            expect(ProcessTerminationListeners.current().uncaughtException).toContain(exceptionListener);
            expect(ProcessTerminationListeners.current().unhandledRejection).toContain(rejectionListener);
        });

        test("boundBy() reports no listeners for a call that bound none", () =>
        {
            expect(ProcessTerminationListeners.boundBy(() => 7).listeners).toEqual(ProcessTerminationListeners.none());
        });
    });

    describe("deliver()", () =>
    {
        test.each(["SIGTERM", "SIGINT", "SIGHUP"] as const)("delivers %s to the listeners the code under test bound, and to no other signal's", (signalName: TerminationSignalName) =>
        {
            const heard: string[] = [];
            const binding = ProcessTerminationListeners.boundBy(() =>
            {
                process.on("SIGTERM", recordingListener(heard, "SIGTERM"));
                process.on("SIGINT", recordingListener(heard, "SIGINT"));
                process.on("SIGHUP", recordingListener(heard, "SIGHUP"));
            });

            ProcessTerminationListeners.deliver(signalName, binding.listeners, "the code under test");

            expect(heard).toEqual([signalName]);
        });

        test("delivers each time it is called, so a case can deliver one signal several times", () =>
        {
            const heard: string[] = [];
            const binding = ProcessTerminationListeners.boundBy(() =>
            {
                process.on("SIGINT", recordingListener(heard, "press"));
            });

            ProcessTerminationListeners.deliver("SIGINT", binding.listeners, "the code under test");
            ProcessTerminationListeners.deliver("SIGINT", binding.listeners, "the code under test");

            expect(heard).toEqual(["press", "press"]);
        });

        test("refuses while the process holds a listener the code under test did not bind, and calls neither listener", () =>
        {
            const heard: string[] = [];
            const binding = ProcessTerminationListeners.boundBy(() =>
            {
                process.on("SIGTERM", recordingListener(heard, "own"));
            });

            process.on("SIGTERM", recordingListener(heard, "stranger"));

            const failure = FailureCapture.thrown(
                () => ProcessTerminationListeners.deliver("SIGTERM", binding.listeners, "the supervisor under test"),
                Error
            );

            expect(failure.message).toBe(
                "Refusing to emit SIGTERM: the process holds 1 listener(s) the supervisor under test did not bind, " +
                "and 2 in all, so the delivery would not reach it alone."
            );
            expect(heard).toEqual([]);
        });

        test("refuses when the process holds no listener for the signal, since nothing under test would hear it", () =>
        {
            const binding = ProcessTerminationListeners.boundBy(() =>
            {
                process.on("SIGINT", () => {});
            });

            expect(() => ProcessTerminationListeners.deliver("SIGTERM", binding.listeners, "the code under test")).toThrow(
                "the process holds 0 listener(s) the code under test did not bind, and 0 in all"
            );
        });

        test("refuses once the code under test has removed its listeners, so a delivery after a detach is never lost unseen", () =>
        {
            const heard: string[] = [];
            const ownListener = recordingListener(heard, "own");
            const binding = ProcessTerminationListeners.boundBy(() =>
            {
                process.on("SIGTERM", ownListener);
            });

            process.off("SIGTERM", ownListener);

            expect(() => ProcessTerminationListeners.deliver("SIGTERM", binding.listeners, "the code under test")).toThrow(
                "Refusing to emit SIGTERM"
            );
            expect(heard).toEqual([]);
        });
    });

    describe("deliverFailure()", () =>
    {
        test("delivers an uncaught exception to the code under test's listener, with the thrown value as the runtime hands it on", () =>
        {
            const heard: unknown[][] = [];
            const thrown = new Error("thrown in a timer");
            const binding = ProcessTerminationListeners.boundBy(() =>
            {
                process.on("uncaughtException", (...listenerArguments: unknown[]) => heard.push(listenerArguments));
                process.on("unhandledRejection", (...listenerArguments: unknown[]) => heard.push(["wrong event", ...listenerArguments]));
            });

            ProcessTerminationListeners.deliverFailure("uncaughtException", thrown, binding.listeners, "the guard under test");

            expect(heard).toEqual([[thrown, "uncaughtException"]]);
        });

        test("delivers an unhandled rejection with its reason and a promise rejected with it, which never fails the running test", async () =>
        {
            const heard: unknown[][] = [];
            const reason = new Error("rejected with nothing awaiting it");
            const binding = ProcessTerminationListeners.boundBy(() =>
            {
                process.on("unhandledRejection", (...listenerArguments: unknown[]) => heard.push(listenerArguments));
            });

            ProcessTerminationListeners.deliverFailure("unhandledRejection", reason, binding.listeners, "the guard under test");

            // Given a turn of the event loop before the case reads the
            // promise: a rejection nothing had observed by then would be
            // reported by the runtime, and fail this test.
            await Bun.sleep(0);

            expect(heard).toHaveLength(1);
            expect(heard[0]?.[0]).toBe(reason);

            const deliveredPromise = heard[0]?.[1] as Promise<unknown>;

            expect(deliveredPromise).toBeInstanceOf(Promise);
            expect(await Promise.allSettled([deliveredPromise])).toEqual([{ status: "rejected", reason: reason }]);
        });

        test.each(["uncaughtException", "unhandledRejection"] as const)("refuses %s while the process holds a listener the code under test did not bind, and calls neither", (eventName: UncaughtFailureEventName) =>
        {
            const heard: string[] = [];
            const binding = ProcessTerminationListeners.boundBy(() =>
            {
                process.on(eventName, recordingListener(heard, "own"));
            });

            process.on(eventName, recordingListener(heard, "stranger"));

            const failure = FailureCapture.thrown(
                () => ProcessTerminationListeners.deliverFailure(eventName, new Error("never delivered"), binding.listeners, "the guard under test"),
                Error
            );

            expect(failure.message).toBe(
                `Refusing to emit ${eventName}: the process holds 1 listener(s) the guard under test did not bind, ` +
                "and 2 in all, so the delivery would not reach it alone."
            );
            expect(heard).toEqual([]);
        });

        test("refuses when nothing listens for the failure, so a guard that never attached cannot pass unseen", () =>
        {
            expect(() => ProcessTerminationListeners.deliverFailure(
                "uncaughtException",
                new Error("never delivered"),
                ProcessTerminationListeners.none(),
                "the guard under test"
            )).toThrow("the process holds 0 listener(s) the guard under test did not bind, and 0 in all");
        });
    });

    describe("removeBoundSince()", () =>
    {
        test("removes every listener bound since the baseline, for each event, and keeps the ones the baseline holds", () =>
        {
            const keptListener = (): void => {};

            process.on("SIGTERM", keptListener);

            const baseline = ProcessTerminationListeners.current();

            process.on("SIGTERM", () => {});
            process.on("SIGINT", () => {});
            process.on("SIGINT", () => {});
            process.on("SIGHUP", () => {});
            process.on("uncaughtException", () => {});
            process.on("unhandledRejection", () => {});
            ProcessTerminationListeners.removeBoundSince(baseline);

            expect(ProcessTerminationListeners.current()).toEqual(baseline);
            expect(ProcessTerminationListeners.current().SIGTERM).toContain(keptListener);
        });

        test("leaves the process as it was when nothing was bound since the baseline", () =>
        {
            const baseline = ProcessTerminationListeners.current();

            ProcessTerminationListeners.removeBoundSince(baseline);

            expect(ProcessTerminationListeners.current()).toEqual(baseline);
        });

        test("removes a listener bound twice since the baseline, both bindings of it", () =>
        {
            const baseline = ProcessTerminationListeners.current();
            const boundTwice = (): void => {};

            process.on("SIGINT", boundTwice);
            process.on("SIGINT", boundTwice);
            ProcessTerminationListeners.removeBoundSince(baseline);

            expect(ProcessTerminationListeners.current().SIGINT).not.toContain(boundTwice);
        });
    });
});
