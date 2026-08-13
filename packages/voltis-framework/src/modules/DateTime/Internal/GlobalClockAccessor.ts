import type { Clock } from "@voltis/modules/DateTime/Clock";
import type { Instant } from "@voltis/modules/DateTime/Instant";

/**
 * Hand-rolled global slot backing the static `Clock` facade and the
 * DI-resolved `Clock` instance — see `GlobalServiceSlot`
 * (`Container/GlobalSlots`) for the cross-bundle `Symbol.for`
 * rationale every accessor shares.
 *
 * This accessor is a deliberate conforming exception to the
 * slot-backed pattern: it holds three coupled fields (the bound clock
 * plus the default and frozen clock factories), lazily memoises the
 * default factory's clock into the bound field, and `resetBoundClock()`
 * deliberately preserves the factories — they self-register once at
 * module load, so deleting the whole key would strand `Clock.freeze()`
 * and `Clock.restore()` after the first test teardown.
 *
 * Factory registration:
 *  - `SystemClock` registers itself via `registerDefaultClockFactory`
 *    at module load. `getBoundClock()` invokes this factory lazily
 *    when called before any explicit `Clock.bind(...)`, so
 *    `Clock.now()` is always safe to call once any `voltis/datetime`
 *    export has been imported.
 *  - `FrozenClock` registers via `registerFrozenClockFactory`. The
 *    static `Clock.freeze(instant)` reads it back through
 *    `requireFrozenClockFactory()`.
 *
 * The factory-registration pattern avoids a circular value import
 * between `Clock` (abstract base) and `SystemClock` / `FrozenClock`
 * (concrete subclasses). `Clock` only depends on this accessor; the
 * concrete classes wire themselves in via side effects at module
 * load.
 */
const BOUND_CLOCK_KEY = Symbol.for("voltis.datetime.boundClock");

type FrozenClockFactory = (instant: Instant) => Clock;

type GlobalClockSlot = {
    boundClock: Clock | null;
    defaultClockFactory: (() => Clock) | null;
    frozenClockFactory: FrozenClockFactory | null;
};

function readSlot(): GlobalClockSlot
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    const existingSlot = globalRecord[BOUND_CLOCK_KEY] as GlobalClockSlot | undefined;

    if (existingSlot !== undefined)
    {
        return existingSlot;
    }

    const freshSlot: GlobalClockSlot = {
        boundClock: null,
        defaultClockFactory: null,
        frozenClockFactory: null,
    };
    globalRecord[BOUND_CLOCK_KEY] = freshSlot;

    return freshSlot;
}

export function getBoundClock(): Clock
{
    const slot = readSlot();

    if (slot.boundClock !== null)
    {
        return slot.boundClock;
    }

    if (slot.defaultClockFactory === null)
    {
        throw new Error(
            "Clock has not been bound and no default factory is registered. " +
            "Import 'SystemClock' or any value from voltis/datetime before reading Clock.now()."
        );
    }

    const defaultClock = slot.defaultClockFactory();
    slot.boundClock = defaultClock;

    return defaultClock;
}

export function setBoundClock(clock: Clock): void
{
    readSlot().boundClock = clock;
}

export function resetBoundClock(): void
{
    readSlot().boundClock = null;
}

export function hasBoundClock(): boolean
{
    return readSlot().boundClock !== null;
}

/**
 * Registers the factory used to lazily produce the default
 * `SystemClock` when `getBoundClock()` is called before any explicit
 * binding. `SystemClock` invokes this once at module load.
 */
export function registerDefaultClockFactory(factory: () => Clock): void
{
    readSlot().defaultClockFactory = factory;
}

/**
 * Registers the factory used by `Clock.freeze(instant)` to construct
 * a `FrozenClock`. `FrozenClock` invokes this once at module load.
 */
export function registerFrozenClockFactory(factory: FrozenClockFactory): void
{
    readSlot().frozenClockFactory = factory;
}

export function requireFrozenClockFactory(): FrozenClockFactory
{
    const factory = readSlot().frozenClockFactory;

    if (factory === null)
    {
        throw new Error(
            "Clock.freeze() requires FrozenClock to have been loaded. " +
            "Import any value from voltis/datetime before calling Clock.freeze."
        );
    }

    return factory;
}

export function requireDefaultClockFactory(): () => Clock
{
    const factory = readSlot().defaultClockFactory;

    if (factory === null)
    {
        throw new Error(
            "Clock.restore() requires SystemClock to have been loaded. " +
            "Import any value from voltis/datetime before calling Clock.restore."
        );
    }

    return factory;
}
