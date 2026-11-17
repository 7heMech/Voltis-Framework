import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { GlobalServiceNotBoundError } from "@voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import { DomainEvent } from "@voltis/modules/Domain/DomainEvent";
import { DomainEventDispatchError } from "@voltis/modules/Events/Errors/DomainEventDispatchError";
import { EventDispatcherClosedError } from "@voltis/modules/Events/Errors/EventDispatcherClosedError";
import { EventDispatchGateway } from "@voltis/modules/Events/EventDispatchGateway";
import { EventDispatcher } from "@voltis/modules/Events/EventDispatcher";
import { Events } from "@voltis/modules/Events/Events";
import { EventsFrameworkModule } from "@voltis/modules/Events/EventsFrameworkModule";
import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import { FrameworkEventDispatchError } from "@voltis/modules/Events/Errors/FrameworkEventDispatchError";
import { events } from "@voltis/modules/Events/Helpers/events";
import { hasGlobalEventDispatcher } from "@voltis/modules/Events/Internal/GlobalEventDispatcherAccessor";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { TestEventDispatcher } from "@voltis/modules/Testing/Internal/Events/TestEventDispatcher";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * Every way code reaches the dispatcher: the `Events` facade and the
 * `events()` helper, which fail loud before a boot binds one; the
 * gateway the base classes' `dispatch()` goes through, which delivers
 * to nobody instead, so a handler's unit test needs no events wiring;
 * and the Events framework module, which builds one dispatcher per
 * boot, binds it, registers it for injection, and closes it at
 * shutdown.
 */

class UserRegisteredEvent extends ApplicationEvent {}

class OrderPlaced extends DomainEvent {}

class ProfileStoredEvent extends FrameworkEvent {}

afterEach(() =>
{
    resetFrameworkGlobals();
});

describe("the Events facade and the events() helper", () => {
    test("before a dispatcher is bound, every read fails loud, naming the surfaces and how to bind one", async () => {
        const refusal = FailureCapture.thrown(() => Events.current(), GlobalServiceNotBoundError);

        expect(refusal.message).toContain("Events.* / events() / EventDispatcher");
        expect(refusal.message).toContain("was used before the Events module finished its boot");
        expect(() => events()).toThrow(GlobalServiceNotBoundError);
        expect(() => Events.hasListeners(UserRegisteredEvent)).toThrow(GlobalServiceNotBoundError);
        await FailureCapture.rejection(() => Events.dispatch(new UserRegisteredEvent()), GlobalServiceNotBoundError);
    });

    test("once bound, the facade, the helper and current() all reach the one dispatcher", async () => {
        const delivered: string[] = [];
        const dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (registrar) => registrar.listen(UserRegisteredEvent, () =>
        {
            delivered.push("listener");
        }));

        Events.bind(dispatcher);

        expect(Events.current()).toBe(dispatcher);
        expect(events()).toBe(dispatcher);
        expect(Events.hasListeners(UserRegisteredEvent)).toBe(true);

        await Events.dispatch(new UserRegisteredEvent());

        expect(delivered).toEqual(["listener"]);
    });

    test("the boot-isolation sweep clears the slot, so one test's dispatcher never reaches the next", () => {
        Events.bind(TestEventDispatcher.build(createTestServiceContainer()));

        expect(hasGlobalEventDispatcher()).toBe(true);

        resetFrameworkGlobals();

        expect(hasGlobalEventDispatcher()).toBe(false);
    });
});

describe("EventDispatchGateway", () => {
    test("with no dispatcher bound — no application booted — an event is delivered to nobody, and nothing is checked", async () => {
        await EventDispatchGateway.dispatch(new UserRegisteredEvent());

        // Not even a domain event is refused: with nothing booted no
        // listener can exist, as a handler's unit test sees it.
        await EventDispatchGateway.dispatch(new OrderPlaced());

        expect(hasGlobalEventDispatcher()).toBe(false);
    });

    test("with a dispatcher bound, it dispatches through it, refusals included", async () => {
        const delivered: string[] = [];

        Events.bind(TestEventDispatcher.build(createTestServiceContainer(), (registrar) => registrar.listen(UserRegisteredEvent, () =>
        {
            delivered.push("listener");
        })));

        await EventDispatchGateway.dispatch(new UserRegisteredEvent());
        await FailureCapture.rejection(() => EventDispatchGateway.dispatch(new OrderPlaced()), DomainEventDispatchError);

        expect(delivered).toEqual(["listener"]);
    });
});

describe("a framework event on the paths application code has", () => {
    test("the facade, the helper and the gateway the bases' dispatch() goes through each refuse one, and its listener never runs", async () => {
        const delivered: string[] = [];

        Events.bind(TestEventDispatcher.build(createTestServiceContainer(), (registrar) => registrar.listen(ProfileStoredEvent, () =>
        {
            delivered.push("listener");
        })));

        const refusals = [
            await FailureCapture.rejection(() => Events.dispatch(new ProfileStoredEvent()), FrameworkEventDispatchError),
            await FailureCapture.rejection(() => events().dispatch(new ProfileStoredEvent()), FrameworkEventDispatchError),
            await FailureCapture.rejection(() => EventDispatchGateway.dispatch(new ProfileStoredEvent()), FrameworkEventDispatchError),
        ];

        expect(refusals.map((refusal) => refusal.eventName)).toEqual(["ProfileStoredEvent", "ProfileStoredEvent", "ProfileStoredEvent"]);
        expect(delivered).toEqual([]);
    });

    test("with no dispatcher bound, the gateway delivers one to nobody, as it does any event: no app is booted, so no framework module could have dispatched it", async () => {
        await EventDispatchGateway.dispatch(new ProfileStoredEvent());

        expect(hasGlobalEventDispatcher()).toBe(false);
    });
});

describe("EventsFrameworkModule", () => {
    test("register() builds a dispatcher, binds it to the facade's slot, and registers the same instance for injection", async () => {
        const container = createTestServiceContainer();

        new EventsFrameworkModule().register(container);

        expect(await container.resolve(EventDispatcher)).toBe(Events.current());
    });

    test("one module instance builds a fresh dispatcher for every boot, as module instances are shared across boots", async () => {
        const module = new EventsFrameworkModule();
        const firstBoot = createTestServiceContainer();
        const secondBoot = createTestServiceContainer();

        module.register(firstBoot);
        module.register(secondBoot);

        expect(await firstBoot.resolve(EventDispatcher)).not.toBe(await secondBoot.resolve(EventDispatcher));
        expect(Events.current()).toBe(await secondBoot.resolve(EventDispatcher));
    });

    test("shutdown() closes the dispatcher of the container it is given, so a later dispatch is refused", async () => {
        const container = createTestServiceContainer();
        const module = new EventsFrameworkModule();

        module.register(container);

        const dispatcher = await container.resolve(EventDispatcher);

        dispatcher.openRegistration().close();
        await module.shutdown(container);

        await FailureCapture.rejection(() => dispatcher.dispatch(new UserRegisteredEvent()), EventDispatcherClosedError);
    });

    test("shutdown() of a container the module never registered on does nothing", async () => {
        const container = createTestServiceContainer();
        const resolve = spyOn(container, "resolve");

        await new EventsFrameworkModule().shutdown(container);

        // Resolving the class would build a dispatcher just to close it.
        expect(resolve).not.toHaveBeenCalled();
        expect(hasGlobalEventDispatcher()).toBe(false);
    });
});
