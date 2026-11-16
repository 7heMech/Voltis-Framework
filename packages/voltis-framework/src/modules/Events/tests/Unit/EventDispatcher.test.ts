import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { Listener } from "@voltis/modules/Application/Listener";
import { Subscriber } from "@voltis/modules/Application/Subscriber";
import { RequestScopeEndedError } from "@voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { DomainEvent } from "@voltis/modules/Domain/DomainEvent";
import { DomainEventAlreadyReleasedError } from "@voltis/modules/Events/Errors/DomainEventAlreadyReleasedError";
import { DomainEventDispatchError } from "@voltis/modules/Events/Errors/DomainEventDispatchError";
import { EventDeliveryFailedError } from "@voltis/modules/Events/Errors/EventDeliveryFailedError";
import { EventDispatcherClosedError } from "@voltis/modules/Events/Errors/EventDispatcherClosedError";
import { EventDispatcherNotReadyError } from "@voltis/modules/Events/Errors/EventDispatcherNotReadyError";
import { EventDispatcherWiringError } from "@voltis/modules/Events/Errors/EventDispatcherWiringError";
import { InvalidEventError } from "@voltis/modules/Events/Errors/InvalidEventError";
import { EventDispatcher } from "@voltis/modules/Events/EventDispatcher";
import { EventProtocol } from "@voltis/modules/Events/EventProtocol";
import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import { FrameworkEventDispatchError } from "@voltis/modules/Events/Errors/FrameworkEventDispatchError";
import { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { TestEventDispatcher } from "@voltis/modules/Testing/Internal/Events/TestEventDispatcher";
import { installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInEndingTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { CommittedEventDelivery } from "@voltis/modules/Events/CommittedEventDelivery";
import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import type { PublishableEventClass } from "@voltis/modules/Events/Types/PublishableEventClass";
import type { SubscriptionRegistrar } from "@voltis/modules/Events/SubscriptionRegistrar";

/**
 * The dispatcher: delivering an event to every listener registered for
 * its class and its ancestors, one at a time and in order, resolving
 * listener classes from the container in the dispatching code's request
 * scope; refusing, before any listener runs, what it must not deliver;
 * and, on the two paths a commit uses once its writes stand, wrapping a
 * listener's failure so it names the listener and the event.
 */

abstract class AccountEvent extends ApplicationEvent {}

class UserRegisteredEvent extends AccountEvent
{
    public constructor(public readonly userId: number)
    {
        super();
    }
}

class OrderPlaced extends DomainEvent
{
    public constructor(public readonly orderId: string)
    {
        super();
    }
}

class OrderPlacedEvent extends ApplicationEvent
{
    public constructor(public readonly orderId: string)
    {
        super();
    }

    public static from(event: OrderPlaced): OrderPlacedEvent
    {
        return new OrderPlacedEvent(event.orderId);
    }
}

/** Per-request state a listener depends on: what the request's listeners did. */
/** One of the framework's own events, as a framework module declares it. */
class ProfileStoredEvent extends FrameworkEvent
{
    public constructor(public readonly profileId: string)
    {
        super();
    }
}

/** An application class extending a framework event, which is of the framework's branch too. */
class AuditedProfileStoredEvent extends ProfileStoredEvent {}

/** A class extending a framework event that declares itself released by commits, to reach its listeners through a release. */
class ReleasedProfileStoredEvent extends ProfileStoredEvent
{
    protected static override readonly releasedByCommit: boolean = true;
}

class RequestTrail
{
    public readonly entries: string[] = [];
}

/** The deliveries one test saw, in order. */
class DeliveryLog
{
    public readonly entries: string[] = [];
}

/** A dispatcher whose listeners `register` declares, its window closed, as a boot leaves it. */
function readyDispatcher(container: ServiceContainer, register: (events: EventRegistrar) => void): EventDispatcher
{
    return TestEventDispatcher.build(container, (events) => register(events));
}

/** The commit-side handle of a ready dispatcher. */
function readyDelivery(container: ServiceContainer, register: (events: EventRegistrar) => void): {
    readonly dispatcher: EventDispatcher;
    readonly delivery: CommittedEventDelivery;
}
{
    const dispatcher = readyDispatcher(container, register);

    return { dispatcher: dispatcher, delivery: dispatcher.connectUnitOfWork() };
}

/**
 * The failure `work` meets when it runs on after its request has ended:
 * started inside a request scope, it resumes once the scope's store has
 * been disposed, as a promise or timer that outlives its request does.
 * `null` when it succeeds.
 */
async function failureOfWorkAfterItsRequestEnded(work: () => Promise<void>): Promise<unknown>
{
    const scopeEnded = Promise.withResolvers<void>();
    let outcome: Promise<unknown> = Promise.resolve(null);

    await runInEndingTestRequestScope(() =>
    {
        outcome = (async () =>
        {
            await scopeEnded.promise;
            await work();
        })().then(() => null, (failure: unknown) => failure);
    });

    scopeEnded.resolve();

    return await outcome;
}

describe("EventDispatcher", () => {
    describe("delivery", () => {
        test("an event reaches its class's listeners, then its ancestors', one at a time, and dispatch() resolves once every one has run", async () => {
            const log = new DeliveryLog();
            const container = createTestServiceContainer();

            const dispatcher = readyDispatcher(container, (events) =>
            {
                events.listen(AccountEvent, () =>
                {
                    log.entries.push("account closure");
                });
                events.listen(UserRegisteredEvent, async (event) =>
                {
                    // A slow listener: the next waits for it, so the order
                    // below holds only if each listener is awaited.
                    await Bun.sleep(5);
                    log.entries.push(`slow closure ${event.userId}`);
                });
                events.listen(UserRegisteredEvent, () =>
                {
                    log.entries.push("fast closure");
                });
            });

            await dispatcher.dispatch(new UserRegisteredEvent(7));

            expect(log.entries).toEqual(["slow closure 7", "fast closure", "account closure"]);
        });

        test("a listener class is resolved from the container for each dispatch, so two dispatches meet two instances", async () => {
            const container = createTestServiceContainer();
            const instances: object[] = [];

            class CountInstances extends Listener
            {
                public handle(_event: UserRegisteredEvent): void
                {
                    instances.push(this);
                }
            }

            const dispatcher = readyDispatcher(container, (events) => events.listen(UserRegisteredEvent, CountInstances));

            await dispatcher.dispatch(new UserRegisteredEvent(1));
            await dispatcher.dispatch(new UserRegisteredEvent(2));

            expect(instances).toHaveLength(2);
            expect(instances[0]).not.toBe(instances[1]);
        });

        test("listener classes resolve in the dispatching code's request scope: they share its request-scoped services, and two requests never share one", async () => {
            const container = createTestServiceContainer();

            class RecordFirst extends Listener
            {
                public constructor(private readonly trail: RequestTrail)
                {
                    super();
                }

                public handle(event: UserRegisteredEvent): void
                {
                    this.trail.entries.push(`first ${event.userId}`);
                }
            }

            class RecordSecond extends Listener
            {
                public constructor(private readonly trail: RequestTrail)
                {
                    super();
                }

                public handle(event: UserRegisteredEvent): void
                {
                    this.trail.entries.push(`second ${event.userId}`);
                }
            }

            container.bindFactoryRequestScoped(RequestTrail, () => new RequestTrail());
            container.bindFactory(RecordFirst, async (context) => new RecordFirst(await context.resolve(RequestTrail)));
            container.bindFactory(RecordSecond, async (context) => new RecordSecond(await context.resolve(RequestTrail)));

            const dispatcher = readyDispatcher(container, (events) => events.listen(UserRegisteredEvent, [RecordFirst, RecordSecond]));

            const trailOfRequest = async (userId: number): Promise<readonly string[]> => await runInEndingTestRequestScope(async (store) =>
            {
                await dispatcher.dispatch(new UserRegisteredEvent(userId));

                return [...(await container.resolve(RequestTrail, store)).entries];
            });

            // Interleaved, as two concurrent requests are.
            const [firstRequestTrail, secondRequestTrail] = await Promise.all([trailOfRequest(1), trailOfRequest(2)]);

            expect(firstRequestTrail).toEqual(["first 1", "second 1"]);
            expect(secondRequestTrail).toEqual(["first 2", "second 2"]);
        });

        test("a subscriber handler is called with the subscriber resolved for this dispatch, so its methods see their own fields", async () => {
            const container = createTestServiceContainer();
            const log = new DeliveryLog();

            class AccountNotifications extends Subscriber
            {
                private readonly greeting: string = "welcome";

                public static subscribe(events: SubscriptionRegistrar<AccountNotifications>): void
                {
                    events.on(UserRegisteredEvent, (notifications, event) => notifications.sendWelcome(event));
                }

                public sendWelcome(event: UserRegisteredEvent): void
                {
                    log.entries.push(`${this.greeting} ${event.userId}`);
                }
            }

            const dispatcher = readyDispatcher(container, (events) => events.subscribe(AccountNotifications));

            await dispatcher.dispatch(new UserRegisteredEvent(3));

            expect(log.entries).toEqual(["welcome 3"]);
        });

        test("a subscriber's asynchronous handler is awaited before the next listener runs", async () => {
            const log = new DeliveryLog();

            class AccountNotifications extends Subscriber
            {
                public static subscribe(events: SubscriptionRegistrar<AccountNotifications>): void
                {
                    events.on(UserRegisteredEvent, async (_notifications, event) =>
                    {
                        await Bun.sleep(5);
                        log.entries.push(`subscriber ${event.userId}`);
                    });
                }
            }

            const dispatcher = readyDispatcher(createTestServiceContainer(), (events) =>
            {
                events.subscribe(AccountNotifications);
                events.listen(UserRegisteredEvent, () =>
                {
                    log.entries.push("closure");
                });
            });

            await dispatcher.dispatch(new UserRegisteredEvent(3));

            expect(log.entries).toEqual(["subscriber 3", "closure"]);
        });

        test("a released domain event reaches its own listeners, then its publication builds the application event and delivers it to that event's listeners", async () => {
            const container = createTestServiceContainer();
            const log = new DeliveryLog();

            const { delivery } = readyDelivery(container, (events) =>
            {
                events.listen(OrderPlaced, (event) =>
                {
                    log.entries.push(`domain ${event.orderId}`);
                });
                events.publish(OrderPlaced, OrderPlacedEvent);
                events.listen(OrderPlacedEvent, (event) =>
                {
                    log.entries.push(`published ${event.orderId} ${event instanceof OrderPlacedEvent}`);
                });
            });

            await delivery.releaseDomainEvent(new OrderPlaced("A-1"));

            expect(log.entries).toEqual(["domain A-1", "published A-1 true"]);
        });

        test("a publication whose from() hands back a domain event is refused, as dispatch() would refuse it, wrapped for the commit", async () => {
            const container = createTestServiceContainer();

            class OrderPlacedAgain extends DomainEvent
            {
                public static from(_event: OrderPlaced): OrderPlacedAgain
                {
                    return new OrderPlacedAgain();
                }
            }

            const { delivery } = readyDelivery(container, (events) =>
            {
                // The registry refuses a domain-event target; a JavaScript
                // caller's from() can still hand one back at run time.
                events.publish(OrderPlaced, OrderPlacedEvent);
            });

            Reflect.set(OrderPlacedEvent, "from", OrderPlacedAgain.from);

            try
            {
                const failure = await FailureCapture.rejection(() => delivery.releaseDomainEvent(new OrderPlaced("A-2")), EventDeliveryFailedError);

                expect(failure.cause).toBeInstanceOf(DomainEventDispatchError);
                expect(failure.listenerDescription).toBe("The publication of OrderPlaced as OrderPlacedEvent");
            }
            finally
            {
                Reflect.set(OrderPlacedEvent, "from", (event: OrderPlaced) => new OrderPlacedEvent(event.orderId));
            }
        });

        test("hasListeners() answers for the class, its ancestors' listeners included, and is false with none", () => {
            const dispatcher = readyDispatcher(createTestServiceContainer(), (events) => events.listen(AccountEvent, () => undefined));

            expect(dispatcher.hasListeners(UserRegisteredEvent)).toBe(true);
            expect(dispatcher.hasListeners(OrderPlacedEvent)).toBe(false);
        });

        test("dispatching outside any request scope delivers, resolving listener classes with no store", async () => {
            const log = new DeliveryLog();

            class RecordOutsideRequests extends Listener
            {
                public handle(event: UserRegisteredEvent): void
                {
                    log.entries.push(`outside ${event.userId}`);
                }
            }

            const dispatcher = readyDispatcher(createTestServiceContainer(), (events) => events.listen(UserRegisteredEvent, RecordOutsideRequests));

            await dispatcher.dispatch(new UserRegisteredEvent(9));

            expect(log.entries).toEqual(["outside 9"]);
        });
    });

    describe("dispatch() refuses before any listener runs, in this order", () => {
        test("something that is not an event, named by its kind and never its value", async () => {
            const dispatcher = readyDispatcher(createTestServiceContainer(), () => undefined);
            const cases: readonly (readonly [unknown, string])[] = [
                [{ userId: 1 }, "an object of a class that is not an event"],
                [null, "null"],
                [undefined, "undefined"],
                ["UserRegisteredEvent", "a string"],
                [UserRegisteredEvent, "a function"],
            ];

            for (const [notAnEvent, expectedKind] of cases)
            {
                const refusal = await FailureCapture.rejection(() => dispatcher.dispatch(notAnEvent as DispatchableEvent), InvalidEventError);

                expect(refusal.receivedKind).toBe(expectedKind);
            }
        });

        test("a domain event, before the readiness checks: only the commit that writes its aggregate releases one", async () => {
            const notReady = new EventDispatcher(createTestServiceContainer());

            notReady.openRegistration();

            const refusal = await FailureCapture.rejection(() => notReady.dispatch(new OrderPlaced("A-3")), DomainEventDispatchError);

            expect(refusal.eventName).toBe("OrderPlaced");
        });

        test("an event dispatched before registration has closed — every module's events() hook not yet run", async () => {
            const notReady = new EventDispatcher(createTestServiceContainer());

            notReady.openRegistration();

            const refusal = await FailureCapture.rejection(() => notReady.dispatch(new UserRegisteredEvent(1)), EventDispatcherNotReadyError);

            expect(refusal.eventName).toBe("UserRegisteredEvent");
        });

        test("an event dispatched once shutdown has closed the dispatcher, before the ended-scope check", async () => {
            const ran: string[] = [];
            const dispatcher = readyDispatcher(createTestServiceContainer(), (events) => events.listen(UserRegisteredEvent, () =>
            {
                ran.push("listener");
            }));

            dispatcher.close();

            // From work that outlived its request too: closed is reported first.
            const refusal = await failureOfWorkAfterItsRequestEnded(async () => await dispatcher.dispatch(new UserRegisteredEvent(1)));

            expect(refusal).toBeInstanceOf(EventDispatcherClosedError);
            expect(ran).toEqual([]);
        });

        test("an event dispatched from work that outlived its request, naming the dispatch and the event", async () => {
            const ran: string[] = [];
            const dispatcher = readyDispatcher(createTestServiceContainer(), (events) => events.listen(UserRegisteredEvent, () =>
            {
                ran.push("listener");
            }));

            const refusal = await failureOfWorkAfterItsRequestEnded(async () => await dispatcher.dispatch(new UserRegisteredEvent(1)));

            expect(refusal).toBeInstanceOf(RequestScopeEndedError);
            expect((refusal as RequestScopeEndedError).serviceLabel).toBe("The dispatch of UserRegisteredEvent");
            expect(ran).toEqual([]);
        });
    });

    describe("the commit paths", () => {
        test("releaseDomainEvent() refuses an application event and a non-event as not domain events", async () => {
            const { delivery } = readyDelivery(createTestServiceContainer(), () => undefined);

            const applicationEvent = await FailureCapture.rejection(() => delivery.releaseDomainEvent(new UserRegisteredEvent(1)), InvalidEventError);
            const plainObject = await FailureCapture.rejection(() => delivery.releaseDomainEvent({} as DispatchableEvent), InvalidEventError);

            expect(applicationEvent.receivedKind).toBe("an event that is not a domain event");
            expect(plainObject.receivedKind).toBe("an event that is not a domain event");
        });

        test("a domain event is released once: the second release of the same event is refused", async () => {
            const ran: string[] = [];
            const { delivery } = readyDelivery(createTestServiceContainer(), (events) => events.listen(OrderPlaced, () =>
            {
                ran.push("listener");
            }));
            const event = new OrderPlaced("A-4");

            await delivery.releaseDomainEvent(event);

            const refusal = await FailureCapture.rejection(() => delivery.releaseDomainEvent(event), DomainEventAlreadyReleasedError);

            expect(refusal.eventName).toBe("OrderPlaced");
            expect(ran).toEqual(["listener"]);
        });

        test("a release refused because its request had ended leaves the event unreleased, so a live release still delivers it", async () => {
            const ran: string[] = [];
            const { delivery } = readyDelivery(createTestServiceContainer(), (events) => events.listen(OrderPlaced, () =>
            {
                ran.push("listener");
            }));
            const event = new OrderPlaced("A-5");

            const refusal = await failureOfWorkAfterItsRequestEnded(async () => await delivery.releaseDomainEvent(event));

            expect(refusal).toBeInstanceOf(RequestScopeEndedError);
            expect((refusal as RequestScopeEndedError).serviceLabel).toBe("The release of OrderPlaced");
            expect(ran).toEqual([]);

            await runInTestRequestScope(async () => await delivery.releaseDomainEvent(event));

            expect(ran).toEqual(["listener"]);
        });

        test("deliverDeclared() refuses a domain event and a non-event, as a declaration on a commit must hold application events", async () => {
            const { delivery } = readyDelivery(createTestServiceContainer(), () => undefined);

            await FailureCapture.rejection(() => delivery.deliverDeclared(new OrderPlaced("A-6")), DomainEventDispatchError);
            await FailureCapture.rejection(() => delivery.deliverDeclared("an event" as unknown as DispatchableEvent), InvalidEventError);
        });

        test("deliverDeclared() from work that outlived its request is refused, naming the after-commit delivery", async () => {
            const { delivery } = readyDelivery(createTestServiceContainer(), (events) => events.listen(UserRegisteredEvent, () => undefined));

            const refusal = await failureOfWorkAfterItsRequestEnded(async () => await delivery.deliverDeclared(new UserRegisteredEvent(1)));

            expect(refusal).toBeInstanceOf(RequestScopeEndedError);
            expect((refusal as RequestScopeEndedError).serviceLabel).toBe("The after-commit delivery of UserRegisteredEvent");
        });

        test("both commit paths are refused before registration has closed, and once the dispatcher has closed", async () => {
            const notReady = new EventDispatcher(createTestServiceContainer());

            notReady.openRegistration();

            const notReadyDelivery = notReady.connectUnitOfWork();

            await FailureCapture.rejection(() => notReadyDelivery.releaseDomainEvent(new OrderPlaced("A-7")), EventDispatcherNotReadyError);
            await FailureCapture.rejection(() => notReadyDelivery.deliverDeclared(new UserRegisteredEvent(1)), EventDispatcherNotReadyError);

            const { dispatcher, delivery } = readyDelivery(createTestServiceContainer(), () => undefined);

            dispatcher.close();

            await FailureCapture.rejection(() => delivery.releaseDomainEvent(new OrderPlaced("A-8")), EventDispatcherClosedError);
            await FailureCapture.rejection(() => delivery.deliverDeclared(new UserRegisteredEvent(1)), EventDispatcherClosedError);
        });

        test("dispatchDeclaredAtOnce() delivers each event in turn, once every one has been checked", async () => {
            const delivered: number[] = [];
            const { delivery } = readyDelivery(createTestServiceContainer(), (events) => events.listen(UserRegisteredEvent, (event) =>
            {
                delivered.push(event.userId);
            }));

            await delivery.dispatchDeclaredAtOnce([new UserRegisteredEvent(1), new UserRegisteredEvent(2)]);

            expect(delivered).toEqual([1, 2]);
        });

        test("dispatchDeclaredAtOnce() refuses the whole list, before any event is delivered, for a domain event or a non-event anywhere in it", async () => {
            const delivered: number[] = [];
            const { delivery } = readyDelivery(createTestServiceContainer(), (events) => events.listen(UserRegisteredEvent, (event) =>
            {
                delivered.push(event.userId);
            }));

            const domainRefusal = await FailureCapture.rejection(
                () => delivery.dispatchDeclaredAtOnce([new UserRegisteredEvent(1), new OrderPlaced("A-10")]),
                DomainEventDispatchError
            );
            const kindRefusal = await FailureCapture.rejection(
                () => delivery.dispatchDeclaredAtOnce([new UserRegisteredEvent(2), "an event"]),
                InvalidEventError
            );

            expect(domainRefusal.eventName).toBe("OrderPlaced");
            expect(kindRefusal.receivedKind).toBe("a string");
            expect(delivered).toEqual([]);
        });

        test("dispatchDeclaredAtOnce() is refused before registration has closed, once the dispatcher has closed, and from work that outlived its request, delivering nothing", async () => {
            const delivered: number[] = [];
            const notReady = new EventDispatcher(createTestServiceContainer());

            notReady.openRegistration();

            await FailureCapture.rejection(() => notReady.connectUnitOfWork().dispatchDeclaredAtOnce([new UserRegisteredEvent(1)]), EventDispatcherNotReadyError);

            const { dispatcher, delivery } = readyDelivery(createTestServiceContainer(), (events) => events.listen(UserRegisteredEvent, (event) =>
            {
                delivered.push(event.userId);
            }));
            const lateRefusal = await failureOfWorkAfterItsRequestEnded(async () => await delivery.dispatchDeclaredAtOnce([new UserRegisteredEvent(2)]));

            dispatcher.close();

            await FailureCapture.rejection(() => delivery.dispatchDeclaredAtOnce([new UserRegisteredEvent(3)]), EventDispatcherClosedError);

            expect(lateRefusal).toBeInstanceOf(RequestScopeEndedError);
            expect((lateRefusal as RequestScopeEndedError).serviceLabel).toBe("The dispatch of UserRegisteredEvent");
            expect(delivered).toEqual([]);
        });

        test("dispatchDeclaredAtOnce() rethrows a listener's own error, unwrapped, as dispatch() does, since no commit has stood", async () => {
            const { delivery } = readyDelivery(createTestServiceContainer(), (events) => events.listen(UserRegisteredEvent, () =>
            {
                throw new RangeError("the mailer is down");
            }));

            const failure = await FailureCapture.rejection(() => delivery.dispatchDeclaredAtOnce([new UserRegisteredEvent(1)]), RangeError);

            expect(failure.message).toBe("the mailer is down");
        });

        test("requireDeclarable() passes an application event and refuses a domain event and a non-event", () => {
            const { delivery } = readyDelivery(createTestServiceContainer(), () => undefined);

            expect(() => delivery.requireDeclarable(new UserRegisteredEvent(1))).not.toThrow();
            expect(FailureCapture.thrown(() => delivery.requireDeclarable(new OrderPlaced("A-9")), DomainEventDispatchError).eventName).toBe("OrderPlaced");
            expect(FailureCapture.thrown(() => delivery.requireDeclarable(42), InvalidEventError).receivedKind).toBe("a number");
        });
    });

    describe("a listener's failure", () => {
        test("dispatch() rethrows a listener's own error, unwrapped, and stops: later listeners do not run", async () => {
            const ran: string[] = [];
            const failure = new Error("mailer unreachable");
            const dispatcher = readyDispatcher(createTestServiceContainer(), (events) =>
            {
                events.listen(UserRegisteredEvent, () =>
                {
                    throw failure;
                });
                events.listen(UserRegisteredEvent, () =>
                {
                    ran.push("later listener");
                });
            });

            const rejection = await FailureCapture.rejection(() => dispatcher.dispatch(new UserRegisteredEvent(1)));

            expect(rejection).toBe(failure);
            expect(ran).toEqual([]);
        });

        test("dispatch() rethrows a thrown value that is not an Error as it is", async () => {
            const dispatcher = readyDispatcher(createTestServiceContainer(), (events) => events.listen(UserRegisteredEvent, () =>
            {
                throw "not an error";
            }));

            expect(await FailureCapture.rejection(() => dispatcher.dispatch(new UserRegisteredEvent(1)))).toBe("not an error");
        });

        test("on a commit path, a listener class's failure is wrapped: the listener, the event and the cause's class and message are named, and the cause is kept", async () => {
            const failure = new TypeError("mailer unreachable");

            class SendWelcomeEmail extends Listener
            {
                public handle(_event: UserRegisteredEvent): void
                {
                    throw failure;
                }
            }

            const { delivery } = readyDelivery(createTestServiceContainer(), (events) => events.listen(UserRegisteredEvent, SendWelcomeEmail));

            const wrapped = await FailureCapture.rejection(() => delivery.deliverDeclared(new UserRegisteredEvent(1)), EventDeliveryFailedError);

            expect(wrapped.eventName).toBe("UserRegisteredEvent");
            expect(wrapped.listenerDescription).toBe("SendWelcomeEmail");
            expect(wrapped.cause).toBe(failure);
            expect(wrapped.message).toBe(
                "SendWelcomeEmail failed handling UserRegisteredEvent after its commit had stood: TypeError: mailer unreachable"
            );
        });

        test("a closure's failure names where it was registered, and a subscriber's names its handler", async () => {
            class AccountNotifications extends Subscriber
            {
                public static subscribe(events: SubscriptionRegistrar<AccountNotifications>): void
                {
                    events.on(UserRegisteredEvent, () =>
                    {
                        throw new Error("subscriber broke");
                    });
                }
            }

            const closureDelivery = readyDelivery(createTestServiceContainer(), (events) =>
            {
                events.listen(OrderPlacedEvent, () => undefined);
                events.listen(UserRegisteredEvent, () =>
                {
                    throw new Error("closure broke");
                });
            }).delivery;
            const subscriberDelivery = readyDelivery(createTestServiceContainer(), (events) => events.subscribe(AccountNotifications)).delivery;

            const closureFailure = await FailureCapture.rejection(() => closureDelivery.deliverDeclared(new UserRegisteredEvent(1)), EventDeliveryFailedError);
            const subscriberFailure = await FailureCapture.rejection(() => subscriberDelivery.deliverDeclared(new UserRegisteredEvent(1)), EventDeliveryFailedError);

            // The closure was the suite module's second registration.
            expect(closureFailure.listenerDescription).toBe("The closure the test suite registered (registration 2)");
            expect(subscriberFailure.listenerDescription).toBe("AccountNotifications's handler for UserRegisteredEvent");
        });

        test("a published event's listener failing on a commit path is named, with the published event, never the publication that delivered it", async () => {
            const listenerFailure = new Error("the published event's listener broke");
            const { delivery } = readyDelivery(createTestServiceContainer(), (events) =>
            {
                events.publish(OrderPlaced, OrderPlacedEvent);
                events.listen(OrderPlacedEvent, () =>
                {
                    throw listenerFailure;
                });
            });

            const failure = await FailureCapture.rejection(() => delivery.releaseDomainEvent(new OrderPlaced("A-1")), EventDeliveryFailedError);

            expect(failure.eventName).toBe("OrderPlacedEvent");
            expect(failure.listenerDescription).toBe("The closure the test suite registered (registration 2)");
            expect(failure.cause).toBe(listenerFailure);
        });

        test("a listener that throws something other than an Error is described by its type, never by its value", async () => {
            const { delivery } = readyDelivery(createTestServiceContainer(), (events) => events.listen(UserRegisteredEvent, () =>
            {
                throw "secret-token-value";
            }));

            const wrapped = await FailureCapture.rejection(() => delivery.deliverDeclared(new UserRegisteredEvent(1)), EventDeliveryFailedError);

            expect(wrapped.message).toEndWith(": a thrown string, not an Error");
            expect(wrapped.message).not.toContain("secret-token-value");
            expect(wrapped.cause).toBe("secret-token-value");
        });

        test("a failure a nested commit path already wrapped is passed on as it is, still naming the listener that failed", async () => {
            const container = createTestServiceContainer();
            let delivery: CommittedEventDelivery | null = null;

            class DeclareFollowUp extends Listener
            {
                public async handle(_event: OrderPlaced): Promise<void>
                {
                    await delivery!.deliverDeclared(new UserRegisteredEvent(2));
                }
            }

            class FailingWelcome extends Listener
            {
                public handle(_event: UserRegisteredEvent): void
                {
                    throw new Error("welcome broke");
                }
            }

            delivery = readyDelivery(container, (events) =>
            {
                events.listen(OrderPlaced, DeclareFollowUp);
                events.listen(UserRegisteredEvent, FailingWelcome);
            }).delivery;

            const wrapped = await FailureCapture.rejection(() => delivery!.releaseDomainEvent(new OrderPlaced("A-10")), EventDeliveryFailedError);

            expect(wrapped.listenerDescription).toBe("FailingWelcome");
            expect(wrapped.eventName).toBe("UserRegisteredEvent");
        });

        test("a listener class's displayName names it when its runtime name is lost, as minification loses it", async () => {
            const a = class extends Listener
            {
                public static override readonly displayName: string = "SendWelcomeEmail";

                public handle(_event: UserRegisteredEvent): void
                {
                    throw new Error("broke");
                }
            };

            const { delivery } = readyDelivery(createTestServiceContainer(), (events) => events.listen(UserRegisteredEvent, a));

            const wrapped = await FailureCapture.rejection(() => delivery.deliverDeclared(new UserRegisteredEvent(1)), EventDeliveryFailedError);

            expect(wrapped.listenerDescription).toBe("SendWelcomeEmail");
        });
    });

    describe("the framework seams", () => {
        test("openRegistration() a second time is refused: registration happens once per boot", () => {
            const dispatcher = new EventDispatcher(createTestServiceContainer());

            dispatcher.openRegistration();

            expect(FailureCapture.thrown(() => dispatcher.openRegistration(), EventDispatcherWiringError).reason).toBe("registration-already-opened");
        });

        test("connectUnitOfWork() a second time is refused: one path releases domain events", () => {
            const dispatcher = new EventDispatcher(createTestServiceContainer());

            dispatcher.connectUnitOfWork();

            expect(FailureCapture.thrown(() => dispatcher.connectUnitOfWork(), EventDispatcherWiringError).reason).toBe("unit-of-work-already-connected");
        });
    });

    describe("framework events", () => {
        let transport: CapturingTransport;
        let restoreLogger: () => void;

        beforeEach(() =>
        {
            const capture = installCapturingLogger();

            transport = capture.transport;
            restoreLogger = capture.restore;
        });

        afterEach(() =>
        {
            restoreLogger();
        });

        /** A dispatcher whose listeners record, under `log`, each framework event they hear. */
        function frameworkReadyDispatcher(log: DeliveryLog): EventDispatcher
        {
            return readyDispatcher(createTestServiceContainer(), (events) =>
            {
                events.listen(ProfileStoredEvent, (event) =>
                {
                    log.entries.push(`profile: ${event.profileId}`);
                });
                events.listen(FrameworkEvent, () =>
                {
                    log.entries.push("framework root");
                });
                events.listen(UserRegisteredEvent, () =>
                {
                    log.entries.push("user registered");
                });
            });
        }

        /** The error records the `Events` channel has captured, by the event they name and the error they carry. */
        async function failedDeliveriesLogged(): Promise<readonly (readonly unknown[])[]>
        {
            return (await recordsCapturedOnChannel(transport, "Events"))
                .filter((record) => record.levelName === "ERROR")
                .map((record) => [record.context["event"], record.context["error"]]);
        }

        test("dispatch() refuses a framework event, and an application class extending one, before any listener runs", async () => {
            const log = new DeliveryLog();
            const dispatcher = frameworkReadyDispatcher(log);

            for (const [event, eventName] of [[new ProfileStoredEvent("p-1"), "ProfileStoredEvent"], [new AuditedProfileStoredEvent("p-2"), "AuditedProfileStoredEvent"]] as const)
            {
                const refusal = await FailureCapture.rejection(async () => await dispatcher.dispatch(event), FrameworkEventDispatchError);

                expect(refusal.eventName).toBe(eventName);
                expect(refusal.message).toContain("is a framework event, so application code cannot dispatch it");
            }

            expect(log.entries).toEqual([]);
        });

        test("every commit path refuses one: declaring it, declaring it among application events, delivering it after a commit, and checking or releasing a release of one", async () => {
            const log = new DeliveryLog();
            const container = createTestServiceContainer();
            const { delivery } = readyDelivery(container, (events) =>
            {
                events.listen(ProfileStoredEvent, () =>
                {
                    log.entries.push("profile");
                });
                events.listen(UserRegisteredEvent, () =>
                {
                    log.entries.push("user registered");
                });
            });

            expect(FailureCapture.thrown(() => delivery.requireDeclarable(new ProfileStoredEvent("p-1")), FrameworkEventDispatchError).eventName).toBe("ProfileStoredEvent");
            expect(FailureCapture.thrown(() => delivery.requireReleasable(new ReleasedProfileStoredEvent("p-2")), FrameworkEventDispatchError).eventName)
                .toBe("ReleasedProfileStoredEvent");

            await FailureCapture.rejection(
                async () => await delivery.dispatchDeclaredAtOnce([new UserRegisteredEvent(1), new ProfileStoredEvent("p-3")]),
                FrameworkEventDispatchError
            );
            await FailureCapture.rejection(async () => await delivery.deliverDeclared(new ProfileStoredEvent("p-4")), FrameworkEventDispatchError);
            await FailureCapture.rejection(async () => await delivery.releaseDomainEvent(new ReleasedProfileStoredEvent("p-5")), FrameworkEventDispatchError);

            expect(log.entries).toEqual([]);
        });

        test("a framework module's dispatcher delivers to the event's listeners, then its ancestors', and refuses nothing a framework event is", async () => {
            const log = new DeliveryLog();
            const frameworkEvents = frameworkReadyDispatcher(log).connectFrameworkEvents();

            await frameworkEvents.dispatch(new ProfileStoredEvent("p-1"));

            expect(log.entries).toEqual(["profile: p-1", "framework root"]);
            expect(await failedDeliveriesLogged()).toEqual([]);
        });

        test("connectFrameworkEvents() hands a dispatcher to each module that asks, until closeFrameworkEvents() refuses it as framework-events-closed; one handed out before still delivers", async () => {
            const log = new DeliveryLog();
            const dispatcher = frameworkReadyDispatcher(log);
            const firstModules = dispatcher.connectFrameworkEvents();
            const secondModules = dispatcher.connectFrameworkEvents();

            dispatcher.closeFrameworkEvents();

            expect(FailureCapture.thrown(() => dispatcher.connectFrameworkEvents(), EventDispatcherWiringError).reason).toBe("framework-events-closed");

            await firstModules.dispatch(new ProfileStoredEvent("first"));
            await secondModules.dispatch(new ProfileStoredEvent("second"));

            expect(log.entries).toEqual(["profile: first", "framework root", "profile: second", "framework root"]);
        });

        test("its dispatch never throws: a listener's failure is logged on Events naming the event, and the listeners registered after it do not run", async () => {
            const log = new DeliveryLog();
            const frameworkEvents = readyDispatcher(createTestServiceContainer(), (events) =>
            {
                events.listen(ProfileStoredEvent, [
                    () =>
                    {
                        log.entries.push("first");
                    },
                    () =>
                    {
                        throw new Error("The notifier is down.");
                    },
                    () =>
                    {
                        log.entries.push("after the failure");
                    },
                ]);
            }).connectFrameworkEvents();

            await frameworkEvents.dispatch(new ProfileStoredEvent("p-1"));

            expect(log.entries).toEqual(["first"]);
            expect(await failedDeliveriesLogged()).toEqual([["ProfileStoredEvent", "The notifier is down."]]);
        });

        test("dispatched before every module's events() hook has run, it is logged, and no listener runs", async () => {
            const log = new DeliveryLog();
            const dispatcher = new EventDispatcher(createTestServiceContainer());
            const window = dispatcher.openRegistration();

            window.registrarFor("the test suite").listen(ProfileStoredEvent, () =>
            {
                log.entries.push("profile");
            });

            await dispatcher.connectFrameworkEvents().dispatch(new ProfileStoredEvent("p-1"));

            expect(log.entries).toEqual([]);
            expect(await failedDeliveriesLogged()).toEqual([[
                "ProfileStoredEvent",
                "ProfileStoredEvent was dispatched before every module's events() hook had run, so its listeners are not all registered yet. Events can be dispatched from a module's boot() onwards.",
            ]]);
        });

        test("dispatched once shutdown has closed the dispatcher, it is logged, and no listener runs", async () => {
            const log = new DeliveryLog();
            const dispatcher = frameworkReadyDispatcher(log);
            const frameworkEvents = dispatcher.connectFrameworkEvents();

            dispatcher.close();
            await frameworkEvents.dispatch(new ProfileStoredEvent("p-1"));

            expect(log.entries).toEqual([]);
            expect((await failedDeliveriesLogged()).map(([eventName, error]) => [eventName, String(error).includes("after the application shut its event dispatcher down")]))
                .toEqual([["ProfileStoredEvent", true]]);
        });

        test("dispatched from work that outlived its request, it is logged, nothing is thrown, and no listener runs", async () => {
            const log = new DeliveryLog();
            const frameworkEvents = frameworkReadyDispatcher(log).connectFrameworkEvents();
            const failure = await failureOfWorkAfterItsRequestEnded(async () => await frameworkEvents.dispatch(new ProfileStoredEvent("p-1")));
            const logged = await recordsCapturedOnChannel(transport, "Events");

            expect(failure).toBeNull();
            expect(log.entries).toEqual([]);
            expect(logged.map((record) => [record.levelName, record.context["event"]])).toEqual([["ERROR", "ProfileStoredEvent"]]);
            expect(String(logged[0]?.context["error"])).toContain("The dispatch of ProfileStoredEvent");
        });

        test("an event that is not a framework event, passed past the types, is logged and reaches none of its listeners", async () => {
            const log = new DeliveryLog();
            const frameworkEvents = frameworkReadyDispatcher(log).connectFrameworkEvents();

            await frameworkEvents.dispatch(new UserRegisteredEvent(1) as unknown as FrameworkEvent);

            expect(log.entries).toEqual([]);
            expect(String((await failedDeliveriesLogged())[0]?.[1])).toContain("an event that is not a framework event");
        });

        test("withoutDispatcher(), for an app booted without the Events module, delivers to nobody and logs nothing", async () => {
            await FrameworkEventDispatcher.withoutDispatcher().dispatch(new ProfileStoredEvent("p-1"));

            expect(await recordsCapturedOnChannel(transport, "Events")).toEqual([]);
        });
    });

    describe("adversarial events and listeners", () => {
        test("a frozen event is dispatched, and a frozen domain event released, unchanged", async () => {
            const log = new DeliveryLog();
            const { dispatcher, delivery } = readyDelivery(createTestServiceContainer(), (events) =>
            {
                events.listen(UserRegisteredEvent, (event) =>
                {
                    log.entries.push(`user ${event.userId}`);
                });
                events.listen(OrderPlaced, (event) =>
                {
                    log.entries.push(`order ${event.orderId}`);
                });
            });

            await dispatcher.dispatch(Object.freeze(new UserRegisteredEvent(4)));
            await delivery.releaseDomainEvent(Object.freeze(new OrderPlaced("A-11")));

            expect(log.entries).toEqual(["user 4", "order A-11"]);
        });

        test("an event with a then() method is delivered and never treated as a promise to wait on", async () => {
            const calls: string[] = [];

            class ThenableEvent extends ApplicationEvent
            {
                public then(): void
                {
                    calls.push("then called");
                }
            }

            const dispatcher = readyDispatcher(createTestServiceContainer(), (events) => events.listen(ThenableEvent, () =>
            {
                calls.push("listener");
            }));

            await dispatcher.dispatch(new ThenableEvent());

            expect(calls).toEqual(["listener"]);
        });

        test("a listener returning a thenable is awaited before the next listener runs", async () => {
            const log = new DeliveryLog();
            const dispatcher = readyDispatcher(createTestServiceContainer(), (events) =>
            {
                events.listen(UserRegisteredEvent, () => ({
                    then: function(resolve: () => void): void
                    {
                        setTimeout(() =>
                        {
                            log.entries.push("thenable settled");
                            resolve();
                        }, 5);
                    },
                }));
                events.listen(UserRegisteredEvent, () =>
                {
                    log.entries.push("next listener");
                });
            });

            await dispatcher.dispatch(new UserRegisteredEvent(1));

            expect(log.entries).toEqual(["thenable settled", "next listener"]);
        });

        test("an event class from another copy of the framework, carrying only the event brand, is registered and dispatched", async () => {
            const log = new DeliveryLog();

            class EventFromAnotherCopy
            {
                public static readonly [EventProtocol.EVENT_BRAND]: true = true;

                public readonly label: string = "another copy";
            }

            const eventClass = EventFromAnotherCopy as unknown as PublishableEventClass<never, DispatchableEvent>;
            const dispatcher = readyDispatcher(createTestServiceContainer(), (events) => events.listen(eventClass, (event) =>
            {
                log.entries.push(Reflect.get(event, "label") as string);
            }));

            await dispatcher.dispatch(new EventFromAnotherCopy() as unknown as DispatchableEvent);

            expect(log.entries).toEqual(["another copy"]);
            expect(dispatcher.hasListeners(eventClass)).toBe(true);
        });

        test("a domain event branch from another copy, read through its released-by-commit flag, is refused by dispatch()", async () => {
            class DomainEventFromAnotherCopy
            {
                public static readonly [EventProtocol.EVENT_BRAND]: true = true;

                protected static readonly releasedByCommit: boolean = true;
            }

            const dispatcher = readyDispatcher(createTestServiceContainer(), () => undefined);

            await FailureCapture.rejection(
                () => dispatcher.dispatch(new DomainEventFromAnotherCopy() as unknown as DispatchableEvent),
                DomainEventDispatchError
            );
        });
    });
});
