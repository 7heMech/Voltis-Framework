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
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * The console kernel's request scope: one frame per command invocation,
 * carrying that invocation's store and CommandContext, spanning the
 * command handler and its exception chain — with the bootless tier
 * deliberately frameless and the disposed-container guard failing loud
 * at scope creation (the store now comes from the container factory,
 * matching the HTTP channel).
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

let frameSeenByExceptionHandler: RequestScopeFrame | null = null;

class FrameObservingHandler extends ConsoleExceptionHandler
{
    public override report(): ExceptionReport
    {
        return ExceptionReport.suppress();
    }

    public override async render(): Promise<number | null>
    {
        frameSeenByExceptionHandler = RequestScope.currentFrame();

        return 42;
    }
}

type CapturedStreams = {
    readonly streams: ConsoleIoStreams;
    readonly stderr: () => string;
};

function createCapturedStreams(): CapturedStreams
{
    let stderrText = "";

    const stdoutStream = {
        isTTY: false,
        write: function (): boolean
        {
            return true;
        },
    } as unknown as NodeJS.WriteStream;

    const stderrStream = {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            stderrText += chunk;

            return true;
        },
    } as unknown as NodeJS.WriteStream;

    return {
        streams: { stdout: stdoutStream, stderr: stderrStream },
        stderr: () => stderrText,
    };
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

describe("ConsoleKernel request scope (integration)", () => {
    beforeEach(() => {
        ScopeProbeCommand.observedFrames = [];
        ScopeProbeCommand.observedContexts = [];
        ScopeProbeCommand.storeWasLiveDuringHandle = [];
        SessionReadingCommand.observedSessions = [];
        ClosureCapturingCommand.capturedRead = null;
        LongRunningProbeCommand.observedFrames = [];
        LongRunningProbeCommand.observedLiveScopes = [];
        frameSeenByExceptionHandler = null;
    });

    afterEach(() => {
        GlobalServiceSlot.unsealBinds();
        sessionSlot.reset();
    });

    test("a command observes the console frame carrying its own CommandContext and the invocation's store", async () => {
        const captured = createCapturedStreams();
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

        const captured = createCapturedStreams();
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

        const captured = createCapturedStreams();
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

    test("the exception chain runs inside the frame — a userland console handler observes the console scope", async () => {
        const captured = createCapturedStreams();
        const kernel = createKernelWith(captured.streams, {
            serviceContainer: createTestServiceContainer(),
            explicitCommands: [ExplodingScopedCommand],
            exceptionHandlers: [{ exceptions: [ScopeChainProbeError], handler: FrameObservingHandler }],
        });

        const exitCode = await kernel.handle(["scope:explode"]);

        expect(exitCode).toBe(42);
        expect(frameSeenByExceptionHandler).not.toBeNull();
        expect(frameSeenByExceptionHandler?.channel).toBe(RequestScopeChannel.CONSOLE);
    });

    test("the bootless tier refuses userland commands before any scope exists — no frame is ever opened for them", async () => {
        // Without a container there is no store and no request scope. The
        // kernel enforces that upstream: userland (explicit) commands are
        // refused with the needs-application error, so no userland code
        // ever runs bootless to observe a missing frame. Framework-tier
        // commands (generators, keys) are the only bootless executions,
        // and they run without a scope by design.
        const captured = createCapturedStreams();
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
        const captured = createCapturedStreams();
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

        const captured = createCapturedStreams();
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
        };

        const captured = createCapturedStreams();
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
});
