import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The storage box lives on `globalThis` so every bundle copy shares ONE
 * `AsyncLocalStorage` instance: a frame entered through one copy must
 * be seen by a record logged through another. The full cross-bundle
 * rationale is documented once, on `GlobalServiceSlot`.
 */
const REQUEST_LOG_FRAME_STORAGE_KEY = Symbol.for("voltis.framework.RequestLogFrame.storage");

/** The ids of the user a request acts as, which change as the request signs a user in or out. */
type RequestLogUserIds = {
    userId: string | number | null;
    impersonatorId: string | number | null;
};

type RequestLogFrameStore = {
    readonly requestId: string | null;
    readonly userIds: RequestLogUserIds;
};

type RequestLogFrameStorageBox = {
    readonly storage: AsyncLocalStorage<RequestLogFrameStore>;
};

/**
 * What the logger knows about the request, job attempt or command the
 * calling code runs inside, for the fields its processors add to every
 * record: the request's id, and the ids of the user it acts as.
 *
 * - **The HTTP kernel enters a frame around every request, and the job
 *   kernel around every attempt,** whatever the logging config says.
 *   Each processor decides only whether it writes its own fields.
 * - **A frame follows its async work,** across awaits and timers, so a
 *   record logged anywhere downstream reads the frame of the request
 *   that caused it.
 * - **The user ids start empty and are written by the Auth module,**
 *   each time the request's user changes: Logging never imports Auth,
 *   and Auth writes through {@link writeUserIds}.
 * - **A frame entered inside another keeps the outer one's user ids,**
 *   since it is the same request acting as the same user. A job runs in
 *   an async context of its own, with no outer frame, so it never
 *   carries the user of the request that queued it.
 *
 * Not in `FrameworkGlobalsReset`, like `RequestScope`: its `globalThis`
 * box holds only the `AsyncLocalStorage`, which holds nothing outside a
 * run. It is not exported from `voltis/logging`.
 */
export class RequestLogFrame
{
    public static readonly displayName: string = "RequestLogFrame";

    /** Runs `callback` inside a frame that carries `requestId`, which is `null` for a request that was given no id. */
    public static run<CallbackReturn>(requestId: string | null, callback: () => CallbackReturn): CallbackReturn
    {
        const storage = RequestLogFrame.readStorage();
        const outerFrame = storage.getStore();

        return storage.run(
            {
                requestId: requestId,
                userIds: outerFrame === undefined ? { userId: null, impersonatorId: null } : outerFrame.userIds,
            },
            callback
        );
    }

    /** The id the frame around the calling code carries, or `null` outside any frame and in one with no id. */
    public static currentRequestId(): string | null
    {
        const currentFrame = RequestLogFrame.readStorage().getStore();

        return currentFrame === undefined ? null : currentFrame.requestId;
    }

    /**
     * The ids of the user the request around the calling code acts as:
     * `userId` is `null` for a guest, and `impersonatorId` is the user
     * behind them while signed in as another user, `null` otherwise.
     * Both are `null` outside any frame.
     */
    public static currentUserIds(): { readonly userId: string | number | null; readonly impersonatorId: string | number | null }
    {
        const currentFrame = RequestLogFrame.readStorage().getStore();

        return currentFrame === undefined ? { userId: null, impersonatorId: null } : currentFrame.userIds;
    }

    /**
     * Records who the request around the calling code acts as, from
     * here on, and answers `written`. Called by the Auth module each
     * time that changes. Outside any frame there is no request to
     * record it for: nothing is written, and it answers `no-frame`, for
     * the caller to report.
     */
    public static writeUserIds(userId: string | number | null, impersonatorId: string | number | null): "written" | "no-frame"
    {
        const currentFrame = RequestLogFrame.readStorage().getStore();

        if (currentFrame === undefined)
        {
            return "no-frame";
        }

        currentFrame.userIds.userId = userId;
        currentFrame.userIds.impersonatorId = impersonatorId;

        return "written";
    }

    private static readStorage(): AsyncLocalStorage<RequestLogFrameStore>
    {
        const globalRecord = globalThis as Record<PropertyKey, unknown>;
        const existingBox = globalRecord[REQUEST_LOG_FRAME_STORAGE_KEY] as RequestLogFrameStorageBox | undefined;

        if (existingBox !== undefined)
        {
            return existingBox.storage;
        }

        const freshBox: RequestLogFrameStorageBox = { storage: new AsyncLocalStorage<RequestLogFrameStore>() };

        globalRecord[REQUEST_LOG_FRAME_STORAGE_KEY] = freshBox;

        return freshBox.storage;
    }
}
