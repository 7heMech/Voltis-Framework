import { describe, expect, test } from "bun:test";
import type { RequestLogUserIds } from "@voltis/modules/Logging/Contracts/RequestLogUserIdsReader";
import { RequestLogFrame } from "@voltis/modules/Logging/Internal/RequestLogFrame";

/**
 * `RequestLogFrame`, the logger's record of the request, job attempt or
 * command the calling code runs inside: its request id, and the reader
 * of the ids of the user it acts as. A record that named another
 * request's user would send an investigator after the wrong person, so
 * this file pins that nothing is read or attached outside a frame, that
 * a frame's reader answers for every read in it as the user is at that
 * moment, that a frame entered inside another shares the outer one's
 * user ids, that a frame entered on its own starts with none, and that
 * two requests running at once never read each other's ids.
 */

const NO_USER_IDS: RequestLogUserIds = { userId: null, impersonatorId: null };

/** A promise that settles on a later turn of the event loop, after a timer, so other frames' work runs first. */
async function afterATimer(): Promise<void>
{
    await new Promise<void>((resolve) =>
    {
        setTimeout(resolve, 0);
    });
}

/**
 * Runs a frame for `requestId` that attaches a reader answering `userId`,
 * waits for `released` and a timer, then reads its request id and user
 * ids.
 */
async function attachUserThenReadAfter(released: Promise<void>, requestId: string, userId: number): Promise<readonly [string | null, RequestLogUserIds]>
{
    return await RequestLogFrame.run(requestId, async () =>
    {
        RequestLogFrame.attachUserIdsReader(() => ({ userId: userId, impersonatorId: null }));
        await released;
        await afterATimer();

        return [RequestLogFrame.currentRequestId(), RequestLogFrame.currentUserIds()] as const;
    });
}

describe("RequestLogFrame — outside any frame", () =>
{
    test("there is no request id and no user id", () =>
    {
        expect(RequestLogFrame.currentRequestId()).toBeNull();
        expect(RequestLogFrame.currentUserIds()).toEqual(NO_USER_IDS);
    });

    test("attaching a reader answers no-frame and attaches nothing, so no later read outside a frame sees it", () =>
    {
        const attachment = RequestLogFrame.attachUserIdsReader(() => ({ userId: 42, impersonatorId: null }));

        expect(attachment).toBe("no-frame");
        expect(RequestLogFrame.currentUserIds()).toEqual(NO_USER_IDS);
        expect(RequestLogFrame.run("request-1", () => RequestLogFrame.currentUserIds())).toEqual(NO_USER_IDS);
    });
});

describe("RequestLogFrame — inside a frame", () =>
{
    test("a frame carries the request id it was entered with, or none when it was given none", () =>
    {
        expect(RequestLogFrame.run("request-1", () => RequestLogFrame.currentRequestId())).toBe("request-1");
        expect(RequestLogFrame.run(null, () => RequestLogFrame.currentRequestId())).toBeNull();
    });

    test("until a reader is attached the frame answers no user ids, and once one is, every read answers what the reader answers at that moment", () =>
    {
        let signedInUserId: number | null = null;

        const reads = RequestLogFrame.run("request-1", () =>
        {
            const beforeAttaching = RequestLogFrame.currentUserIds();
            const attachment = RequestLogFrame.attachUserIdsReader(() => ({ userId: signedInUserId, impersonatorId: null }));
            const asGuest = RequestLogFrame.currentUserIds();

            signedInUserId = 42;

            return [beforeAttaching, attachment, asGuest, RequestLogFrame.currentUserIds()];
        });

        expect(reads).toEqual([NO_USER_IDS, "attached", NO_USER_IDS, { userId: 42, impersonatorId: null }]);
    });

    test("a second reader attached in the same frame takes the place of the first", () =>
    {
        const userIds = RequestLogFrame.run("request-1", () =>
        {
            RequestLogFrame.attachUserIdsReader(() => ({ userId: 1, impersonatorId: null }));
            RequestLogFrame.attachUserIdsReader(() => ({ userId: 2, impersonatorId: null }));

            return RequestLogFrame.currentUserIds();
        });

        expect(userIds).toEqual({ userId: 2, impersonatorId: null });
    });

    test("the frame follows its async work across awaits and timers", async () =>
    {
        const userIds = await RequestLogFrame.run("request-1", async () =>
        {
            RequestLogFrame.attachUserIdsReader(() => ({ userId: 42, impersonatorId: null }));
            await afterATimer();

            return RequestLogFrame.currentUserIds();
        });

        expect(userIds).toEqual({ userId: 42, impersonatorId: null });
    });
});

describe("RequestLogFrame — frames inside frames", () =>
{
    test("a frame entered inside another keeps the outer frame's user ids, with a request id of its own", () =>
    {
        const inner = RequestLogFrame.run("outer-request", () =>
        {
            RequestLogFrame.attachUserIdsReader(() => ({ userId: 42, impersonatorId: null }));

            return RequestLogFrame.run("inner-work", () => [RequestLogFrame.currentRequestId(), RequestLogFrame.currentUserIds()]);
        });

        expect(inner).toEqual(["inner-work", { userId: 42, impersonatorId: null }]);
    });

    test("a reader attached inside an inner frame is read by the outer frame too, since both are one request", () =>
    {
        const outerUserIds = RequestLogFrame.run("outer-request", () =>
        {
            RequestLogFrame.run("inner-work", () =>
            {
                RequestLogFrame.attachUserIdsReader(() => ({ userId: 42, impersonatorId: 7 }));
            });

            return RequestLogFrame.currentUserIds();
        });

        expect(outerUserIds).toEqual({ userId: 42, impersonatorId: 7 });
    });

    test("a frame entered on its own starts with no reader, though the frame before it had one", () =>
    {
        RequestLogFrame.run("first-request", () =>
        {
            RequestLogFrame.attachUserIdsReader(() => ({ userId: 42, impersonatorId: null }));
        });

        expect(RequestLogFrame.run("second-request", () => RequestLogFrame.currentUserIds())).toEqual(NO_USER_IDS);
    });
});

describe("RequestLogFrame — requests running at once", () =>
{
    test("two requests running at once never read each other's ids, though the second attached its reader after the first", async () =>
    {
        const released = Promise.withResolvers<void>();

        // Each run attaches its reader before its first await, so both are
        // attached once both runs have begun.
        const reads = Promise.all([
            attachUserThenReadAfter(released.promise, "ada-request", 1),
            attachUserThenReadAfter(released.promise, "grace-request", 2),
        ]);

        released.resolve();

        expect(await reads).toEqual([
            ["ada-request", { userId: 1, impersonatorId: null }],
            ["grace-request", { userId: 2, impersonatorId: null }],
        ]);
    });
});
