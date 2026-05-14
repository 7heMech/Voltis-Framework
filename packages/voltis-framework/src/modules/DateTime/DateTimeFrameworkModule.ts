import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { getBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { SystemClock } from "@voltis/modules/DateTime/SystemClock";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";

/**
 * Wires the `Clock` service into the DI container.
 *
 * Two things happen at boot:
 *
 *  1. A fresh `SystemClock` is bound on the global accessor so that
 *     subsequent `Clock.now()` calls produce sensible values right
 *     away. (The accessor would lazy-init one on first call regardless,
 *     but binding here guarantees a single instance shared with the
 *     DI container.)
 *  2. `Clock` is registered as a framework singleton factory that
 *     returns the currently bound clock. Any service injecting `Clock`
 *     receives whatever backend was bound at the moment of resolve —
 *     tests that `Clock.freeze(...)` before constructing a service
 *     get the `FrozenClock` injected automatically.
 */
export class DateTimeFrameworkModule extends FrameworkModule
{
    public override register(container: ServiceContainer): void
    {
        Clock.bind(new SystemClock());

        // `getBoundClock()` is read each time the factory fires;
        // this means a test that calls `Clock.freeze(...)` and then
        // resolves `Clock` from the container sees the frozen
        // instance. Subsequent resolves after another `freeze` won't
        // update an already-cached singleton — that caveat is
        // documented on the `Clock` class. Services needing
        // always-current behaviour should call `Clock.now()`
        // statically.
        //
        // The `as unknown as ServiceConstructor<Clock>` cast mirrors
        // the pattern used by `LoggingFrameworkModule` for `Logger`:
        // we hand the container an already-constructed instance via
        // the factory, so the constructor signature variance never
        // matters at runtime.
        container.registerFrameworkSingletonFactory(
            Clock as unknown as ServiceConstructor<Clock>,
            () => getBoundClock(),
            "Clock"
        );
    }
}
