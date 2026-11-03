import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { GlobalServiceNotBoundError } from "@voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { UnitOfWorkEngine } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkEngine";
import { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { TestEventDispatcher } from "@voltis/modules/Testing/Internal/Events/TestEventDispatcher";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import {
    getGlobalUnitOfWorkEngine,
    hasGlobalUnitOfWorkEngine,
    resetGlobalUnitOfWorkEngine,
    setGlobalUnitOfWorkEngine,
} from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";

/**
 * The slot repositories and the base classes' commit methods reach the
 * unit-of-work engine through: bound once the Database module has read
 * its settings, failing loud when read before, shared by every bundle
 * copy through its key, and cleared by the one boot-isolation sweep.
 */

/** An engine over the default settings; the accessor only stores and returns the reference. */
function createEngine(): UnitOfWorkEngine
{
    const container = createTestServiceContainer();

    return new UnitOfWorkEngine(UnitOfWorkSettings.fromConfig(undefined, undefined, false), container, TestEventDispatcher.releaserFor(container));
}

describe("GlobalUnitOfWorkEngineAccessor", () => {
    // Reset before and after: the slot lives on globalThis under a
    // stable key, so a binding another file left would leak in.
    beforeEach(() =>
    {
        resetGlobalUnitOfWorkEngine();
    });
    afterEach(() =>
    {
        resetGlobalUnitOfWorkEngine();
    });

    test("hasGlobalUnitOfWorkEngine() reports false while nothing is bound, and true once an engine is", () => {
        expect(hasGlobalUnitOfWorkEngine()).toBe(false);

        setGlobalUnitOfWorkEngine(createEngine());

        expect(hasGlobalUnitOfWorkEngine()).toBe(true);
    });

    test("getGlobalUnitOfWorkEngine() hands back the engine bound, the same object", () => {
        const engine = createEngine();

        setGlobalUnitOfWorkEngine(engine);

        expect(getGlobalUnitOfWorkEngine()).toBe(engine);
    });

    test("a read before any engine is bound fails loud, naming what needs it and the boot it waits for", () => {
        const refusal = FailureCapture.thrown(() => getGlobalUnitOfWorkEngine(), GlobalServiceNotBoundError);

        expect(refusal.message).toContain("The unit of work (repositories, commit(), transactional())");
        expect(refusal.message).toContain("was used before the Database module finished its boot");
        expect(refusal.message).toContain("config/database.ts");
    });

    test("a later bind replaces the earlier engine", () => {
        const replacementEngine = createEngine();

        setGlobalUnitOfWorkEngine(createEngine());
        setGlobalUnitOfWorkEngine(replacementEngine);

        expect(getGlobalUnitOfWorkEngine()).toBe(replacementEngine);
    });

    test("reset unbinds, so a read fails loud again", () => {
        setGlobalUnitOfWorkEngine(createEngine());
        resetGlobalUnitOfWorkEngine();

        expect(hasGlobalUnitOfWorkEngine()).toBe(false);
        FailureCapture.thrown(() => getGlobalUnitOfWorkEngine(), GlobalServiceNotBoundError);
    });

    test("another copy of the slot, as another bundle's copy of this module builds it, sees the engine bound through its key", () => {
        const engine = createEngine();
        const slotInAnotherCopy = new GlobalServiceSlot<UnitOfWorkEngine>({
            slotKey: "voltis.framework.GlobalUnitOfWorkEngineAccessor.slot",
            serviceLabel: "The unit of work, read through another copy",
            bootHint: "was read before it was bound.",
        });

        setGlobalUnitOfWorkEngine(engine);

        expect(slotInAnotherCopy.tryGet()).toBe(engine);
    });

    test("resetFrameworkGlobals() unbinds this slot, so the one boot-isolation sweep covers the engine", () => {
        setGlobalUnitOfWorkEngine(createEngine());

        resetFrameworkGlobals();

        expect(hasGlobalUnitOfWorkEngine()).toBe(false);
    });
});
