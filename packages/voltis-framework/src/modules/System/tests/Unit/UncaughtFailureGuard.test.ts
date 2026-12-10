import { describe, expect, spyOn, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";

import { IsolatedFailure } from "@voltis/modules/Container/Errors/IsolatedFailure";
import { Logger } from "@voltis/modules/Logging/Logger";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { UncaughtFailureOrigin } from "@voltis/modules/System/Enums/UncaughtFailureOrigin";
import { UnhandledRejectionPolicy } from "@voltis/modules/System/Enums/UnhandledRejectionPolicy";
import { UncaughtFailureGuard } from "@voltis/modules/System/UncaughtFailures/UncaughtFailureGuard";
import { UncaughtFailureReporter } from "@voltis/modules/System/UncaughtFailures/UncaughtFailureReporter";

/**
 * What the uncaught-failure guard decides for each failure no kernel
 * caught. An uncaught exception always ends the process's run, an
 * unhandled rejection does only under the `'exit'` policy, and a failure
 * the framework had already contained (an `IsolatedFailure`) never does.
 * The first fatal failure starts a graceful shutdown and every later one
 * forces the exit, so the guard must tell the first from the rest.
 *
 * The guard is bound to an `EventEmitter` standing in for the process,
 * since the test runner takes real uncaught failures for itself, and to a
 * reporter that records each report, so a case reads both what was
 * reported and what the owner was asked to do. The case for the owner's
 * async context runs a real `AsyncLocalStorage`, since that is what
 * decides whether the shutdown inherits the failed request.
 */

/** The fixed text a reporter that throws, as a broken logger can, fails with. */
const REPORT_FAILURE_MESSAGE = "the logger could not be reached";

/** One report the guard made, in the order it made them. */
type RecordedReport =
    | { readonly kind: "fatal"; readonly origin: UncaughtFailureOrigin; readonly failure: unknown }
    | { readonly kind: "unhandled-rejection"; readonly failure: unknown }
    | { readonly kind: "isolated"; readonly failure: unknown };

/** A reporter that records each report rather than logging it, or throws when told to. */
class RecordingReporter extends UncaughtFailureReporter
{
    public readonly reports: RecordedReport[] = [];
    public throwsOnReport: boolean = false;

    public constructor()
    {
        super(new Logger({ minimumLevel: LogLevel.SILENT, defaultChannel: "Test", transports: [], processors: [], queueMaxSize: 10 }), () => false);
    }

    public override reportFatalFailure(origin: UncaughtFailureOrigin, failure: unknown): void
    {
        this.reports.push({ kind: "fatal", origin: origin, failure: failure });
        this.throwWhenTold();
    }

    public override reportUnhandledRejection(failure: unknown): void
    {
        this.reports.push({ kind: "unhandled-rejection", failure: failure });
        this.throwWhenTold();
    }

    public override reportIsolatedFailure(failure: unknown): void
    {
        this.reports.push({ kind: "isolated", failure: failure });
        this.throwWhenTold();
    }

    private throwWhenTold(): void
    {
        if (this.throwsOnReport)
        {
            throw new Error(REPORT_FAILURE_MESSAGE);
        }
    }
}

/** A guard under test, the stand-in process it listens on, and what it reported and asked of its owner. */
type GuardUnderTest = {
    readonly guard: UncaughtFailureGuard;
    readonly eventSource: EventEmitter;
    readonly reporter: RecordingReporter;
    readonly ownerCalls: string[];
    readonly contextRuns: string[];
};

/** Builds a guard over a fresh event source, recording each owner call and each run outside the failing context. */
function guardWith(policy: UnhandledRejectionPolicy): GuardUnderTest
{
    const eventSource = new EventEmitter();
    const reporter = new RecordingReporter();
    const ownerCalls: string[] = [];
    const contextRuns: string[] = [];
    const guard = new UncaughtFailureGuard({
        eventSource: eventSource,
        reporter: reporter,
        unhandledRejectionPolicy: policy,
        runOutsideFailingContext: (work) =>
        {
            contextRuns.push("outside the failing context");
            work();
        },
        onFatalFailure: () =>
        {
            ownerCalls.push("first fatal failure");
        },
        onRepeatedFatalFailure: () =>
        {
            ownerCalls.push("repeated fatal failure");
        },
    });

    guard.attach();

    return { guard: guard, eventSource: eventSource, reporter: reporter, ownerCalls: ownerCalls, contextRuns: contextRuns };
}

/** Delivers an uncaught exception to the guard, as the runtime does. */
function throwUncaught(underTest: GuardUnderTest, thrown: unknown): void
{
    underTest.eventSource.emit("uncaughtException", thrown, "uncaughtException");
}

/** Delivers an unhandled rejection to the guard, as the runtime does, with a promise that never fails the test. */
function rejectUnhandled(underTest: GuardUnderTest, reason: unknown): void
{
    const rejectedPromise = Promise.reject(reason);

    void Promise.allSettled([rejectedPromise]);
    underTest.eventSource.emit("unhandledRejection", reason, rejectedPromise);
}

/** Captures what is written to stderr while `action` runs, writing none of it. */
function stderrWrittenWhile(action: () => void): readonly string[]
{
    const stderrWrite = spyOn(process.stderr, "write").mockImplementation(() => true);

    try
    {
        action();

        return stderrWrite.mock.calls.map((writeArguments) => String(writeArguments[0]));
    }
    finally
    {
        stderrWrite.mockRestore();
    }
}

describe("UncaughtFailureGuard", () =>
{
    describe("its listeners", () =>
    {
        test("attach() binds one listener for each of the two failure events, and detach() removes exactly those", () =>
        {
            const eventSource = new EventEmitter();
            const otherListener = (): void => {};

            eventSource.on("uncaughtException", otherListener);

            const guard = new UncaughtFailureGuard({
                eventSource: eventSource,
                reporter: new RecordingReporter(),
                unhandledRejectionPolicy: UnhandledRejectionPolicy.Log,
                runOutsideFailingContext: (work) => work(),
                onFatalFailure: () => {},
                onRepeatedFatalFailure: () => {},
            });

            guard.attach();

            expect(eventSource.listenerCount("uncaughtException")).toBe(2);
            expect(eventSource.listenerCount("unhandledRejection")).toBe(1);

            guard.detach();

            expect(eventSource.listeners("uncaughtException")).toEqual([otherListener]);
            expect(eventSource.listenerCount("unhandledRejection")).toBe(0);
        });

        test("attach() and detach() each act once however many times they are called", () =>
        {
            const underTest = guardWith(UnhandledRejectionPolicy.Log);

            underTest.guard.attach();

            expect(underTest.eventSource.listenerCount("uncaughtException")).toBe(1);
            expect(underTest.eventSource.listenerCount("unhandledRejection")).toBe(1);

            underTest.guard.detach();
            underTest.guard.detach();

            expect(underTest.eventSource.listenerCount("uncaughtException")).toBe(0);
            expect(underTest.eventSource.listenerCount("unhandledRejection")).toBe(0);
        });

        test("a detached guard hears nothing", () =>
        {
            const underTest = guardWith(UnhandledRejectionPolicy.Exit);

            underTest.guard.detach();
            underTest.eventSource.on("uncaughtException", () => {});
            throwUncaught(underTest, new Error("after the detach"));

            expect(underTest.reporter.reports).toEqual([]);
            expect(underTest.ownerCalls).toEqual([]);
        });
    });

    describe("an uncaught exception ends the process's run", () =>
    {
        test("the first is reported as fatal and handed to the owner once, outside the failing context", () =>
        {
            const underTest = guardWith(UnhandledRejectionPolicy.Log);
            const thrown = new Error("thrown in a timer");

            throwUncaught(underTest, thrown);

            expect(underTest.reporter.reports).toEqual([
                { kind: "fatal", origin: UncaughtFailureOrigin.UncaughtException, failure: thrown },
            ]);
            expect(underTest.ownerCalls).toEqual(["first fatal failure"]);
            expect(underTest.contextRuns).toEqual(["outside the failing context"]);
        });

        test("every later one is reported too and handed on as a repeat, which forces the exit", () =>
        {
            const underTest = guardWith(UnhandledRejectionPolicy.Log);

            throwUncaught(underTest, new Error("first"));
            throwUncaught(underTest, new Error("second"));
            throwUncaught(underTest, new Error("third"));

            expect(underTest.reporter.reports.map((report) => report.kind)).toEqual(["fatal", "fatal", "fatal"]);
            expect(underTest.ownerCalls).toEqual(["first fatal failure", "repeated fatal failure", "repeated fatal failure"]);
        });

        test.each([
            ["undefined", undefined],
            ["null", null],
            ["a string", "a thrown string"],
            ["a plain object", { code: "E_NOT_AN_ERROR" }],
            ["a number", 42],
        ])("a thrown value that is not an Error (%s) is still a fatal failure, reported as it was thrown", (_description, thrown: unknown) =>
        {
            const underTest = guardWith(UnhandledRejectionPolicy.Log);

            throwUncaught(underTest, thrown);

            expect(underTest.reporter.reports).toEqual([
                { kind: "fatal", origin: UncaughtFailureOrigin.UncaughtException, failure: thrown },
            ]);
            expect(underTest.ownerCalls).toEqual(["first fatal failure"]);
        });
    });

    describe("an unhandled rejection, by the 'app.unhandledRejections' policy", () =>
    {
        test("under 'log' it is reported and the process continues: the owner is never asked to stop", () =>
        {
            const underTest = guardWith(UnhandledRejectionPolicy.Log);
            const reason = new Error("rejected with nothing awaiting it");

            rejectUnhandled(underTest, reason);
            rejectUnhandled(underTest, reason);

            expect(underTest.reporter.reports).toEqual([
                { kind: "unhandled-rejection", failure: reason },
                { kind: "unhandled-rejection", failure: reason },
            ]);
            expect(underTest.ownerCalls).toEqual([]);
        });

        test("under 'exit' it is a fatal failure, reported with its own origin and handed to the owner", () =>
        {
            const underTest = guardWith(UnhandledRejectionPolicy.Exit);
            const reason = new Error("rejected with nothing awaiting it");

            rejectUnhandled(underTest, reason);

            expect(underTest.reporter.reports).toEqual([
                { kind: "fatal", origin: UncaughtFailureOrigin.UnhandledRejection, failure: reason },
            ]);
            expect(underTest.ownerCalls).toEqual(["first fatal failure"]);
        });

        test("under 'exit' a rejection and an exception share one count, so whichever comes second is the repeat", () =>
        {
            const underTest = guardWith(UnhandledRejectionPolicy.Exit);

            rejectUnhandled(underTest, new Error("the rejection came first"));
            throwUncaught(underTest, new Error("the exception came second"));

            expect(underTest.ownerCalls).toEqual(["first fatal failure", "repeated fatal failure"]);
        });

        test("under 'log' a rejection does not use up the first fatal failure, so a later exception starts the shutdown", () =>
        {
            const underTest = guardWith(UnhandledRejectionPolicy.Log);

            rejectUnhandled(underTest, new Error("only logged"));
            throwUncaught(underTest, new Error("the first fatal failure"));

            expect(underTest.ownerCalls).toEqual(["first fatal failure"]);
        });
    });

    describe("a failure the framework had already contained (an IsolatedFailure)", () =>
    {
        test.each([UnhandledRejectionPolicy.Log, UnhandledRejectionPolicy.Exit])("is reported and the process continues under '%s'", (policy: UnhandledRejectionPolicy) =>
        {
            const underTest = guardWith(policy);
            const isolated = new IsolatedFailure("A listener threw while a request scope was being disposed.", {
                cause: new Error("listener failed"),
            });

            throwUncaught(underTest, isolated);

            expect(underTest.reporter.reports).toEqual([{ kind: "isolated", failure: isolated }]);
            expect(underTest.ownerCalls).toEqual([]);
        });

        test("does not use up the first fatal failure, so a later real exception still starts the shutdown", () =>
        {
            const underTest = guardWith(UnhandledRejectionPolicy.Log);

            throwUncaught(underTest, new IsolatedFailure("contained", { cause: new Error("listener failed") }));
            throwUncaught(underTest, new Error("a real uncaught exception"));

            expect(underTest.ownerCalls).toEqual(["first fatal failure"]);
        });

        test("an Error that merely carries the name IsolatedFailure is not one, and ends the run", () =>
        {
            const underTest = guardWith(UnhandledRejectionPolicy.Log);
            const lookalike = new Error("not marked by the framework");

            lookalike.name = "IsolatedFailure";
            throwUncaught(underTest, lookalike);

            expect(underTest.reporter.reports.map((report) => report.kind)).toEqual(["fatal"]);
            expect(underTest.ownerCalls).toEqual(["first fatal failure"]);
        });
    });

    describe("the async context the owner is called in", () =>
    {
        test("the report is made in the failing code's context, and the owner is called outside it, so the shutdown never runs as the failed request", () =>
        {
            const requestFrame = new AsyncLocalStorage<{ readonly requestId: string }>();
            const runOutsideAnyRequest = AsyncLocalStorage.snapshot();
            const storeSeenByReport: unknown[] = [];
            const storeSeenByOwner: unknown[] = [];
            const eventSource = new EventEmitter();

            class FrameReadingReporter extends RecordingReporter
            {
                public override reportFatalFailure(origin: UncaughtFailureOrigin, failure: unknown): void
                {
                    storeSeenByReport.push(requestFrame.getStore());
                    super.reportFatalFailure(origin, failure);
                }
            }

            const guard = new UncaughtFailureGuard({
                eventSource: eventSource,
                reporter: new FrameReadingReporter(),
                unhandledRejectionPolicy: UnhandledRejectionPolicy.Log,
                runOutsideFailingContext: (work) => runOutsideAnyRequest(work),
                onFatalFailure: () =>
                {
                    storeSeenByOwner.push(requestFrame.getStore());
                },
                onRepeatedFatalFailure: () => {},
            });

            guard.attach();
            requestFrame.run({ requestId: "request-7" }, () =>
            {
                eventSource.emit("uncaughtException", new Error("thrown inside the request"), "uncaughtException");
            });

            expect(storeSeenByReport).toEqual([{ requestId: "request-7" }]);
            expect(storeSeenByOwner).toEqual([undefined]);
        });
    });

    describe("a report that throws", () =>
    {
        test("never escapes the listener: the failure and the report's own failure go to stderr, and the shutdown still starts", () =>
        {
            const underTest = guardWith(UnhandledRejectionPolicy.Log);

            underTest.reporter.throwsOnReport = true;

            const stderrLines = stderrWrittenWhile(() =>
            {
                expect(() => throwUncaught(underTest, new Error("thrown in a timer"))).not.toThrow();
            });

            expect(underTest.ownerCalls).toEqual(["first fatal failure"]);
            expect(stderrLines).toEqual([
                "A failure no handler caught could not be reported: Error: thrown in a timer\n",
                `Reporting it failed: Error: ${REPORT_FAILURE_MESSAGE}\n`,
            ]);
        });

        test("never escapes the listener for a failure the process continues after either", () =>
        {
            const underTest = guardWith(UnhandledRejectionPolicy.Log);

            underTest.reporter.throwsOnReport = true;

            const stderrLines = stderrWrittenWhile(() =>
            {
                expect(() => rejectUnhandled(underTest, new Error("rejected"))).not.toThrow();
                expect(() => throwUncaught(underTest, new IsolatedFailure("contained", { cause: null }))).not.toThrow();
            });

            expect(underTest.ownerCalls).toEqual([]);
            expect(stderrLines).toHaveLength(4);
        });
    });
});
