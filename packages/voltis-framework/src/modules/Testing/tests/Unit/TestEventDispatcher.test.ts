import { afterEach, describe, expect, test } from "bun:test";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { DomainEvent } from "@voltis/modules/Domain/DomainEvent";
import { DomainEventDispatchError } from "@voltis/modules/Events/Errors/DomainEventDispatchError";
import { EventDispatcherWiringError } from "@voltis/modules/Events/Errors/EventDispatcherWiringError";
import { ListenerRegistrationError } from "@voltis/modules/Events/Errors/ListenerRegistrationError";
import { ListenerRegistryClosedError } from "@voltis/modules/Events/Errors/ListenerRegistryClosedError";
import { hasGlobalEventDispatcher } from "@voltis/modules/Events/Internal/GlobalEventDispatcherAccessor";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { TestEventDispatcher } from "@voltis/modules/Testing/Internal/Events/TestEventDispatcher";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";

/**
 * The dispatcher a suite builds outside a boot: the registration window
 * opened, handed to the suite as one module's registrar, and closed, so
 * the dispatcher accepts events at once, and nothing bound to the
 * `Events` facade's slot. `releaserFor()` connects the unit of work to
 * one, for a suite that builds the engine itself.
 */

class UserRegisteredEvent extends ApplicationEvent {}

class OrderPlaced extends DomainEvent {}

afterEach(() =>
{
    resetFrameworkGlobals();
});

describe("TestEventDispatcher", () => {
    test("build() hands back a dispatcher that accepts events at once, delivering to the listeners the suite registered", async () => {
        const delivered: string[] = [];
        const dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) => events.listen(UserRegisteredEvent, () =>
        {
            delivered.push("listener");
        }));

        await dispatcher.dispatch(new UserRegisteredEvent());

        expect(delivered).toEqual(["listener"]);
    });

    test("with no listeners registered, an event reaches nobody, while the dispatcher's refusals still apply", async () => {
        const dispatcher = TestEventDispatcher.build(createTestServiceContainer());

        await dispatcher.dispatch(new UserRegisteredEvent());
        await FailureCapture.rejection(() => dispatcher.dispatch(new OrderPlaced()), DomainEventDispatchError);

        expect(dispatcher.hasListeners(UserRegisteredEvent)).toBe(false);
    });

    test("the window is closed once build() returns: a registrar the suite kept is refused", () => {
        let keptRegistrar: EventRegistrar | null = null;

        TestEventDispatcher.build(createTestServiceContainer(), (events) =>
        {
            keptRegistrar = events;
        });

        expect(() => keptRegistrar!.listen(UserRegisteredEvent, () => undefined)).toThrow(ListenerRegistryClosedError);
    });

    test("the registrar's refusals name the test suite as the module that registered", () => {
        const refusal = FailureCapture.thrown(
            () => TestEventDispatcher.build(createTestServiceContainer(), (events) => events.listen(UserRegisteredEvent, [])),
            ListenerRegistrationError
        );

        expect(refusal.moduleLabel).toBe("the test suite");
    });

    test("nothing is bound to the Events facade's slot, so a suite's dispatcher never leaks into another", () => {
        TestEventDispatcher.build(createTestServiceContainer());
        TestEventDispatcher.releaserFor(createTestServiceContainer());

        expect(hasGlobalEventDispatcher()).toBe(false);
    });

    test("releaserFor() connects the unit of work to a dispatcher built the same way: its hooks deliver to the suite's listeners", async () => {
        const delivered: string[] = [];
        const releaser = TestEventDispatcher.releaserFor(createTestServiceContainer(), (events) => events.listen(UserRegisteredEvent, () =>
        {
            delivered.push("listener");
        }));

        for (const hook of releaser.declaredEventHooks([new UserRegisteredEvent()]))
        {
            await hook();
        }

        expect(delivered).toEqual(["listener"]);
    });

    test("build() opens the one registration window a dispatcher has: the suite cannot open a second", () => {
        const dispatcher = TestEventDispatcher.build(createTestServiceContainer());

        expect(FailureCapture.thrown(() => dispatcher.openRegistration(), EventDispatcherWiringError).reason).toBe("registration-already-opened");
    });
});
