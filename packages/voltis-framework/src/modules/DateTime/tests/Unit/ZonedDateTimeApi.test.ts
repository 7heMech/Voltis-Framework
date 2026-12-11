import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
    Clock,
    Duration,
    FrozenClock,
    type IanaTimeZone,
    Instant,
    LocalDate,
    LocalDateTime,
    LocalTime,
    ZonedDateTime,
} from "voltis/datetime";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

const UTC: IanaTimeZone = "UTC" as IanaTimeZone;
const LONDON: IanaTimeZone = "Europe/London" as IanaTimeZone;
const NEW_YORK: IanaTimeZone = "America/New_York" as IanaTimeZone;
const TOKYO: IanaTimeZone = "Asia/Tokyo" as IanaTimeZone;

/**
 * `ZonedDateTime.test.ts` already covers `fromIso` Result-contract
 * integrity, DST disambiguation across all four policies (including
 * non-standard DST sizes like Australia/Lord_Howe), and zone
 * validation. This file pins the rest of the public surface:
 * positional construction (`of` with varargs), `now`, `fromInstant`,
 * accessors, `withZone`, conversion, arithmetic (calendar + time,
 * DST-aware), comparison (`equals` by instant vs `equalsZoned`),
 * transition queries (`previousTransition` / `nextTransition`),
 * serialisation, and `toHumanRelative`.
 */
beforeEach(() => {
    const repository = installTestConfigRepository();
    repository.register("app", { timezone: UTC, locale: "en-GB" }, "test");
    repository.register("datetime", { iso: { precision: "milliseconds" }, weekStart: "monday" }, "test");
});

afterEach(() => {
    clearGlobalConfigState();
    Clock.restore();
});

describe("ZonedDateTime.of — positional construction with variadic trailing arguments", () =>
{
    test("six-argument form (y, m, d, h, m, zone) defaults second + millisecond to zero", () =>
    {
        // The most common call-site shape — caller cares about
        // minute precision and omits the rest.
        const zoned = ZonedDateTime.of(2024, 6, 15, 14, 30, LONDON);

        expect(zoned.zone).toBe(LONDON);
        expect(zoned.hour).toBe(14);
        expect(zoned.minute).toBe(30);
        expect(zoned.second).toBe(0);
        expect(zoned.millisecond).toBe(0);
    });

    test("seven-argument form with options object — (y, m, d, h, m, zone, options)", () =>
    {
        const zoned = ZonedDateTime.of(2024, 10, 27, 1, 30, LONDON, { disambiguation: "later" });

        // 'later' on the BST→GMT fall-back day produces the GMT
        // instance (offset = 0).
        expect(zoned.offset.toMilliseconds()).toBe(0);
    });

    test("seven-argument form with seconds — (y, m, d, h, m, s, zone)", () =>
    {
        const zoned = ZonedDateTime.of(2024, 6, 15, 14, 30, 45, LONDON);

        expect(zoned.second).toBe(45);
        expect(zoned.millisecond).toBe(0);
    });

    test("eight-argument form with seconds + milliseconds — (y, m, d, h, m, s, ms, zone)", () =>
    {
        const zoned = ZonedDateTime.of(2024, 6, 15, 14, 30, 45, 250, LONDON);

        expect(zoned.second).toBe(45);
        expect(zoned.millisecond).toBe(250);
    });

    test("nine-argument form with seconds + milliseconds + options", () =>
    {
        const zoned = ZonedDateTime.of(2024, 10, 27, 1, 30, 0, 0, LONDON, { disambiguation: "later" });

        expect(zoned.offset.toMilliseconds()).toBe(0);
    });

    test("rejects a non-integer second", () =>
    {
        // Pin that the unpack rejects malformed numerics rather
        // than silently rounding.
        expect(() => ZonedDateTime.of(2024, 6, 15, 14, 30, 1.5, LONDON)).toThrow(RangeError);
    });

    test("rejects a missing zone (zero positional args after minute)", () =>
    {
        // The framework's variadic unpacker requires the zone — a
        // call that drops it must throw rather than silently
        // defaulting.
        expect(() => (ZonedDateTime.of as unknown as (...args: unknown[]) => ZonedDateTime)(
            2024, 6, 15, 14, 30
        )).toThrow();
    });

    test("rejects too many trailing arguments (positional count > 3)", () =>
    {
        // Defensive guard against a future caller that misreads the
        // signature and pads with extra positional zeroes.
        expect(() => (ZonedDateTime.of as unknown as (...args: unknown[]) => ZonedDateTime)(
            2024, 6, 15, 14, 30, 0, 0, 0, LONDON
        )).toThrow();
    });
});

describe("ZonedDateTime.now — current zoned reading", () =>
{
    test("returns a ZonedDateTime in the supplied zone", () =>
    {
        const zoned = ZonedDateTime.now(LONDON);

        expect(zoned).toBeInstanceOf(ZonedDateTime);
        expect(zoned.zone).toBe(LONDON);
    });

    test("zone defaults to config('app.timezone') when omitted", () =>
    {
        // The test fixture pins `app.timezone` to UTC at module scope.
        const zoned = ZonedDateTime.now();

        expect(zoned.zone).toBe(UTC);
    });

    test("now() routes through Instant.now() — system-clock reading, NOT Clock-bound", () =>
    {
        // Same asymmetry as `Instant.now()` / `LocalDate.today()` —
        // the static `ZonedDateTime.now()` reads real time
        // unconditionally. `Clock.zonedNow()` is the testable path.
        const frozen = Instant.fromIso("2024-06-15T12:00:00Z");
        Clock.bind(new FrozenClock(frozen));

        // The clock-bound path sees the frozen instant.
        expect(Clock.zonedNow(UTC).instant.equals(frozen)).toBe(true);
        // The static path bypasses the freeze.
        expect(ZonedDateTime.now(UTC).instant.equals(frozen)).toBe(false);
    });
});

describe("ZonedDateTime.fromInstant — same moment, viewed through a zone", () =>
{
    test("preserves the underlying instant exactly", () =>
    {
        const instant = Instant.fromIso("2024-06-15T12:00:00Z");

        const zoned = ZonedDateTime.fromInstant(instant, LONDON);

        expect(zoned.instant.equals(instant)).toBe(true);
    });

    test("resolves the wall-clock fields in the supplied zone", () =>
    {
        // 12:00Z = 13:00 BST on June 15 — pin both the hour and
        // the DST flag to catch a regression that picked the
        // wrong half of the DST table.
        const instant = Instant.fromIso("2024-06-15T12:00:00Z");

        const zoned = ZonedDateTime.fromInstant(instant, LONDON);

        expect(zoned.hour).toBe(13);
        expect(zoned.minute).toBe(0);
        expect(zoned.isDaylightSaving()).toBe(true);
    });
});

describe("ZonedDateTime — accessors", () =>
{
    test("instant returns the underlying UTC point", () =>
    {
        const zoned = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), LONDON);

        expect(zoned.instant).toBeInstanceOf(Instant);
        expect(zoned.instant.toIso()).toBe("2024-06-15T12:00:00.000Z");
    });

    test("offset returns a Duration carrying the zone's UTC offset at this instant", () =>
    {
        // London in June = BST = +01:00 = 60 minutes.
        const zoned = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), LONDON);

        expect(zoned.offset.toMilliseconds()).toBe(60 * 60 * 1_000);
    });

    test("offset is zero for UTC", () =>
    {
        const zoned = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), UTC);

        expect(zoned.offset.toMilliseconds()).toBe(0);
    });

    test("offset is negative for zones west of UTC", () =>
    {
        // New York in June = EDT = -04:00 = -240 minutes.
        const zoned = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), NEW_YORK);

        expect(zoned.offset.toMilliseconds()).toBe(-4 * 60 * 60 * 1_000);
    });

    test("date / time / localDateTime accessors return the wall-clock components", () =>
    {
        // 12:00Z in Tokyo = 21:00 JST on the same date.
        const zoned = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), TOKYO);

        expect(zoned.date).toBeInstanceOf(LocalDate);
        expect(zoned.date.toIso()).toBe("2024-06-15");

        expect(zoned.time).toBeInstanceOf(LocalTime);
        expect(zoned.time.hour).toBe(21);

        expect(zoned.localDateTime).toBeInstanceOf(LocalDateTime);
        expect(zoned.localDateTime.toIso()).toBe("2024-06-15T21:00:00.000");
    });

    test("year / month / day / hour / minute / second / millisecond mirror the wall-clock fields", () =>
    {
        const zoned = ZonedDateTime.of(2024, 6, 15, 14, 30, 45, 250, LONDON);

        expect(zoned.year).toBe(2024);
        expect(zoned.month).toBe(6);
        expect(zoned.day).toBe(15);
        expect(zoned.hour).toBe(14);
        expect(zoned.minute).toBe(30);
        expect(zoned.second).toBe(45);
        expect(zoned.millisecond).toBe(250);
    });
});

describe("ZonedDateTime — withZone(newZone)", () =>
{
    test("preserves the underlying instant when changing zones", () =>
    {
        // Same moment in time, just a different view onto it.
        const inLondon = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), LONDON);

        const inTokyo = inLondon.withZone(TOKYO);

        expect(inTokyo.instant.equals(inLondon.instant)).toBe(true);
    });

    test("re-resolves the wall-clock fields in the new zone", () =>
    {
        // London 13:00 BST = Tokyo 21:00 JST = same instant.
        const inLondon = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), LONDON);

        const inTokyo = inLondon.withZone(TOKYO);

        expect(inLondon.hour).toBe(13);
        expect(inTokyo.hour).toBe(21);
        expect(inTokyo.zone).toBe(TOKYO);
    });
});

describe("ZonedDateTime — toInstant / toLocalDateTime / toDate", () =>
{
    test("toInstant returns the underlying global moment", () =>
    {
        // Pin that `toInstant()` is equivalent to the `.instant`
        // accessor — they're documented aliases.
        const zoned = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), LONDON);

        expect(zoned.toInstant().equals(zoned.instant)).toBe(true);
    });

    test("toLocalDateTime returns the wall-clock value in this zone", () =>
    {
        const zoned = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), LONDON);

        expect(zoned.toLocalDateTime()).toBeInstanceOf(LocalDateTime);
        // 12:00Z = 13:00 BST.
        expect(zoned.toLocalDateTime().toIso()).toBe("2024-06-15T13:00:00.000");
    });

    test("toDate returns a native Date carrying the underlying instant", () =>
    {
        const instant = Instant.fromIso("2024-06-15T12:00:00Z");
        const zoned = ZonedDateTime.fromInstant(instant, LONDON);

        const date = zoned.toDate();

        expect(date).toBeInstanceOf(Date);
        expect(date.getTime()).toBe(instant.toEpochMilliseconds());
    });
});

describe("ZonedDateTime — arithmetic (DST-aware calendar walks)", () =>
{
    test("plus({ days: 1 }) across the spring-forward gap advances the calendar by one day", () =>
    {
        // 2024-03-30 12:00 GMT + 1 day = 2024-03-31 12:00 BST.
        // Calendar arithmetic preserves the wall-clock hour — the
        // underlying instant moves by 23 hours, not 24, because of
        // the DST shift.
        const before = ZonedDateTime.of(2024, 3, 30, 12, 0, LONDON);

        const after = before.plus({ days: 1 });

        expect(after.day).toBe(31);
        expect(after.hour).toBe(12);
        // 23-hour real-time delta.
        expect(after.instant.toEpochMilliseconds() - before.instant.toEpochMilliseconds()).toBe(23 * 60 * 60 * 1_000);
    });

    test("plus({ days: 1 }) across the fall-back overlap also preserves the wall-clock hour", () =>
    {
        // 2024-10-26 12:00 BST + 1 day = 2024-10-27 12:00 GMT.
        // The underlying instant moves by 25 hours.
        const before = ZonedDateTime.of(2024, 10, 26, 12, 0, LONDON);

        const after = before.plus({ days: 1 });

        expect(after.day).toBe(27);
        expect(after.hour).toBe(12);
        // 25-hour real-time delta.
        expect(after.instant.toEpochMilliseconds() - before.instant.toEpochMilliseconds()).toBe(25 * 60 * 60 * 1_000);
    });

    test("plus({ hours: 24 }) across a DST boundary does NOT preserve the wall-clock hour", () =>
    {
        // Pinning the orthogonal contract — fixed-length arithmetic
        // adds an exact number of wall-clock minutes/hours
        // regardless of DST. So 12:00 GMT + 24h on the
        // spring-forward day lands at 13:00 BST (not 12:00).
        const before = ZonedDateTime.of(2024, 3, 30, 12, 0, LONDON);

        const after = before.plus({ hours: 24 });

        expect(after.day).toBe(31);
        expect(after.hour).toBe(13); // NOT 12 — the DST jump consumed one wall-clock hour
    });

    test("minus delegates to plus(negated) for any duration", () =>
    {
        const base = ZonedDateTime.of(2024, 6, 15, 14, 30, LONDON);

        const duration = Duration.of({ days: 3, hours: 5 });

        expect(base.minus(duration).equalsZoned(base.plus(duration.negated()))).toBe(true);
    });
});

describe("ZonedDateTime — comparison (equals vs equalsZoned)", () =>
{
    test("equals compares by underlying instant — different zones, same moment, equal", () =>
    {
        // London 13:00 BST and Tokyo 21:00 JST refer to the same
        // moment. `equals` collapses to instant equality.
        const inLondon = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), LONDON);
        const inTokyo = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), TOKYO);

        expect(inLondon.equals(inTokyo)).toBe(true);
    });

    test("equalsZoned demands both the same instant AND the same zone", () =>
    {
        // Strict equality — useful when the zone identity is part of
        // the persistence contract (e.g. a meeting-time table that
        // stores the timezone the meeting was scheduled in).
        const inLondon = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), LONDON);
        const inTokyo = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), TOKYO);
        const inLondonCopy = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), LONDON);

        expect(inLondon.equalsZoned(inTokyo)).toBe(false);
        expect(inLondon.equalsZoned(inLondonCopy)).toBe(true);
    });

    test("isBefore / isAfter / compareTo agree on the instant axis", () =>
    {
        const earlier = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), LONDON);
        const later = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T13:00:00Z"), LONDON);

        expect(earlier.isBefore(later)).toBe(true);
        expect(later.isAfter(earlier)).toBe(true);
        expect(earlier.compareTo(later)).toBe(-1);
        expect(later.compareTo(earlier)).toBe(1);
        expect(earlier.compareTo(earlier)).toBe(0);
    });

    test("ZonedDateTime.compare matches compareTo for sorting", () =>
    {
        // Sortable by underlying instant — useful for timelines
        // that aggregate events from multiple zones.
        const a = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), TOKYO);
        const b = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T10:00:00Z"), LONDON);
        const c = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T15:00:00Z"), NEW_YORK);

        const sorted = [a, b, c].sort(ZonedDateTime.compare);

        expect(sorted[0].equals(b)).toBe(true);
        expect(sorted[1].equals(a)).toBe(true);
        expect(sorted[2].equals(c)).toBe(true);
    });
});

describe("ZonedDateTime — DST helpers (isDaylightSaving / previousTransition / nextTransition)", () =>
{
    test("isDaylightSaving returns true for an instant inside the DST period", () =>
    {
        // 2024-06-15 in London = BST (DST active).
        const inSummer = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), LONDON);

        expect(inSummer.isDaylightSaving()).toBe(true);
    });

    test("isDaylightSaving returns false for an instant outside the DST period", () =>
    {
        // 2024-01-15 in London = GMT (DST inactive).
        const inWinter = ZonedDateTime.fromInstant(Instant.fromIso("2024-01-15T12:00:00Z"), LONDON);

        expect(inWinter.isDaylightSaving()).toBe(false);
    });

    test("isDaylightSaving returns false for non-DST zones", () =>
    {
        // UTC has no DST — must always return false.
        const inUtc = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), UTC);

        expect(inUtc.isDaylightSaving()).toBe(false);
    });

    test("previousTransition returns the most recent DST switch before this instant", () =>
    {
        // 2024-06-15 in London. The previous transition is the
        // BST start at 01:00 GMT on the last Sunday of March 2024
        // (2024-03-31 01:00 GMT).
        const inSummer = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), LONDON);

        const previous = inSummer.previousTransition();

        expect(previous).not.toBeNull();
        expect(previous!.toIso()).toBe("2024-03-31T01:00:00.000Z");
    });

    test("nextTransition returns the next DST switch after this instant", () =>
    {
        // 2024-06-15 in London. The next transition is the BST end
        // at 01:00 GMT on the last Sunday of October 2024
        // (2024-10-27 01:00 GMT).
        const inSummer = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), LONDON);

        const next = inSummer.nextTransition();

        expect(next).not.toBeNull();
        expect(next!.toIso()).toBe("2024-10-27T01:00:00.000Z");
    });

    test("nextTransition / previousTransition return null for zones without DST", () =>
    {
        // UTC has no DST — both queries must return null.
        const inUtc = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T12:00:00Z"), UTC);

        expect(inUtc.previousTransition()).toBeNull();
        expect(inUtc.nextTransition()).toBeNull();
    });
});

describe("ZonedDateTime — serialisation (toIso / toIsoExtended / format / toJSON / toString)", () =>
{
    test("toIso renders ISO 8601 with offset suffix", () =>
    {
        // London in June = +01:00 BST. The Temporal bracket-suffix
        // form is exposed separately via toIsoExtended.
        const zoned = ZonedDateTime.of(2024, 6, 15, 14, 30, LONDON);

        expect(zoned.toIso()).toBe("2024-06-15T14:30:00.000+01:00");
    });

    test("toIso renders 'Z' for UTC instead of '+00:00'", () =>
    {
        // The single special-case in the offset rendering — UTC
        // uses the literal `Z`.
        const zoned = ZonedDateTime.of(2024, 6, 15, 14, 30, UTC);

        expect(zoned.toIso()).toBe("2024-06-15T14:30:00.000Z");
    });

    test("toIso({ precision: 'seconds' }) drops the millisecond component", () =>
    {
        const zoned = ZonedDateTime.of(2024, 6, 15, 14, 30, 45, 250, LONDON);

        expect(zoned.toIso({ precision: "seconds" })).toBe("2024-06-15T14:30:45+01:00");
    });

    test("toIsoExtended adds the Temporal [Zone] bracket suffix", () =>
    {
        // The TC39 Temporal canonical form — round-trips through
        // fromIso preserving the zone identity exactly.
        const zoned = ZonedDateTime.of(2024, 6, 15, 14, 30, LONDON);

        expect(zoned.toIsoExtended()).toBe("2024-06-15T14:30:00.000+01:00[Europe/London]");
    });

    test("toIsoExtended round-trips through fromIso", () =>
    {
        const original = ZonedDateTime.of(2024, 6, 15, 14, 30, LONDON);

        const parsed = ZonedDateTime.fromIso(original.toIsoExtended());

        expect(parsed.equalsZoned(original)).toBe(true);
    });

    test("toJSON renders the same as toIso (with offset, NO bracket suffix)", () =>
    {
        // Pinning the wire convention — most consumers want offset
        // form, not Temporal-extended. The bracket form is opt-in.
        const zoned = ZonedDateTime.of(2024, 6, 15, 14, 30, LONDON);

        expect(zoned.toJSON()).toBe(zoned.toIso());
        expect(JSON.stringify({ at: zoned })).toBe('{"at":"2024-06-15T14:30:00.000+01:00"}');
    });

    test("toString matches toIsoExtended — informative diagnostic form", () =>
    {
        // The string form deliberately includes the zone bracket
        // so debug output / logs identify the zone unambiguously.
        // This differs from toJSON, which uses the standard wire
        // form.
        const zoned = ZonedDateTime.of(2024, 6, 15, 14, 30, LONDON);

        expect(zoned.toString()).toBe(zoned.toIsoExtended());
    });

    test("format(token) renders via Voltis format tokens", () =>
    {
        const zoned = ZonedDateTime.of(2024, 6, 15, 14, 30, LONDON);

        expect(zoned.format("yyyy-MM-dd HH:mm")).toBe("2024-06-15 14:30");
    });
});

describe("ZonedDateTime.toHumanRelative — Clock-bound human relative phrasing", () =>
{
    test("renders a past zoned moment relative to an explicit reference", () =>
    {
        const reference = Instant.fromIso("2024-06-15T12:00:00Z");
        const earlier = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T09:00:00Z"), LONDON);

        expect(earlier.toHumanRelative({ reference: reference })).toBe("3 hours ago");
    });

    test("defaults the reference to Clock.now() when none is supplied", () =>
    {
        Clock.bind(new FrozenClock(Instant.fromIso("2024-06-15T12:00:00Z")));

        const earlier = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T09:00:00Z"), LONDON);

        expect(earlier.toHumanRelative()).toBe("3 hours ago");
    });

    test("style option propagates to the formatter", () =>
    {
        const reference = Instant.fromIso("2024-06-15T12:00:00Z");
        const earlier = ZonedDateTime.fromInstant(Instant.fromIso("2024-06-15T09:00:00Z"), LONDON);

        expect(earlier.toHumanRelative({ reference: reference, style: "narrow" })).toBe("3h ago");
    });
});
