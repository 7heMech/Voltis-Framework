import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { GlobalServiceNotBoundError } from "@voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import type { Application } from "@voltis/modules/System/Application";
import {
    getGlobalApplication,
    resetGlobalApplication,
    setGlobalApplication,
} from "@voltis/modules/System/GlobalApplicationAccessor";

/**
 * The accessor behind `app()`. It stores the bound Application on a
 * `globalThis` + `Symbol.for` slot (via `GlobalServiceSlot`) so the
 * framework bundle and a dynamically-imported workspace copy observe
 * ONE binding — module-scoped state would let the two copies drift,
 * surfacing "no Application constructed" from one copy while the
 * other is fully booted.
 *
 * The accessor never calls methods on the bound instance, so these
 * tests bind minimal cast stubs — identity, not behaviour, is the
 * contract under test.
 */

// The accessor treats the Application as an opaque box; a plain object
// cast through unknown stands in for it without booting anything.
function makeFakeApplication(): Application
{
    return {} as unknown as Application;
}

describe("GlobalApplicationAccessor (cross-bundle global slot behind app())", () =>
{
    beforeEach(() =>
    {
        resetGlobalApplication();
    });

    afterEach(() =>
    {
        resetGlobalApplication();
    });

    test("getGlobalApplication throws the typed not-bound error naming app() and the construction precondition", () =>
    {
        let thrown: unknown = null;
        try
        {
            getGlobalApplication();
        }
        catch (accessError)
        {
            thrown = accessError;
        }

        expect(thrown).toBeInstanceOf(GlobalServiceNotBoundError);
        expect((thrown as Error).message).toContain("app() was called before an Application was constructed.");
        expect((thrown as Error).message).toContain("new App({ basePath })");
    });

    test("setGlobalApplication publishes the instance so subsequent gets return that same instance (identity, not a copy)", () =>
    {
        const application = makeFakeApplication();

        setGlobalApplication(application);

        expect(getGlobalApplication()).toBe(application);
    });

    test("rebinding replaces the previously bound Application — the swap is observable on the next get", () =>
    {
        const firstApplication = makeFakeApplication();
        const secondApplication = makeFakeApplication();

        setGlobalApplication(firstApplication);
        setGlobalApplication(secondApplication);

        expect(getGlobalApplication()).toBe(secondApplication);
        expect(getGlobalApplication()).not.toBe(firstApplication);
    });

    test("resetGlobalApplication clears the binding, and reset on an already-empty slot is idempotent", () =>
    {
        setGlobalApplication(makeFakeApplication());
        resetGlobalApplication();

        expect(() => getGlobalApplication()).toThrow(GlobalServiceNotBoundError);
        expect(() => resetGlobalApplication()).not.toThrow();
    });

    test("the binding lives at globalThis[Symbol.for('voltis.framework.GlobalApplicationAccessor.slot')] as a { boundService } box — cross-copy sharing, not module-scoped state", () =>
    {
        // Regression guard for the storage contract: module-scoped state
        // here would leave a bundled copy and a dynamically-imported
        // workspace copy each holding their own binding.
        const application = makeFakeApplication();

        setGlobalApplication(application);

        const box = (globalThis as Record<PropertyKey, unknown>)[
            Symbol.for("voltis.framework.GlobalApplicationAccessor.slot")
        ] as { boundService: Application | null } | undefined;

        expect(box).toBeDefined();
        expect(box?.boundService).toBe(application);
    });
});
