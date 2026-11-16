import { describe, expect, test } from "bun:test";

import { Duration } from "@voltis/modules/DateTime/Duration";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { TemporalPlainDataExtension } from "@voltis/modules/DateTime/PlainData/TemporalPlainDataExtension";
import type { IanaTimeZone } from "@voltis/modules/DateTime/Types/IanaTimeZone";

/**
 * The extension DateTime gives `PlainDataCodec`, held to the extension
 * contract on its own. How each of the four temporal values travels, at
 * which precision and across which ranges, is pinned through a carrier
 * that uses it, in `Job/tests/Unit/Payload/JobPayloadCodec.test.ts`.
 * Here: what the extension leaves to the codec, and how it answers a tag
 * or a text it cannot read.
 */

const LONDON: IanaTimeZone = "Europe/London" as IanaTimeZone;

describe("TemporalPlainDataExtension", () =>
{
    const extension = new TemporalPlainDataExtension();

    test("it claims only the four it carries, leaving every other object to the codec's own rules", () =>
    {
        const unclaimed: readonly object[] = [
            Instant.EPOCH.atZone(LONDON),
            Duration.ofMinutes(5),
            new Date(0),
            { at: "2026-11-16T12:00:00.000Z" },
            [Instant.EPOCH],
        ];

        for (const value of unclaimed)
        {
            expect(extension.claim(value)).toEqual({ outcome: "unclaimed" });
        }
    });

    test("a tag that is not one of its own is answered as unknown, so another extension can be asked", () =>
    {
        for (const tag of ["money", "Instant", "INSTANT", "instant ", ""])
        {
            expect(extension.restore(tag, "2026-11-16T12:00:00.000Z")).toEqual({ outcome: "unknown-tag" });
        }
    });

    test("text its own tag cannot parse throws, which the codec reports as a malformed tagged value", () =>
    {
        for (const tag of ["instant", "local-date-time", "local-date", "local-time"])
        {
            expect(() => extension.restore(tag, "not a time")).toThrow();
            expect(() => extension.restore(tag, "")).toThrow();
        }
    });
});
