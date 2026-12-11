import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { DomainEventAlreadyReleasedError } from "#voltis/modules/Events/Errors/DomainEventAlreadyReleasedError";
import { DomainEventDispatchError } from "#voltis/modules/Events/Errors/DomainEventDispatchError";
import { EventDeliveryFailedError } from "#voltis/modules/Events/Errors/EventDeliveryFailedError";
import { EventDispatchDepthExceededError } from "#voltis/modules/Events/Errors/EventDispatchDepthExceededError";
import { EventDispatcherClosedError } from "#voltis/modules/Events/Errors/EventDispatcherClosedError";
import { EventDispatcherNotReadyError } from "#voltis/modules/Events/Errors/EventDispatcherNotReadyError";
import { EventDispatcherWiringError } from "#voltis/modules/Events/Errors/EventDispatcherWiringError";
import { EventPayloadError } from "#voltis/modules/Events/Errors/EventPayloadError";
import { EventsError } from "#voltis/modules/Events/Errors/EventsError";
import { FrameworkEventDispatchError } from "#voltis/modules/Events/Errors/FrameworkEventDispatchError";
import { InvalidEventError } from "#voltis/modules/Events/Errors/InvalidEventError";
import { ListenerRegistrationError } from "#voltis/modules/Events/Errors/ListenerRegistrationError";
import { ListenerRegistryClosedError } from "#voltis/modules/Events/Errors/ListenerRegistryClosedError";
import { QueuedDomainEventError } from "#voltis/modules/Events/Errors/QueuedDomainEventError";

/**
 * The Events module's errors, as one family: each concrete class
 * carries the minification-safe name pair and a stable code, keeps a
 * cause, and is caught by one mapping on `EventsError`. A row per
 * class; the completeness check fails when a class lands in Errors/
 * without one. Messages name classes, modules and kinds, never an
 * event's payload.
 */

type ErrorCatalogueEntry = {
    readonly className: string;
    readonly errorClass: { readonly displayName: string };
    readonly expectedCode: string;
    readonly construct: (options?: { cause?: unknown }) => EventsError;
};

const ERROR_CATALOGUE: readonly ErrorCatalogueEntry[] = [
    {
        className: "DomainEventAlreadyReleasedError",
        errorClass: DomainEventAlreadyReleasedError,
        expectedCode: "events-domain-event-already-released",
        construct: (options) => new DomainEventAlreadyReleasedError("OrderPlaced", options),
    },
    {
        className: "DomainEventDispatchError",
        errorClass: DomainEventDispatchError,
        expectedCode: "events-domain-event-dispatch",
        construct: (options) => new DomainEventDispatchError("OrderPlaced", options),
    },
    {
        className: "EventDeliveryFailedError",
        errorClass: EventDeliveryFailedError,
        expectedCode: "events-delivery-failed",
        construct: (options) => new EventDeliveryFailedError("UserRegisteredEvent", "SendWelcomeEmail", "Error: mailer unreachable", options),
    },
    {
        className: "EventDispatchDepthExceededError",
        errorClass: EventDispatchDepthExceededError,
        expectedCode: "events-dispatch-depth-exceeded",
        construct: (options) => new EventDispatchDepthExceededError(100, ["PingEvent", "PongEvent"], options),
    },
    {
        className: "EventDispatcherClosedError",
        errorClass: EventDispatcherClosedError,
        expectedCode: "events-dispatcher-closed",
        construct: (options) => new EventDispatcherClosedError("UserRegisteredEvent", options),
    },
    {
        className: "EventDispatcherNotReadyError",
        errorClass: EventDispatcherNotReadyError,
        expectedCode: "events-dispatcher-not-ready",
        construct: (options) => new EventDispatcherNotReadyError("UserRegisteredEvent", options),
    },
    {
        className: "EventDispatcherWiringError",
        errorClass: EventDispatcherWiringError,
        expectedCode: "events-dispatcher-wiring",
        construct: (options) => new EventDispatcherWiringError("registration-already-opened", options),
    },
    {
        className: "EventPayloadError",
        errorClass: EventPayloadError,
        expectedCode: "events-payload-request-owned",
        construct: (options) => new EventPayloadError("UserRegisteredEvent", "user", options),
    },
    {
        className: "FrameworkEventDispatchError",
        errorClass: FrameworkEventDispatchError,
        expectedCode: "events-framework-event-dispatch",
        construct: (options) => new FrameworkEventDispatchError("SessionStartedEvent", options),
    },
    {
        className: "InvalidEventError",
        errorClass: InvalidEventError,
        expectedCode: "events-invalid-event",
        construct: (options) => new InvalidEventError("a string", options),
    },
    {
        className: "ListenerRegistrationError",
        errorClass: ListenerRegistrationError,
        expectedCode: "events-listener-registration",
        construct: (options) => new ListenerRegistrationError("no-listeners", "modules/Users/UsersModule.ts", "listen() was given no listeners.", options),
    },
    {
        className: "ListenerRegistryClosedError",
        errorClass: ListenerRegistryClosedError,
        expectedCode: "events-listener-registry-closed",
        construct: (options) => new ListenerRegistryClosedError("modules/Users/UsersModule.ts", options),
    },
    {
        className: "QueuedDomainEventError",
        errorClass: QueuedDomainEventError,
        expectedCode: "events-queued-domain-event",
        construct: (options) => new QueuedDomainEventError("OrderPlaced", "AuditEverything", options),
    },
];

const catalogueRows = ERROR_CATALOGUE.map((entry) => [entry.className, entry] as const);

describe("Events module errors", () => {
    describe("the family base, EventsError", () => {
        test.each(catalogueRows)("%s is an EventsError, so one mapping catches the family", (_, entry) => {
            expect(entry.construct()).toBeInstanceOf(EventsError);
        });

        test.each(catalogueRows)("%s is a real Error", (_, entry) => {
            expect(entry.construct()).toBeInstanceOf(Error);
        });

        test("the base carries the minification-safe displayName", () => {
            expect(EventsError.displayName).toBe("EventsError");
        });
    });

    describe("the displayName and name pair", () => {
        // The reporter labels a log record with `name`, and `displayName`
        // survives a minified build; both match the class name.
        test.each(catalogueRows)("%s carries both", (_, entry) => {
            expect(Object.hasOwn(entry.errorClass, "displayName")).toBe(true);
            expect(entry.errorClass.displayName).toBe(entry.className);
            expect(entry.construct().name).toBe(entry.className);
        });
    });

    describe("machine-readable codes", () => {
        test.each(catalogueRows)("%s advertises its exact code", (_, entry) => {
            expect(entry.construct().code).toBe(entry.expectedCode);
        });

        test("codes are unique across the family, so a log or an alert rule can match on one", () => {
            const codes = ERROR_CATALOGUE.map((entry) => entry.expectedCode);

            expect(new Set(codes).size).toBe(codes.length);
        });
    });

    describe("cause chaining", () => {
        test.each(catalogueRows)("%s keeps a cause given through its options", (_, entry) => {
            const cause = new Error("the failure underneath");

            expect(entry.construct({ cause: cause }).cause).toBe(cause);
        });

        test.each(catalogueRows)("%s has no cause when none is given", (_, entry) => {
            expect(Object.hasOwn(entry.construct(), "cause")).toBe(false);
        });
    });

    describe("catalogue completeness", () => {
        test("the table covers every concrete error class in Errors/, read from the source tree, both ways", () => {
            const errorsDirectoryPath = fileURLToPath(new URL("../../../Errors", import.meta.url));

            const classNamesInDirectory = readdirSync(errorsDirectoryPath)
                .filter((fileName) => fileName.endsWith(".ts"))
                .map((fileName) => fileName.slice(0, -".ts".length))
                .filter((className) => className !== "EventsError")
                .toSorted();

            expect(ERROR_CATALOGUE.map((entry) => entry.className).toSorted()).toEqual(classNamesInDirectory);
        });
    });

    describe("the messages", () => {
        test("EventDeliveryFailedError names the listener, the event and the failure, and keeps both names as fields", () => {
            const error = new EventDeliveryFailedError("UserRegisteredEvent", "SendWelcomeEmail", "Error: mailer unreachable");

            expect([error.eventName, error.listenerDescription]).toEqual(["UserRegisteredEvent", "SendWelcomeEmail"]);
            expect(error.message).toBe("SendWelcomeEmail failed handling UserRegisteredEvent after its commit had stood: Error: mailer unreachable");
        });

        test("EventDispatchDepthExceededError names the limit and the chain, oldest first, with the way out", () => {
            const error = new EventDispatchDepthExceededError(100, ["OrderUpdatedEvent", "StockChangedEvent", "OrderUpdatedEvent"]);

            expect(error.maximumDepth).toBe(100);
            expect(error.recentEventNames).toEqual(["OrderUpdatedEvent", "StockChangedEvent", "OrderUpdatedEvent"]);
            expect(error.message).toBe(
                "A chain of nested event dispatches passed 100 levels, which is almost always a cycle: events whose " +
                "listeners dispatch each other. The most recent dispatches, oldest first: OrderUpdatedEvent → " +
                "StockChangedEvent → OrderUpdatedEvent. Break the cycle, or, for recursion over data that is genuinely " +
                "this deep, handle the levels in one listener rather than one dispatch per level."
            );
        });

        test("EventDispatcherWiringError has a message of its own for each seam: three called twice, one used after the boot closed it", () => {
            const registration = new EventDispatcherWiringError("registration-already-opened");
            const unitOfWork = new EventDispatcherWiringError("unit-of-work-already-connected");
            const queuedDelivery = new EventDispatcherWiringError("queued-delivery-already-connected");
            const frameworkEvents = new EventDispatcherWiringError("framework-events-closed");

            expect(registration.reason).toBe("registration-already-opened");
            expect(registration.message).toContain("registration window was opened twice");
            expect(unitOfWork.reason).toBe("unit-of-work-already-connected");
            expect(unitOfWork.message).toContain("connected to the unit of work twice");
            expect(queuedDelivery.reason).toBe("queued-delivery-already-connected");
            expect(queuedDelivery.message).toContain("connected to the queue twice");
            expect(frameworkEvents.reason).toBe("framework-events-closed");
            expect(frameworkEvents.message).toContain("framework events seam was used after the boot closed it");
            expect(new Set([registration.message, unitOfWork.message, queuedDelivery.message, frameworkEvents.message]).size).toBe(4);
        });

        test("EventPayloadError starts with the event and the path to the field, keeps both as fields, and points at the id or copyOf()", () => {
            const error = new EventPayloadError("OrderBookedEvent", "lines[2].product");

            expect([error.eventName, error.fieldPath]).toEqual(["OrderBookedEvent", "lines[2].product"]);
            expect(error.message).toBe(
                "OrderBookedEvent.lines[2].product holds an object the ORM handed out, which belongs to the request that " +
                "read it, and an event can be read outside that request: by a queued listener, or after the request has " +
                "ended. Carry the object's id instead, or a plain copy from copyOf()."
            );
        });

        test("EventPayloadError joins a path that starts with a bracket straight onto the event, with no dot between them", () => {
            for (const fieldPath of ["[<symbol key>]", "[<key>]", "[<key>].author"])
            {
                const error = new EventPayloadError("NoteEvent", fieldPath);

                expect(error.fieldPath).toBe(fieldPath);
                expect(error.message).toStartWith(`NoteEvent${fieldPath} holds an object the ORM handed out`);
                expect(error.message).not.toContain("NoteEvent.[");
            }
        });

        test("QueuedDomainEventError names the domain event and the queued listener it reached, keeps both as fields, and gives the fix", () => {
            const error = new QueuedDomainEventError("OrderPlaced", "AuditEverything");

            expect([error.eventName, error.listenerName]).toEqual(["OrderPlaced", "AuditEverything"]);
            expect(error.message).toBe(
                "OrderPlaced is a domain event, and it reached AuditEverything, a queued listener registered for a class " +
                "it extends. A domain event stays inside its module and is never queued. Register the queued listener " +
                "for an application event, and publish the domain event as one."
            );
        });

        test("ListenerRegistrationError prefixes the detail with the module that made the registration", () => {
            const error = new ListenerRegistrationError("duplicate-listener", "modules/Teams/TeamsModule.ts", "SendWelcomeEmail is already registered.");

            expect([error.reason, error.moduleLabel]).toEqual(["duplicate-listener", "modules/Teams/TeamsModule.ts"]);
            expect(error.message).toBe(
                "modules/Teams/TeamsModule.ts made an event registration the event system refuses: SendWelcomeEmail is already registered."
            );
        });

        test("the dispatch refusals name the event's class and the fix", () => {
            expect(new DomainEventDispatchError("OrderPlaced").message).toContain("Record it on its aggregate with addDomainEvent()");
            expect(new DomainEventAlreadyReleasedError("OrderPlaced").message).toContain("This OrderPlaced has already been released");
            expect(new EventDispatcherNotReadyError("UserRegisteredEvent").message).toContain("from a module's boot() onwards");
            expect(new EventDispatcherClosedError("UserRegisteredEvent").message).toContain("after the application shut its event dispatcher down");
            expect(new InvalidEventError("a number").message).toBe(
                "Only an event can be dispatched, and this was a number. An event is an instance of a class extending " +
                "the app's shared ApplicationEvent base."
            );
        });
    });
});
