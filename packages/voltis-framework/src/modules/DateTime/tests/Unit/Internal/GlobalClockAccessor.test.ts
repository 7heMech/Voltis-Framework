import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Clock, FrozenClock, Instant, SystemClock } from "voltis/datetime";
import {
    getBoundClock,
    hasBoundClock,
    requireDefaultClockFactory,
    requireFrozenClockFactory,
    resetBoundClock,
    setBoundClock,
} from "#voltis/modules/DateTime/Internal/GlobalClockAccessor";

const REFERENCE_INSTANT = Instant.fromIso("2024-06-15T12:00:00Z");

describe("GlobalClockAccessor — set / get / has / reset semantics", () =>
{
    beforeEach(() => {
        // Each test starts from a clean slate. The `SystemClock`
        // module's load-time factory registration persists across
        // tests, so we don't need to re-establish it.
        resetBoundClock();
    });

    afterEach(() => {
        // Restore the default for downstream tests — the framework's
        // default state at test-runner startup is "SystemClock is the
        // bound clock", and the rest of the suite assumes that.
        Clock.restore();
    });

    test("setBoundClock and getBoundClock round-trip an explicit binding", () =>
    {
        // The most basic property — what we set is what we get back.
        const clock = new FrozenClock(REFERENCE_INSTANT);

        setBoundClock(clock);

        expect(getBoundClock()).toBe(clock);
    });

    test("hasBoundClock reflects whether an explicit binding is currently set", () =>
    {
        // Pinning the boolean accessor's correlation with
        // setBoundClock / resetBoundClock — these three calls form
        // the public state machine.
        expect(hasBoundClock()).toBe(false);

        setBoundClock(new FrozenClock(REFERENCE_INSTANT));

        expect(hasBoundClock()).toBe(true);
    });

    test("resetBoundClock clears the binding so hasBoundClock returns false again", () =>
    {
        setBoundClock(new FrozenClock(REFERENCE_INSTANT));

        resetBoundClock();

        expect(hasBoundClock()).toBe(false);
    });

    test("getBoundClock lazy-initialises via the default factory after a reset", () =>
    {
        // The core "lazy-init" contract — calling getBoundClock
        // after a reset must NOT throw, because SystemClock has
        // registered itself as the default factory at module load.
        // The accessor invokes the factory and caches the result.
        resetBoundClock();
        expect(hasBoundClock()).toBe(false);

        const reading = getBoundClock();

        expect(reading).toBeInstanceOf(SystemClock);
        // After lazy-init, hasBoundClock flips to true (the result
        // is cached).
        expect(hasBoundClock()).toBe(true);
    });

    test("successive getBoundClock calls return the same instance after lazy-init", () =>
    {
        // Pinning instance caching — lazy-init must not allocate
        // a fresh SystemClock on every call.
        resetBoundClock();

        const first = getBoundClock();
        const second = getBoundClock();

        expect(first).toBe(second);
    });
});

describe("GlobalClockAccessor — factory registration", () =>
{
    afterEach(() => {
        Clock.restore();
    });

    test("requireDefaultClockFactory returns the SystemClock factory", () =>
    {
        // SystemClock self-registers at module load. The factory
        // must be callable and produce a Clock instance.
        const factory = requireDefaultClockFactory();

        const produced = factory();

        expect(produced).toBeInstanceOf(SystemClock);
    });

    test("requireFrozenClockFactory returns the FrozenClock factory", () =>
    {
        // FrozenClock self-registers at module load. The factory
        // takes an Instant and produces a FrozenClock.
        const factory = requireFrozenClockFactory();

        const produced = factory(REFERENCE_INSTANT);

        expect(produced).toBeInstanceOf(FrozenClock);
        expect(produced.now().equals(REFERENCE_INSTANT)).toBe(true);
    });

    test("the default factory is the same one Clock.restore() uses", () =>
    {
        // Pinning the wiring — Clock.restore() reaches for
        // `requireDefaultClockFactory()`, so the static facade and
        // the accessor must agree on which factory is in effect.
        resetBoundClock();
        Clock.restore();

        expect(getBoundClock()).toBeInstanceOf(SystemClock);
    });

    test("the frozen factory is the same one Clock.freeze() uses", () =>
    {
        // Mirror property — Clock.freeze() calls the frozen
        // factory, so an instance produced via Clock.freeze must
        // also be a FrozenClock carrying the passed instant.
        Clock.freeze(REFERENCE_INSTANT);

        const bound = getBoundClock();

        expect(bound).toBeInstanceOf(FrozenClock);
        expect(bound.now().equals(REFERENCE_INSTANT)).toBe(true);
    });
});

describe("GlobalClockAccessor — globalThis persistence semantics", () =>
{
    afterEach(() => {
        Clock.restore();
    });

    test("the bound clock survives across imports — module-scoped state lives on globalThis", () =>
    {
        // The whole point of routing through `globalThis` is that
        // duplicate module copies (bundler quirks, dynamic imports)
        // share one binding. We can't easily simulate "two module
        // copies" inside a single test runner, but we can pin that
        // re-reading the same accessor reflects mutations from
        // anywhere — sanity check that there's no per-call
        // recomputation.
        Clock.bind(new FrozenClock(REFERENCE_INSTANT));

        // Both the static facade and the accessor read from the same
        // global slot — they must agree.
        expect(Clock.current()).toBe(getBoundClock());
    });
});
