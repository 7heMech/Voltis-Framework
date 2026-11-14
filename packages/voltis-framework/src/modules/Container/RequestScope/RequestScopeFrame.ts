import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";

/**
 * The channel whose kernel opened the current request scope. `HTTP`
 * frames wrap one request, `CONSOLE` frames wrap one command invocation
 * and `JOB` frames wrap one attempt of a queued job — the three
 * kernel-opened values. The other two mark frames no kernel opened:
 * `OUT_OF_BAND` for real work outside any kernel (scripts, warm-ups),
 * which `container.runInScope()` opens, and `TEST` strictly for test
 * code, opened with `RequestScope.run(...)`. Keep them apart — consumers
 * narrow behaviour on this string, and production work identifying as
 * a test would misdirect any channel-conditional logic or diagnostic
 * that echoes the channel.
 */
export const RequestScopeChannel = {
    HTTP: "http",
    CONSOLE: "console",
    JOB: "job",
    OUT_OF_BAND: "out-of-band",
    TEST: "test",
} as const;

export type RequestScopeChannel = typeof RequestScopeChannel[keyof typeof RequestScopeChannel];

/**
 * The value carried by an active request scope: the invocation's
 * per-request instance store plus the channel context it was opened
 * for. One frame is created per invocation by the owning kernel and
 * shared by everything that runs inside it.
 *
 * `parentFrame` is the frame this one was opened in when both belong
 * to one request: a command called in-process — by an HTTP handler,
 * another command, or out-of-band work — opens a frame of its own
 * whose parent is the frame current at the call. Every other frame
 * starts a request of its own, with `null`: an HTTP request, a command
 * run from the command line, a job's attempt, and out-of-band work.
 * The command keeps its own store, and with it its own unit of work;
 * what spans the request is the Database module's sticky routing and
 * its open-manual-transaction refusal, through
 * `RequestScope.liveFrameChain()`, and the ownership of the objects
 * the ORM hands out, which the command shares with its caller.
 *
 * `channelContext` is typed `object` because the Container module sits
 * below Http, Console and Job in the dependency graph and cannot name
 * their context classes. Consumers narrow by checking `channel` first
 * and casting — `frame.channel === RequestScopeChannel.HTTP` means the
 * context is the HTTP `Context`; `CONSOLE` means the console
 * `CommandContext`; `JOB` means `JobContext`. Never narrow with
 * `instanceof`: the framework
 * bundle and dynamically-imported userland files can each carry their
 * own physical copy of a class, so class identity diverges across
 * copies (the dual-copy problem documented on `GlobalServiceSlot`) —
 * the channel string is the only copy-safe discriminant.
 */
export type RequestScopeFrame = {
    readonly requestScopedInstanceStore: RequestScopedInstanceStore;
    readonly channel: RequestScopeChannel;
    readonly channelContext: object;
    readonly parentFrame: RequestScopeFrame | null;
};
