import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Command } from "@voltis/modules/Console/Command";
import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { ServeCommand } from "@voltis/modules/Console/Commands/ServeCommand";
import { defaultConsoleConfig } from "@voltis/modules/Console/Config/ConsoleConfig";
import { ConsoleKernel, type ConsoleKernelOptions } from "@voltis/modules/Console/ConsoleKernel";
import { ConsoleExceptionHandler } from "@voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandler";
import type { ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { FrameworkCommandRegistry } from "@voltis/modules/Console/Registry/FrameworkCommandRegistry";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { RequestScopedServiceSlot } from "@voltis/modules/Container/GlobalSlots/RequestScopedServiceSlot";
import { NoActiveRequestScopeError } from "@voltis/modules/Container/RequestScope/Errors/NoActiveRequestScopeError";
import { RequestScopeEndedError } from "@voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { CapturedConsoleStreams } from "@voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { StoreDisposalRecorder } from "@voltis/modules/Testing/Internal/Container/StoreDisposalRecorder";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * The console kernel's request scope: one frame per command invocation,
 * carrying that invocation's store and CommandContext, spanning the
 * command handler and its exception chain (whose store stays LIVE for
 * scoped reads) — with the bootless tier deliberately frameless and the
 * disposed-container guard failing loud at scope creation (the store
 * comes from the container factory, matching the HTTP channel). The
 * HTTP suite's concurrency and deferred-callback twins live here too:
 * concurrent invocations stay isolated, and an in-frame continuation
 * that outlives its invocation fails with the ended-scope error.
 */

class ScopedSession
{
    public readonly sessionTag: symbol = Symbol("console-session");
}

const sessionSlot = new RequestScopedServiceSlot<ScopedSession>({
    slotKey: "voltis.test.consoleRequestScope.sessionSlot",
    serviceLabel: "session() / ScopedSession",
    bootHint: "was used before the test bound a recipe. Bind one with sessionSlot.bind(...) first.",
});

class ScopeProbeCommand extends Command
{
    public static readonly signature = defineSignature("scope:probe");

    public static observedFrames: Array<RequestScopeFrame | null> = [];
    public static observedContexts: CommandContext[] = [];
    public static storeWasLiveDuringHandle: boolean[] = [];

    public handle(): void
    {
        const activeFrame = RequestScope.currentFrame();

        ScopeProbeCommand.observedFrames.push(activeFrame);
        ScopeProbeCommand.observedContexts.push(this.context);
        ScopeProbeCommand.storeWasLiveDuringHandle.push(
            activeFrame !== null && activeFrame.requestScopedInstanceStore.isDisposed === false
        );
    }
}

class SessionReadingCommand extends Command
{
    public static readonly signature = defineSignature("scope:session");

    public static observedSessions: ScopedSession[] = [];

    public async handle(): Promise<void>
    {
        SessionReadingCommand.observedSessions.push(await sessionSlot.get());
        SessionReadingCommand.observedSessions.push(await sessionSlot.get());
    }
}

class ClosureCapturingCommand extends Command
{
    public static readonly signature = defineSignature("scope:capture");

    public static capturedRead: (() => Promise<ScopedSession>) | null = null;

    public handle(): void
    {
        ClosureCapturingCommand.capturedRead = () => sessionSlot.get();
    }
}

class LongRunningProbeCommand extends Command
{
    public static readonly signature = defineSignature("scope:long-running");

    // The serve-shaped opt-out: this command declares that no request
    // scope should be opened around its invocation.
    public static override readonly runsInRequestScope: boolean = false;

    public static observedFrames: Array<RequestScopeFrame | null> = [];
    public static observedLiveScopes: boolean[] = [];

    public handle(): void
    {
        LongRunningProbeCommand.observedFrames.push(RequestScope.currentFrame());
        LongRunningProbeCommand.observedLiveScopes.push(RequestScope.hasActiveFrame());
    }
}

class StaggeredSessionCommand extends Command
{
    public static readonly signature = defineSignature("scope:staggered");

    public static invocationRecords: Array<{ readonly first: ScopedSession; readonly second: ScopedSession }> = [];

    public async handle(): Promise<void>
    {
        const first = await sessionSlot.get();

        // Yield long enough for a concurrently dispatched invocation to
        // run between this invocation's two reads.
        await waitMilliseconds(15);

        const second = await sessionSlot.get();

        StaggeredSessionCommand.invocationRecords.push({ first: first, second: second });
    }
}

class DeferredReadCommand extends Command
{
    public static readonly signature = defineSignature("scope:deferred");

    public static delayedRead: Promise<ScopedSession> | null = null;
    public static livenessObservedAfterDispatch: Array<{ readonly framePresent: boolean; readonly scopeLive: boolean }> = [];

    public handle(): void
    {
        DeferredReadCommand.delayedRead = (async () =>
        {
            await waitMilliseconds(25);

            DeferredReadCommand.livenessObservedAfterDispatch.push({
                framePresent: RequestScope.currentFrame() !== null,
                scopeLive: RequestScope.hasActiveFrame(),
            });

            return sessionSlot.get();
        })();
    }
}

class ScopeChainProbeError extends Error
{
    public static readonly displayName: string = "ScopeChainProbeError";

    public constructor(message: string)
    {
        super(message);
        this.name = "ScopeChainProbeError";
    }
}

class ExplodingScopedCommand extends Command
{
    public static readonly signature = defineSignature("scope:explode");

    public handle(): void
    {
        throw new ScopeChainProbeError("scope chain probe boom");
    }
}

/** An opted-out command that throws, called in-process to see where its failure goes. */
class ExplodingOptedOutCommand extends Command
{
    public static readonly signature = defineSignature("scope:explode-opted-out");

    public static override readonly runsInRequestScope: boolean = false;

    public handle(): void
    {
        throw new OptedOutProbeError("opted-out probe boom");
    }
}

class OptedOutProbeError extends Error
{
    public static readonly displayName: string = "OptedOutProbeError";

    public constructor(message: string)
    {
        super(message);
        this.name = "OptedOutProbeError";
    }
}

/** A command that finishes without a failure and asks for exit code 3. */
class NonZeroExitCommand extends Command
{
    public static readonly signature = defineSignature("scope:exit-three");

    public handle(): number
    {
        return 3;
    }
}

/** Reports a throw and passes it on: render() returns null, so the kernel's own chain answers it. */
class PassingOnConsoleHandler extends ConsoleExceptionHandler
{
    public override report(): ExceptionReport
    {
        return ExceptionReport.suppress();
    }
}

/** A command that throws, with a handler of its own that passes the throw on. */
class PassedOnExplodingCommand extends Command
{
    public static readonly signature = defineSignature("scope:explode-passed-on");

    public static override readonly exceptionHandler = PassingOnConsoleHandler;

    public handle(): void
    {
        throw new ScopeChainProbeError("passed on");
    }
}

let frameSeenByExceptionHandler: RequestScopeFrame | null = null;
let scopeWasLiveInExceptionHandler: boolean | null = null;
const sessionsSeenByExceptionHandler: ScopedSession[] = [];

class FrameObservingHandler extends ConsoleExceptionHandler
{
    public override report(): ExceptionReport
    {
        return ExceptionReport.suppress();
    }

    public override async render(): Promise<number | null>
    {
        frameSeenByExceptionHandler = RequestScope.currentFrame();
        scopeWasLiveInExceptionHandler = RequestScope.hasActiveFrame();
        // A real scoped read, not just frame presence: this rejects — and
        // the dispatch fails — if the store were disposed before the
        // exception chain runs.
        sessionsSeenByExceptionHandler.push(await sessionSlot.get());

        return 42;
    }
}

function createKernelWith(streams: ConsoleIoStreams, overrides: Partial<ConsoleKernelOptions>): ConsoleKernel
{
    return new ConsoleKernel({
        basePath: "/tmp",
        frameworkCommandRegistry: FrameworkCommandRegistry.standard(),
        consoleConfig: { ...defaultConsoleConfig, banner: false },
        streams: streams,
        ...overrides,
    });
}

function createContainerWithScopedSession(): ServiceContainer
{
    const container = createTestServiceContainer();
    container.requestScoped(ScopedSession, ScopedSession);

    return container;
}

async function captureRejection(pendingRead: Promise<unknown>): Promise<unknown>
{
    try
    {
        await pendingRead;
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("Expected the promise to reject, but it resolved.");
}

function waitMilliseconds(milliseconds: number): Promise<void>
{
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe("ConsoleKernel request scope (integration)", () => {
    beforeEach(() => {
        ScopeProbeCommand.observedFrames = [];
        ScopeProbeCommand.observedContexts = [];
        ScopeProbeCommand.storeWasLiveDuringHandle = [];
        SessionReadingCommand.observedSessions = [];
        ClosureCapturingCommand.capturedRead = null;
        LongRunningProbeCommand.observedFrames = [];
        LongRunningProbeCommand.observedLiveScopes = [];
        StaggeredSessionCommand.invocationRecords = [];
        DeferredReadCommand.delayedRead = null;
        DeferredReadCommand.livenessObservedAfterDispatch = [];
        frameSeenByExceptionHandler = null;
        scopeWasLiveInExceptionHandler = null;
        sessionsSeenByExceptionHandler.length = 0;
    });

    afterEach(() => {
        GlobalServiceSlot.unsealBinds();
        sessionSlot.reset();
    });

    test("a command observes the console frame carrying its own CommandContext and the invocation's store", async () => {
        const captured = CapturedConsoleStreams.create();
        const kernel = createKernelWith(captured.streams, {
            serviceContainer: createTestServiceContainer(),
            explicitCommands: [ScopeProbeCommand],
        });

        const exitCode = await kernel.handle(["scope:probe"]);

        expect(exitCode).toBe(0);

        const observedFrame = ScopeProbeCommand.observedFrames[0] ?? null;
        expect(observedFrame).not.toBeNull();
        expect(observedFrame?.channel).toBe(RequestScopeChannel.CONSOLE);
        // The frame's channel context IS the CommandContext the command
        // received — one invocation, one context, one frame.
        expect(observedFrame?.channelContext).toBe(ScopeProbeCommand.observedContexts[0] as CommandContext);
        // The store is live while the command runs, and the kernel's
        // finally disposes it once dispatch settles — the scope's validity
        // window is exactly the invocation.
        expect(ScopeProbeCommand.storeWasLiveDuringHandle).toEqual([true]);
        expect(observedFrame?.requestScopedInstanceStore.isDisposed).toBe(true);
    });

    test("a request-scoped slot resolves inside the command — memoised within one invocation, fresh across invocations", async () => {
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const captured = CapturedConsoleStreams.create();
        const kernel = createKernelWith(captured.streams, {
            serviceContainer: container,
            explicitCommands: [SessionReadingCommand],
        });

        expect(await kernel.handle(["scope:session"])).toBe(0);
        expect(await kernel.handle(["scope:session"])).toBe(0);

        const observedSessions = SessionReadingCommand.observedSessions;
        expect(observedSessions).toHaveLength(4);
        // Within one invocation the two reads share one instance…
        expect(observedSessions[1]).toBe(observedSessions[0] as ScopedSession);
        expect(observedSessions[3]).toBe(observedSessions[2] as ScopedSession);
        // …and the second invocation gets a fresh one.
        expect(observedSessions[2]).not.toBe(observedSessions[0] as ScopedSession);
    });

    test("a callback retained past the invocation does not inherit the frame — reading later fails with the no-active-scope error", async () => {
        // AsyncLocalStorage context follows async execution, not closure
        // creation: a function captured inside the frame but invoked after
        // dispatch runs in the caller's (frameless) context. The read
        // fails loud instead of silently spanning invocations.
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const captured = CapturedConsoleStreams.create();
        const kernel = createKernelWith(captured.streams, {
            serviceContainer: container,
            explicitCommands: [ClosureCapturingCommand],
        });

        expect(await kernel.handle(["scope:capture"])).toBe(0);

        const capturedRead = ClosureCapturingCommand.capturedRead;
        expect(capturedRead).not.toBeNull();

        const thrown = await captureRejection((capturedRead as () => Promise<ScopedSession>)());

        expect(thrown).toBeInstanceOf(NoActiveRequestScopeError);
        expect((thrown as NoActiveRequestScopeError).accessDescription).toBe("session() / ScopedSession");
    });

    test("the exception chain runs inside a LIVE frame — a userland console handler resolves request-scoped state, not just frame presence", async () => {
        // Frame presence alone would survive dispose() moving ahead of the
        // exception chain; the handler's real scoped read is what pins the
        // kernel guarantee that the store spans handler AND chain. Were the
        // store disposed first, the read would reject, the render would
        // fail, and the exit code below would not be the handler's.
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const captured = CapturedConsoleStreams.create();
        const kernel = createKernelWith(captured.streams, {
            serviceContainer: container,
            explicitCommands: [ExplodingScopedCommand],
            exceptionHandlers: [{ exceptions: [ScopeChainProbeError], handler: FrameObservingHandler }],
        });

        const exitCode = await kernel.handle(["scope:explode"]);

        expect(exitCode).toBe(42);
        expect(frameSeenByExceptionHandler).not.toBeNull();
        expect(frameSeenByExceptionHandler?.channel).toBe(RequestScopeChannel.CONSOLE);
        expect(scopeWasLiveInExceptionHandler).toBe(true);
        expect(sessionsSeenByExceptionHandler).toHaveLength(1);
        expect(sessionsSeenByExceptionHandler[0]).toBeInstanceOf(ScopedSession);
    });

    test("concurrent invocations stay isolated — interleaved commands hold distinct instances and never observe each other's", async () => {
        // Application.callCommand makes the console kernel reachable from
        // concurrent HTTP handlers, so the isolation contract is as real
        // here as on the HTTP channel: each invocation's two reads stay on
        // its own instance across the interleaving, and the two
        // invocations never share one.
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const captured = CapturedConsoleStreams.create();
        const kernel = createKernelWith(captured.streams, {
            serviceContainer: container,
            explicitCommands: [StaggeredSessionCommand],
        });

        const [firstExitCode, secondExitCode] = await Promise.all([
            kernel.handle(["scope:staggered"]),
            kernel.handle(["scope:staggered"]),
        ]);

        expect(firstExitCode).toBe(0);
        expect(secondExitCode).toBe(0);

        const invocationRecords = StaggeredSessionCommand.invocationRecords;
        expect(invocationRecords).toHaveLength(2);

        // Stable within each invocation…
        expect(invocationRecords[0]!.second).toBe(invocationRecords[0]!.first);
        expect(invocationRecords[1]!.second).toBe(invocationRecords[1]!.first);
        // …and distinct across the two, by identity.
        expect(invocationRecords[0]!.first).not.toBe(invocationRecords[1]!.first);
    });

    test("an in-frame continuation that outlives the invocation fails with the ended-scope error — the scope settles with the command", async () => {
        // The console twin of the HTTP deferred-continuation case, and the
        // one test that pins the dispose-in-finally placement from the
        // outside: async work started inside the invocation keeps the
        // frame, but once dispatch settles the store is disposed, so the
        // late read must surface the ended-scope explanation rather than
        // resolve a fresh instance that silently spans invocations.
        const container = createContainerWithScopedSession();
        sessionSlot.bind(ScopedSession, container);

        const captured = CapturedConsoleStreams.create();
        const kernel = createKernelWith(captured.streams, {
            serviceContainer: container,
            explicitCommands: [DeferredReadCommand],
        });

        expect(await kernel.handle(["scope:deferred"])).toBe(0);
        expect(DeferredReadCommand.delayedRead).not.toBeNull();

        const thrown = await captureRejection(
            DeferredReadCommand.delayedRead as Promise<ScopedSession>
        );

        expect(thrown).toBeInstanceOf(RequestScopeEndedError);
        expect((thrown as RequestScopeEndedError).serviceLabel).toBe("session() / ScopedSession");

        // The continuation still inherits the frame; the liveness read
        // reports the scope as over — the same split the HTTP twin pins.
        expect(DeferredReadCommand.livenessObservedAfterDispatch).toEqual([
            { framePresent: true, scopeLive: false },
        ]);
    });

    test("the bootless tier refuses userland commands before any scope exists — no frame is ever opened for them", async () => {
        // Without a container there is no store and no request scope. The
        // kernel enforces that upstream: userland (explicit) commands are
        // refused with the needs-application error, so no userland code
        // ever runs bootless to observe a missing frame. Framework-tier
        // commands (generators, keys) are the only bootless executions,
        // and they run without a scope by design.
        const captured = CapturedConsoleStreams.create();
        const kernel = createKernelWith(captured.streams, {
            explicitCommands: [ScopeProbeCommand],
        });

        const exitCode = await kernel.handle(["scope:probe"]);

        expect(exitCode).toBe(1);
        expect(captured.stderr()).toContain("needs a booted Voltis application");
        expect(ScopeProbeCommand.observedFrames).toHaveLength(0);
    });

    test("a command declaring runsInRequestScope false runs frameless even on the application tier", async () => {
        // The serve-shaped contract: a long-running host whose handle()
        // never settles must not sit inside a scope that would stay active
        // — its store never disposed — for the whole process. The opt-out
        // skips the store and the frame entirely.
        const captured = CapturedConsoleStreams.create();
        const kernel = createKernelWith(captured.streams, {
            serviceContainer: createTestServiceContainer(),
            explicitCommands: [LongRunningProbeCommand],
        });

        const exitCode = await kernel.handle(["scope:long-running"]);

        expect(exitCode).toBe(0);
        expect(LongRunningProbeCommand.observedFrames).toEqual([null]);
        expect(LongRunningProbeCommand.observedLiveScopes).toEqual([false]);
    });

    test("ServeCommand declares itself outside the request scope — the long-running host never opens one", () => {
        // Serve hosts the process: each HTTP request gets its own frame
        // from HttpKernel, and a command-level scope around the
        // never-settling serve handler would report an invocation that
        // never ends.
        expect(ServeCommand.runsInRequestScope).toBe(false);
    });

    test("a disposed container fails loud at scope creation — the store comes from the container factory, as on HTTP", async () => {
        const container = createTestServiceContainer();
        container.dispose();

        const captured = CapturedConsoleStreams.create();
        const kernel = createKernelWith(captured.streams, {
            serviceContainer: container,
            explicitCommands: [ScopeProbeCommand],
        });

        const exitCode = await kernel.handle(["scope:probe"]);

        expect(exitCode).toBe(1);
        // The failure is the container's own scope-creation guard, not an
        // opaque resolve error from deep inside the invoker.
        expect(captured.stderr()).toContain("Cannot open a request scope on a disposed service container");
        expect(ScopeProbeCommand.observedFrames).toHaveLength(0);
    });

    test("a disposed container bypasses userland exception handlers deliberately — they are container-resolved, so none could run", async () => {
        // The bypass is the contract, not an accident: userland console
        // handlers are resolved THROUGH the container (they may declare DI
        // dependencies), so with the container disposed no handler can be
        // constructed — routing the failure into the chain would only
        // cascade the same ContainerDisposedError one layer later. The
        // scope-creation guard fails first instead, rendering through the
        // framework default with the clear message, exactly as a disposed
        // container bypasses every HTTP exception layer on that channel.
        const container = createTestServiceContainer();
        container.dispose();

        const captured = CapturedConsoleStreams.create();
        const kernel = createKernelWith(captured.streams, {
            serviceContainer: container,
            explicitCommands: [ExplodingScopedCommand],
            exceptionHandlers: [{ exceptions: [Error], handler: FrameObservingHandler }],
        });

        const exitCode = await kernel.handle(["scope:explode"]);

        // The framework default rendered (exit 1) — never the handler's 42 —
        // and the handler recorded nothing: it was never constructed.
        expect(exitCode).toBe(1);
        expect(captured.stderr()).toContain("Cannot open a request scope on a disposed service container");
        expect(frameSeenByExceptionHandler).toBeNull();
        expect(sessionsSeenByExceptionHandler).toHaveLength(0);
    });

    test("a console frame nested inside an http-shaped frame shadows it for the command and restores it afterwards", async () => {
        // The Application.callCommand shape: an HTTP handler dispatches a
        // console command mid-request. The command's async graph sees the
        // console frame; the handler's own frame — store included — is
        // restored once the command settles.
        const container = createTestServiceContainer();
        const outerFrame: RequestScopeFrame = {
            requestScopedInstanceStore: container.createRequestScopedInstanceStore(),
            channel: RequestScopeChannel.HTTP,
            channelContext: {},
            parentFrame: null,
        };

        const captured = CapturedConsoleStreams.create();
        const kernel = createKernelWith(captured.streams, {
            serviceContainer: container,
            explicitCommands: [ScopeProbeCommand],
        });

        await RequestScope.run(outerFrame, async () => {
            expect(await kernel.handle(["scope:probe"])).toBe(0);

            const frameSeenByCommand = ScopeProbeCommand.observedFrames[0] ?? null;
            expect(frameSeenByCommand?.channel).toBe(RequestScopeChannel.CONSOLE);
            expect(frameSeenByCommand).not.toBe(outerFrame);

            const restoredFrame = RequestScope.requireFrame();
            expect(restoredFrame).toBe(outerFrame);
            expect(restoredFrame.requestScopedInstanceStore).toBe(outerFrame.requestScopedInstanceStore);
        });
    });

    test("a command called in-process opens a frame of its own, with its own store, whose parent is its caller's frame", async () => {
        // One request: the command keeps its own store, and so its own
        // unit of work, while what the request shares reads the chain.
        const container = createTestServiceContainer();
        const outerFrame: RequestScopeFrame = {
            requestScopedInstanceStore: container.createRequestScopedInstanceStore(),
            channel: RequestScopeChannel.HTTP,
            channelContext: {},
            parentFrame: null,
        };

        const captured = CapturedConsoleStreams.create();
        const kernel = createKernelWith(captured.streams, {
            serviceContainer: container,
            explicitCommands: [ScopeProbeCommand],
        });

        await RequestScope.run(outerFrame, async () => {
            expect(await kernel.handle(["scope:probe"])).toBe(0);
        });

        const frameSeenByCommand = ScopeProbeCommand.observedFrames[0] ?? null;

        expect(frameSeenByCommand?.parentFrame).toBe(outerFrame);
        expect(frameSeenByCommand?.requestScopedInstanceStore).not.toBe(outerFrame.requestScopedInstanceStore);
    });

    test("a command run with no frame around it starts a request of its own: its frame has no parent", async () => {
        const container = createTestServiceContainer();
        const captured = CapturedConsoleStreams.create();
        const kernel = createKernelWith(captured.streams, {
            serviceContainer: container,
            explicitCommands: [ScopeProbeCommand],
        });

        expect(await kernel.handle(["scope:probe"])).toBe(0);
        expect(ScopeProbeCommand.observedFrames[0]?.parentFrame).toBeNull();
    });

    // Regression: a command declaring runsInRequestScope = false opened no
    // frame of its own, so called in-process it ran in its caller's frame
    // and could stage into the caller's unit of work.
    test("a runsInRequestScope = false command called in-process runs outside any frame, its caller's included", async () => {
        const container = createTestServiceContainer();
        const outerFrame: RequestScopeFrame = {
            requestScopedInstanceStore: container.createRequestScopedInstanceStore(),
            channel: RequestScopeChannel.HTTP,
            channelContext: {},
            parentFrame: null,
        };

        const captured = CapturedConsoleStreams.create();
        const kernel = createKernelWith(captured.streams, {
            serviceContainer: container,
            explicitCommands: [LongRunningProbeCommand],
        });

        await RequestScope.run(outerFrame, async () => {
            expect(await kernel.handle(["scope:long-running"])).toBe(0);
            // The caller's frame is its own again once the command returns.
            expect(RequestScope.currentFrame()).toBe(outerFrame);
        });

        expect(LongRunningProbeCommand.observedFrames).toEqual([null]);
        expect(LongRunningProbeCommand.observedLiveScopes).toEqual([false]);
    });

    test("a runsInRequestScope = false command that throws, called in-process, comes back as an exit code, never as a throw into its caller", async () => {
        const container = createTestServiceContainer();
        const outerFrame: RequestScopeFrame = {
            requestScopedInstanceStore: container.createRequestScopedInstanceStore(),
            channel: RequestScopeChannel.HTTP,
            channelContext: {},
            parentFrame: null,
        };

        const captured = CapturedConsoleStreams.create();
        const kernel = createKernelWith(captured.streams, {
            serviceContainer: container,
            explicitCommands: [ExplodingOptedOutCommand],
        });

        const exitCode = await RequestScope.run(outerFrame, async () => await kernel.handle(["scope:explode-opted-out"]));

        // With no store of its own, the command's failure meets the
        // framework's default rendering, which reports it and returns 1.
        expect(exitCode).toBe(1);
        expect(captured.stderr()).toContain("opted-out probe boom");
        // The caller's store is untouched: its outcome is its own to record.
        expect(outerFrame.requestScopedInstanceStore.isDisposed).toBe(false);
    });

    describe("the outcome an invocation's store is disposed with", () => {
        test("a command that finishes completed", async () => {
            const container = createTestServiceContainer();
            const recorder = new StoreDisposalRecorder(container);
            const kernel = createKernelWith(CapturedConsoleStreams.create().streams, {
                serviceContainer: container,
                explicitCommands: [ScopeProbeCommand],
            });

            expect(await kernel.handle(["scope:probe"])).toBe(0);
            expect(recorder.disposedOutcomes).toEqual([{ outcome: "completed" }]);
        });

        test("a non-zero exit code is the command's answer, not a failure: the invocation completed", async () => {
            const container = createTestServiceContainer();
            const recorder = new StoreDisposalRecorder(container);
            const kernel = createKernelWith(CapturedConsoleStreams.create().streams, {
                serviceContainer: container,
                explicitCommands: [NonZeroExitCommand],
            });

            expect(await kernel.handle(["scope:exit-three"])).toBe(3);
            expect(recorder.disposedOutcomes).toEqual([{ outcome: "completed" }]);
        });

        test("a throw no handler of the command's own answers is caught by the kernel, and the invocation failed because it threw", async () => {
            const container = createTestServiceContainer();
            const recorder = new StoreDisposalRecorder(container);
            const captured = CapturedConsoleStreams.create();
            const kernel = createKernelWith(captured.streams, {
                serviceContainer: container,
                explicitCommands: [ExplodingScopedCommand],
            });

            expect(await kernel.handle(["scope:explode"])).toBe(1);
            expect(captured.stderr()).toContain("scope chain probe boom");
            expect(recorder.disposedOutcomes).toEqual([{ outcome: "failed", reason: "threw" }]);
        });

        test("a throw the command's own handler passes on reaches the kernel's catch, and still ends as threw", async () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingleton(PassingOnConsoleHandler, new PassingOnConsoleHandler());
            const recorder = new StoreDisposalRecorder(container);
            const kernel = createKernelWith(CapturedConsoleStreams.create().streams, {
                serviceContainer: container,
                explicitCommands: [PassedOnExplodingCommand],
            });

            expect(await kernel.handle(["scope:explode-passed-on"])).toBe(1);
            expect(recorder.disposedOutcomes).toEqual([{ outcome: "failed", reason: "threw" }]);
        });
    });
});
