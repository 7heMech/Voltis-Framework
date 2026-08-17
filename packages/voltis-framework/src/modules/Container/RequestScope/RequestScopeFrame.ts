import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";

/**
 * The channel whose kernel opened the current request scope. `HTTP`
 * frames wrap one request, `CONSOLE` frames wrap one command
 * invocation, and `TEST` marks frames opened directly by test code.
 */
export const RequestScopeChannel = {
    HTTP: "http",
    CONSOLE: "console",
    TEST: "test",
} as const;

export type RequestScopeChannel = typeof RequestScopeChannel[keyof typeof RequestScopeChannel];

/**
 * The value carried by an active request scope: the invocation's
 * per-request instance store plus the channel context it was opened
 * for. One frame is created per invocation by the owning kernel and
 * shared by everything that runs inside it.
 *
 * `channelContext` is typed `object` because the Container module sits
 * below Http and Console in the dependency graph and cannot name their
 * context classes. Consumers narrow by checking `channel` first and
 * casting — `frame.channel === RequestScopeChannel.HTTP` means the
 * context is the HTTP `Context`; `CONSOLE` means the console
 * `CommandContext`. Never narrow with `instanceof`: the framework
 * bundle and dynamically-imported userland files can each carry their
 * own physical copy of a class, so class identity diverges across
 * copies (the dual-copy problem documented on `GlobalServiceSlot`) —
 * the channel string is the only copy-safe discriminant.
 */
export type RequestScopeFrame = {
    readonly requestScopedInstanceStore: RequestScopedInstanceStore;
    readonly channel: RequestScopeChannel;
    readonly channelContext: object;
};
