import { afterEach, describe, expect, test } from "bun:test";

import { Clock, Instant } from "@voltis/modules/DateTime/main";
import { DomainEvent } from "@voltis/modules/Domain/main";

/**
 * A domain event is stamped, as it is created, with the framework
 * clock's now: the testable clock, so a frozen clock decides it.
 */

class InvoiceIssued extends DomainEvent
{
}

afterEach(() => {
    Clock.restore();
});

describe("DomainEvent.occurredAt", () => {
    test("is the clock's now when the event is created", () => {
        const issuedAt = Instant.fromIso("2026-10-21T09:30:00.250Z");

        Clock.freeze(issuedAt);

        expect(new InvoiceIssued().occurredAt.equals(issuedAt)).toBe(true);
    });

    test("keeps the instant it was created at as the clock moves on", () => {
        const issuedAt = Instant.fromIso("2026-10-21T09:30:00.250Z");

        Clock.freeze(issuedAt);

        const event = new InvoiceIssued();

        Clock.freeze(Instant.fromIso("2026-10-22T09:30:00.250Z"));

        expect(event.occurredAt.equals(issuedAt)).toBe(true);
        expect(new InvoiceIssued().occurredAt.equals(issuedAt)).toBe(false);
    });
});
