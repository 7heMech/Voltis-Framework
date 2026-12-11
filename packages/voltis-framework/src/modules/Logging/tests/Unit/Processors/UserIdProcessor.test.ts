import { describe, expect, test } from "bun:test";
import type { RequestLogUserIds } from "#voltis/modules/Logging/Contracts/RequestLogUserIdsReader";
import { RequestLogFrame } from "#voltis/modules/Logging/Internal/RequestLogFrame";
import { UserIdProcessor } from "#voltis/modules/Logging/Processors/UserIdProcessor";
import { createTestLogRecord } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * `UserIdProcessor`, which adds the ids of the user a request acts as to
 * every record logged while the request runs. A log is read by more
 * people than the database is, so this file pins that the processor
 * writes `userId` and `impersonatorId` and nothing else, each only when
 * the request's reader answers one, that a record outside any request,
 * or before a reader is attached, carries neither, and that the ids are
 * read afresh for each record.
 */

/** The record `UserIdProcessor` makes of a fresh test record inside a frame whose reader answers `userIds`. */
function processedInFrameAnswering(userIds: RequestLogUserIds): Record<string, unknown>
{
    return RequestLogFrame.run("request-1", () =>
    {
        RequestLogFrame.attachUserIdsReader(() => userIds);

        return new UserIdProcessor().process(createTestLogRecord()).extra;
    });
}

describe("UserIdProcessor", () =>
{
    test("outside any request frame, a record carries neither id", () =>
    {
        const record = new UserIdProcessor().process(createTestLogRecord());

        expect(record.extra).toEqual({});
    });

    test("in a frame with no reader attached, as before the request's user is loaded, a record carries neither id", () =>
    {
        const extra = RequestLogFrame.run("request-1", () => new UserIdProcessor().process(createTestLogRecord()).extra);

        expect(extra).toEqual({});
    });

    test.each([
        { label: "a signed-in user", userIds: { userId: 42, impersonatorId: null }, written: { userId: 42 } },
        { label: "a user signed in as another", userIds: { userId: 42, impersonatorId: 7 }, written: { userId: 42, impersonatorId: 7 } },
        { label: "a guest", userIds: { userId: null, impersonatorId: null }, written: {} },
        { label: "an impersonator alone", userIds: { userId: null, impersonatorId: 7 }, written: { impersonatorId: 7 } },
        { label: "the id 0, which is an id", userIds: { userId: 0, impersonatorId: null }, written: { userId: 0 } },
        { label: "uuid ids", userIds: { userId: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d", impersonatorId: "8d5e0c1a-2b3c-4d5e-8f60-718293a4b5c6" }, written: { userId: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d", impersonatorId: "8d5e0c1a-2b3c-4d5e-8f60-718293a4b5c6" } },
    ])("for $label, each id is written only when the reader answers one", ({ userIds, written }) =>
    {
        expect(processedInFrameAnswering(userIds)).toEqual(written);
    });

    test("writes the two ids and nothing else, even when the reader answers more, and leaves the record's own fields as they were", () =>
    {
        const readerAnsweringMore = { userId: 42, impersonatorId: null, email: "ada@example.test", firstName: "Ada" } as RequestLogUserIds;
        const record = createTestLogRecord({ message: "Paid the invoice.", context: { invoiceId: 9 }, extra: { requestId: "request-1" } });

        const processed = RequestLogFrame.run("request-1", () =>
        {
            RequestLogFrame.attachUserIdsReader(() => readerAnsweringMore);

            return new UserIdProcessor().process(record);
        });

        expect(processed.extra).toEqual({ requestId: "request-1", userId: 42 });
        expect([processed.message, processed.context]).toEqual(["Paid the invoice.", { invoiceId: 9 }]);
        expect(JSON.stringify([processed.message, processed.context, processed.extra])).not.toContain("ada@example.test");
    });

    test("reads the ids afresh for each record, so a record after a change of user carries the ids as they then are", () =>
    {
        const processor = new UserIdProcessor();
        let currentUserIds: RequestLogUserIds = { userId: null, impersonatorId: null };

        const extras = RequestLogFrame.run("request-1", () =>
        {
            RequestLogFrame.attachUserIdsReader(() => currentUserIds);

            const beforeSignIn = processor.process(createTestLogRecord()).extra;

            currentUserIds = { userId: 42, impersonatorId: null };

            const afterSignIn = processor.process(createTestLogRecord()).extra;

            currentUserIds = { userId: 7, impersonatorId: 42 };

            return [beforeSignIn, afterSignIn, processor.process(createTestLogRecord()).extra];
        });

        expect(extras).toEqual([{}, { userId: 42 }, { userId: 7, impersonatorId: 42 }]);
    });
});
