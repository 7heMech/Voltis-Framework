import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { DateHeaderValueCache } from "#voltis/modules/Http/Headers/DateHeaderValueCache";

/**
 * The `Date` header's value, formatted once a second. The header is written
 * in whole seconds, so the cache may hand back the value it formatted for
 * an earlier instant only when both instants fall in the same whole second.
 * This file pins both halves: within a second the value is reused and not
 * formatted again, and an instant in any other second, later or earlier,
 * gets a value of its own, including across the 1970 epoch, where a
 * truncating division would put two different seconds together.
 */

afterEach(() =>
{
    mock.restore();
});

describe("DateHeaderValueCache", () =>
{
    describe("valueAt()", () =>
    {
        test("gives the IMF-fixdate of the instant's second", () =>
        {
            const cache = new DateHeaderValueCache();

            expect(cache.valueAt(Instant.fromIso("2024-06-15T12:00:00.250Z"))).toBe("Sat, 15 Jun 2024 12:00:00 GMT");
        });

        test("formats once for any number of instants within one second", () =>
        {
            const cache = new DateHeaderValueCache();
            const formatSpy = spyOn(Instant.prototype, "toHttpDate");

            const firstValue = cache.valueAt(Instant.fromIso("2024-06-15T12:00:00.000Z"));
            const middleValue = cache.valueAt(Instant.fromIso("2024-06-15T12:00:00.500Z"));
            const lastValue = cache.valueAt(Instant.fromIso("2024-06-15T12:00:00.999Z"));

            expect(formatSpy).toHaveBeenCalledTimes(1);
            expect([firstValue, middleValue, lastValue]).toEqual([
                "Sat, 15 Jun 2024 12:00:00 GMT",
                "Sat, 15 Jun 2024 12:00:00 GMT",
                "Sat, 15 Jun 2024 12:00:00 GMT",
            ]);
        });

        test("gives the next second its own value from its first millisecond", () =>
        {
            const cache = new DateHeaderValueCache();

            cache.valueAt(Instant.fromIso("2024-06-15T12:00:00.999Z"));

            expect(cache.valueAt(Instant.fromIso("2024-06-15T12:00:01.000Z"))).toBe("Sat, 15 Jun 2024 12:00:01 GMT");
        });

        test("follows an instant earlier than the one it formatted last, as a clock set back gives", () =>
        {
            const cache = new DateHeaderValueCache();

            cache.valueAt(Instant.fromIso("2024-06-15T12:00:01.000Z"));

            expect(cache.valueAt(Instant.fromIso("2024-06-15T12:00:00.999Z"))).toBe("Sat, 15 Jun 2024 12:00:00 GMT");
        });

        test("keeps the second before the epoch apart from the epoch's own second", () =>
        {
            // -1 ms and +1 ms are in different seconds (23:59:59 and
            // 00:00:00). A cache keyed by a division that rounds towards
            // zero would put both in second 0 and send the wrong date.
            const cache = new DateHeaderValueCache();

            expect(cache.valueAt(Instant.fromEpochMilliseconds(1))).toBe("Thu, 01 Jan 1970 00:00:00 GMT");
            expect(cache.valueAt(Instant.fromEpochMilliseconds(-1))).toBe("Wed, 31 Dec 1969 23:59:59 GMT");
            expect(cache.valueAt(Instant.fromEpochMilliseconds(-1000))).toBe("Wed, 31 Dec 1969 23:59:59 GMT");
            expect(cache.valueAt(Instant.fromEpochMilliseconds(-1001))).toBe("Wed, 31 Dec 1969 23:59:58 GMT");
        });
    });
});
