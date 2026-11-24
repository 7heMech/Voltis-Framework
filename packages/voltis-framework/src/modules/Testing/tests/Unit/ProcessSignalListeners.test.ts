import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ProcessSignalListeners } from "@voltis/modules/Testing/Internal/Process/ProcessSignalListeners";
import type { SignalListenerSnapshot, TerminationSignalName } from "@voltis/modules/Testing/Internal/Process/ProcessSignalListeners";

/**
 * How a unit suite delivers SIGTERM, SIGINT and SIGHUP to the code under test
 * without a real signal: which listeners count as the code's own, the
 * refusal that keeps a delivery from reaching anything else on the
 * process, and the sweep that leaves no listener behind for the next
 * case. Each case binds plain recording listeners on this process, and
 * the teardown removes every listener bound during it, so no case's
 * listener can hear another's delivery.
 */

let listenersBeforeCase: SignalListenerSnapshot = { SIGTERM: [], SIGINT: [], SIGHUP: [] };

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
    listenersBeforeCase = ProcessSignalListeners.current();
});

afterEach(() =>
{
    ProcessSignalListeners.removeBoundSince(listenersBeforeCase);
});

describe("ProcessSignalListeners", () =>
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

            const current = ProcessSignalListeners.current();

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
            const binding = ProcessSignalListeners.boundBy(() =>
            {
                process.on("SIGTERM", termination);
                process.on("SIGINT", interruption);

                return "the binding's result";
            });

            expect(binding.result).toBe("the binding's result");
            expect(binding.listeners).toEqual({ SIGTERM: [termination], SIGINT: [interruption], SIGHUP: [] });
        });

        test("boundBy() reports no listeners for a call that bound none", () =>
        {
            expect(ProcessSignalListeners.boundBy(() => 7).listeners).toEqual({ SIGTERM: [], SIGINT: [], SIGHUP: [] });
        });
    });

    describe("deliver()", () =>
    {
        test.each(["SIGTERM", "SIGINT", "SIGHUP"] as const)("delivers %s to the listeners the code under test bound, and to no other signal's", (signalName: TerminationSignalName) =>
        {
            const heard: string[] = [];
            const binding = ProcessSignalListeners.boundBy(() =>
            {
                process.on("SIGTERM", recordingListener(heard, "SIGTERM"));
                process.on("SIGINT", recordingListener(heard, "SIGINT"));
                process.on("SIGHUP", recordingListener(heard, "SIGHUP"));
            });

            ProcessSignalListeners.deliver(signalName, binding.listeners, "the code under test");

            expect(heard).toEqual([signalName]);
        });

        test("delivers each time it is called, so a case can deliver one signal several times", () =>
        {
            const heard: string[] = [];
            const binding = ProcessSignalListeners.boundBy(() =>
            {
                process.on("SIGINT", recordingListener(heard, "press"));
            });

            ProcessSignalListeners.deliver("SIGINT", binding.listeners, "the code under test");
            ProcessSignalListeners.deliver("SIGINT", binding.listeners, "the code under test");

            expect(heard).toEqual(["press", "press"]);
        });

        test("refuses while the process holds a listener the code under test did not bind, and calls neither listener", () =>
        {
            const heard: string[] = [];
            const binding = ProcessSignalListeners.boundBy(() =>
            {
                process.on("SIGTERM", recordingListener(heard, "own"));
            });

            process.on("SIGTERM", recordingListener(heard, "stranger"));

            const failure = FailureCapture.thrown(
                () => ProcessSignalListeners.deliver("SIGTERM", binding.listeners, "the supervisor under test"),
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
            const binding = ProcessSignalListeners.boundBy(() =>
            {
                process.on("SIGINT", () => {});
            });

            expect(() => ProcessSignalListeners.deliver("SIGTERM", binding.listeners, "the code under test")).toThrow(
                "the process holds 0 listener(s) the code under test did not bind, and 0 in all"
            );
        });

        test("refuses once the code under test has removed its listeners, so a delivery after a detach is never lost unseen", () =>
        {
            const heard: string[] = [];
            const ownListener = recordingListener(heard, "own");
            const binding = ProcessSignalListeners.boundBy(() =>
            {
                process.on("SIGTERM", ownListener);
            });

            process.off("SIGTERM", ownListener);

            expect(() => ProcessSignalListeners.deliver("SIGTERM", binding.listeners, "the code under test")).toThrow(
                "Refusing to emit SIGTERM"
            );
            expect(heard).toEqual([]);
        });
    });

    describe("removeBoundSince()", () =>
    {
        test("removes every listener bound since the baseline, for each signal, and keeps the ones the baseline holds", () =>
        {
            const keptListener = (): void => {};

            process.on("SIGTERM", keptListener);

            const baseline = ProcessSignalListeners.current();

            process.on("SIGTERM", () => {});
            process.on("SIGINT", () => {});
            process.on("SIGINT", () => {});
            process.on("SIGHUP", () => {});
            ProcessSignalListeners.removeBoundSince(baseline);

            expect(ProcessSignalListeners.current()).toEqual(baseline);
            expect(ProcessSignalListeners.current().SIGTERM).toContain(keptListener);
        });

        test("leaves the process as it was when nothing was bound since the baseline", () =>
        {
            const baseline = ProcessSignalListeners.current();

            ProcessSignalListeners.removeBoundSince(baseline);

            expect(ProcessSignalListeners.current()).toEqual(baseline);
        });

        test("removes a listener bound twice since the baseline, both bindings of it", () =>
        {
            const baseline = ProcessSignalListeners.current();
            const boundTwice = (): void => {};

            process.on("SIGINT", boundTwice);
            process.on("SIGINT", boundTwice);
            ProcessSignalListeners.removeBoundSince(baseline);

            expect(ProcessSignalListeners.current().SIGINT).not.toContain(boundTwice);
        });
    });
});
