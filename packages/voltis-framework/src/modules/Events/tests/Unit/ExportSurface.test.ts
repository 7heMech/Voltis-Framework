import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "bun:test";

import { ApplicationEvent } from "#voltis/modules/Application/ApplicationEvent";
import { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";
import { DomainEventDispatchError } from "#voltis/modules/Events/Errors/DomainEventDispatchError";
import { EventsError } from "#voltis/modules/Events/Errors/EventsError";
import { EventDispatcher } from "#voltis/modules/Events/EventDispatcher";
import { Events } from "#voltis/modules/Events/Events";
import { events } from "#voltis/modules/Events/Helpers/events";
import * as eventsBarrel from "#voltis/modules/Events/main";
import type {
    EventConstructor,
    EventDispatcherWiringReason,
    EventRegistrar,
    ListenerClosure,
    ListenerConstructor,
    ListenerReference,
    ListenerRegistrationReason,
    PublicationRegistrar,
    PublishableEventClass,
    PublisherConstructor,
    SubscriberConstructor,
    SubscriptionHandler,
    SubscriptionRegistrar,
} from "#voltis/modules/Events/main";

/**
 * `voltis/events`, the Events module's public surface: the root every
 * event extends, the dispatcher with its facade and helper, the error
 * family, and the types a registration is written against. The
 * registration surfaces are types only: the framework builds them, and
 * userland only annotates its parameters. Everything a boot or a commit
 * uses to wire the module stays off it.
 */

describe("voltis/events export surface", () => {
    test("the runtime surface is exactly the deliberate public API — additions and leaks both fail here", () => {
        // Type-only exports carry no runtime key; this pins every VALUE
        // the barrel ships. A new export is a public-API decision and
        // must be made here deliberately.
        expect(Object.keys(eventsBarrel).sort()).toEqual([
            "DispatchableEvent",
            "DomainEventAlreadyReleasedError",
            "DomainEventDispatchError",
            "EventDeliveryFailedError",
            "EventDispatchDepthExceededError",
            "EventDispatcher",
            "EventDispatcherClosedError",
            "EventDispatcherNotReadyError",
            "EventDispatcherWiringError",
            "EventPayloadError",
            "Events",
            "EventsError",
            "FrameworkEvent",
            "FrameworkEventDispatchError",
            "InvalidEventError",
            "ListenerRegistrationError",
            "ListenerRegistryClosedError",
            "QueuedDomainEventError",
            "events",
        ]);
    });

    test("the barrel re-exports the classes the framework uses — one identity, one prototype chain", () => {
        expect(eventsBarrel.DispatchableEvent).toBe(DispatchableEvent);
        expect(eventsBarrel.EventDispatcher).toBe(EventDispatcher);
        expect(eventsBarrel.Events).toBe(Events);
        expect(eventsBarrel.events).toBe(events);
        expect(eventsBarrel.EventsError).toBe(EventsError);

        // A userland `{ exceptions: [EventsError] }` mapping must match the
        // errors the dispatcher throws: identity, not parallel copies.
        expect(new eventsBarrel.DomainEventDispatchError("OrderPlaced")).toBeInstanceOf(eventsBarrel.EventsError);
        expect(new DomainEventDispatchError("OrderPlaced")).toBeInstanceOf(eventsBarrel.EventsError);
        expect(new (class extends ApplicationEvent {})()).toBeInstanceOf(eventsBarrel.DispatchableEvent);
    });

    test("the registration surfaces and the types a registration is written against are nameable from the barrel, and stay type-only", () => {
        // Compile-time half (held by `bun run typecheck`): each type-only
        // import above resolves from the barrel.
        const reasons: readonly ListenerRegistrationReason[] = ["no-listeners", "async-events-hook", "no-event-dispatcher", "queued-domain-event"];
        const wiringReasons: readonly EventDispatcherWiringReason[] = [
            "registration-already-opened",
            "unit-of-work-already-connected",
            "queued-delivery-already-connected",
        ];
        const registrationTypes: readonly [
            EventConstructor,
            EventRegistrar,
            ListenerClosure,
            ListenerConstructor,
            ListenerReference,
            PublicationRegistrar,
            PublishableEventClass<never, never>,
            PublisherConstructor,
            SubscriberConstructor,
            SubscriptionHandler<object>,
            SubscriptionRegistrar<object>,
        ] | null = null;

        expect([reasons.length, wiringReasons.length, registrationTypes]).toEqual([4, 3, null]);

        // Runtime half: a type export carries no runtime key.
        for (const typeName of [
            "EventRegistrar",
            "SubscriptionRegistrar",
            "PublicationRegistrar",
            "EventConstructor",
            "ListenerConstructor",
            "ListenerClosure",
            "ListenerReference",
            "SubscriberConstructor",
            "SubscriptionHandler",
            "PublishableEventClass",
            "PublisherConstructor",
            "ListenerRegistrationReason",
            "EventDispatcherWiringReason",
        ])
        {
            expect(typeName in eventsBarrel).toBe(false);
        }
    });

    test("nothing the boot or a commit wires the module with leaks onto the barrel", () => {
        for (const internalName of [
            "ListenerRegistry",
            "ListenerRegistrationWindow",
            "CommittedEventDelivery",
            "EventDispatchGateway",
            "EventProtocol",
            "DispatchChain",
            "EventPayloadGuard",
            "QueuedListenerQueue",
            "EventsFrameworkModule",
            "setGlobalEventDispatcher",
            "getGlobalEventDispatcher",
            "resetGlobalEventDispatcher",
        ])
        {
            expect(internalName in eventsBarrel).toBe(false);
        }
    });

    test("package.json maps './events' to the module barrel, so userland 'voltis/events' imports resolve", () => {
        const packageJsonPath = fileURLToPath(new URL("../../../../../package.json", import.meta.url));
        const packageDefinition = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
            readonly exports: Record<string, string>;
        };

        expect(packageDefinition.exports["./events"]).toBe("./src/modules/Events/main.ts");
    });
});
