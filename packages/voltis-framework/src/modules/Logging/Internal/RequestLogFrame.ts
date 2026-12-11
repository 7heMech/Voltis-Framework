import { AsyncLocalStorage } from "node:async_hooks";
import type { RequestLogUserIds, RequestLogUserIdsReader } from "#voltis/modules/Logging/Contracts/RequestLogUserIdsReader";

/**
 * The storage box lives on `globalThis` so every bundle copy shares ONE
 * `AsyncLocalStorage` instance: a frame entered through one copy must
 * be seen by a record logged through another. The full cross-bundle
 * rationale is documented once, on `GlobalServiceSlot`.
 */
const REQUEST_LOG_FRAME_STORAGE_KEY = Symbol.for("voltis.framework.RequestLogFrame.storage");

/**
 * Where a frame finds the reader of its request's user ids. One holder
 * is shared by a frame and every frame entered inside it, so a reader
 * attached in either is read by both.
 */
type RequestLogUserIdsHolder = {
    reader: RequestLogUserIdsReader | null;
};

type RequestLogFrameStore = {
    readonly requestId: string | null;
    readonly userIdsHolder: RequestLogUserIdsHolder;
};

const NO_USER_IDS: RequestLogUserIds = Object.freeze({ userId: null, impersonatorId: null });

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
 * - **The user ids are read, at each record, from a reader the Auth
 *   module attaches** through {@link attachUserIdsReader} when it loads
 *   the request's user. The reader answers from the request's sign-in
 *   as it is at that moment, so a sign-in, a sign-out or the start of
 *   signing in as another user shows in the next record with nothing
 *   else to call. Until a reader is attached, a record carries no user
 *   ids. Logging never imports Auth.
 * - **A frame entered inside another reads the outer one's user ids,**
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
                userIdsHolder: outerFrame === undefined ? { reader: null } : outerFrame.userIdsHolder,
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
     * The ids of the user the request around the calling code acts as
     * now, as its attached reader answers them. Both are `null` outside
     * any frame, and in a frame with no reader attached.
     */
    public static currentUserIds(): RequestLogUserIds
    {
        const currentFrame = RequestLogFrame.readStorage().getStore();

        if (currentFrame === undefined || currentFrame.userIdsHolder.reader === null)
        {
            return NO_USER_IDS;
        }

        return currentFrame.userIdsHolder.reader();
    }

    /**
     * Attaches the reader the request around the calling code answers
     * its user ids from, for every record logged in it from here on,
     * and answers `attached`. A second reader attached in the same
     * request takes the place of the first. Outside any frame there is
     * no request to attach it to: nothing is attached, and it answers
     * `no-frame`, for the caller to report.
     */
    public static attachUserIdsReader(reader: RequestLogUserIdsReader): "attached" | "no-frame"
    {
        const currentFrame = RequestLogFrame.readStorage().getStore();

        if (currentFrame === undefined)
        {
            return "no-frame";
        }

        currentFrame.userIdsHolder.reader = reader;

        return "attached";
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
