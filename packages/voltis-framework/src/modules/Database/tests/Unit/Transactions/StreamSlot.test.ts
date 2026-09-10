import { describe, expect, test } from "bun:test";

import { StreamSlot } from "@voltis/modules/Database/Transactions/StreamSlot";
import type { DriverCursor } from "@voltis/modules/Database/Types/DriverCursor";
import type { OpenStream } from "@voltis/modules/Database/Query/Execution/Types/OpenStream";

/**
 * The token a transaction's one stream is held by. It carries no
 * behaviour of its own — what matters is that each thing bound to it
 * is separately observable, because the two parties that end a stream
 * read different fields: a control statement closes the cursor and
 * stamps the token, and the stream's own release reads that stamp to
 * decide whether anything is left to close.
 */

const DESCRIPTION = { sql: "select id from users where team_id = $1", parameterCount: 1 };

function cursorStub(): DriverCursor
{
    return {
        read: async (): Promise<{ rows: readonly never[]; columnNames: readonly string[] }> => ({ rows: [], columnNames: [] }),
        close: async (): Promise<void> => undefined,
    };
}

function streamStub(): OpenStream
{
    return {
        connectionName: "primary",
        isOpen: true,
        statementDescription: DESCRIPTION,
        close: async (): Promise<void> => undefined,
        dropFetchedRows: (): void => undefined,
    };
}

describe("StreamSlot", () => {
    test("a fresh slot holds its statement description and nothing else — the cursor arrives only once the open lands", () => {
        const slot = new StreamSlot(DESCRIPTION);

        expect(slot.statementDescription).toEqual(DESCRIPTION);
        expect(slot.cursor).toBeNull();
        expect(slot.stream).toBeNull();
        expect(slot.wasClosedByControl).toBe(false);
    });

    test("the description is what a control statement's warning reads, so it carries the text and the count and no values", () => {
        const slot = new StreamSlot(DESCRIPTION);

        expect(slot.statementDescription.sql).toBe("select id from users where team_id = $1");
        expect(slot.statementDescription.parameterCount).toBe(1);
    });

    test("binding the cursor makes it available to whoever ends the stream first", () => {
        const slot = new StreamSlot(DESCRIPTION);
        const cursor = cursorStub();

        slot.bindCursor(cursor);

        expect(slot.cursor).toBe(cursor);
    });

    test("binding the stream is what lets a control statement tell it its cursor is gone", () => {
        const slot = new StreamSlot(DESCRIPTION);
        const stream = streamStub();

        slot.bindStream(stream);

        expect(slot.stream).toBe(stream);
    });

    test("the closed-by-control stamp is one-way: once a control statement has taken the slot, the stream's release must not close again", () => {
        const slot = new StreamSlot(DESCRIPTION);

        slot.markClosedByControl();
        slot.markClosedByControl();

        expect(slot.wasClosedByControl).toBe(true);
    });
});
