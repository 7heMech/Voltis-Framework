import { beforeEach, describe, expect, test } from "bun:test";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { Listener } from "@voltis/modules/Application/Listener";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ListenerConstructor } from "@voltis/modules/Events/Types/ListenerConstructor";
import { QueuedListenerInvoker, type QueuedListenerInvocation } from "@voltis/modules/Job/Invocation/QueuedListenerInvoker";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import {
    createTestClassMetadata,
    createTestParameterMetadata,
    createTestServiceContainer,
    createTestServiceContainerWith,
} from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * `QueuedListenerInvoker` runs one delivery of a queued listener on a
 * worker: it resolves the listener through the container, in the
 * attempt's own store, and calls `handle()` with the event the kernel
 * rebuilt, as the dispatcher calls a listener that is not queued.
 * Resolving is part of the delivery, so a wiring error fails the
 * attempt rather than the worker.
 */

class OrderShippedEvent extends ApplicationEvent
{
    public constructor(public readonly orderId: string)
    {
        super();
    }
}

class RecordingMailer
{
    public readonly sent: string[] = [];
}

class DeliveryLog
{
    public readonly entries: string[] = [];
}

type DeliveryObservation = {
    readonly listener: object;
    readonly event: unknown;
    readonly mailer: RecordingMailer;
    readonly deliveryLog: DeliveryLog;
};

const deliveries: DeliveryObservation[] = [];

class SendShippingEmail extends Listener
{
    public static override readonly queued = true;

    public constructor(private readonly mailer: RecordingMailer, private readonly deliveryLog: DeliveryLog)
    {
        super();
    }

    public async handle(event: OrderShippedEvent): Promise<void>
    {
        this.mailer.sent.push(event.orderId);
        deliveries.push({ listener: this, event: event, mailer: this.mailer, deliveryLog: this.deliveryLog });
    }
}

class UnwirableListener extends Listener
{
    public static override readonly queued = true;
    public static handleRuns: number = 0;

    public constructor(public readonly ledger: unknown)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        UnwirableListener.handleRuns += 1;
    }
}

beforeEach(() =>
{
    deliveries.length = 0;
    UnwirableListener.handleRuns = 0;
});

function appContainer(): ServiceContainer
{
    const serviceContainer = createTestServiceContainerWith({
        classMetadataEntries: [
            createTestClassMetadata({
                className: "SendShippingEmail",
                constructorParameters: [
                    createTestParameterMetadata({ name: "mailer", declaredTypeName: "ShippingMailerInterface" }),
                    createTestParameterMetadata({ name: "deliveryLog", declaredTypeName: "DeliveryLogInterface" }),
                ],
            }),
            createTestClassMetadata({
                className: "UnwirableListener",
                constructorParameters: [createTestParameterMetadata({ name: "ledger", declaredTypeName: "LedgerInterface" })],
            }),
        ],
    });

    serviceContainer.bind("ShippingMailerInterface", RecordingMailer);
    serviceContainer.requestScoped("DeliveryLogInterface", DeliveryLog);

    return serviceContainer;
}

function invocationOf(
    listenerClass: ListenerConstructor,
    event: OrderShippedEvent,
    serviceContainer: ServiceContainer
): QueuedListenerInvocation
{
    return {
        listenerClass: listenerClass,
        event: event,
        serviceContainer: serviceContainer,
        requestScopedInstanceStore: serviceContainer.createRequestScopedInstanceStore(),
    };
}

function asListenerClass(listenerClass: abstract new (...constructorArguments: never[]) => Listener): ListenerConstructor
{
    return listenerClass as unknown as ListenerConstructor;
}

describe("QueuedListenerInvoker.invokeHandle", () =>
{
    test("the listener is resolved with its constructor's dependencies, and handle() gets the very event the kernel rebuilt", async () =>
    {
        const event = new OrderShippedEvent("order-77");

        await new QueuedListenerInvoker().invokeHandle(invocationOf(asListenerClass(SendShippingEmail), event, appContainer()));

        expect(deliveries).toHaveLength(1);
        expect(deliveries[0]?.listener).toBeInstanceOf(SendShippingEmail);
        expect(deliveries[0]?.event).toBe(event);
        expect(deliveries[0]?.mailer.sent).toEqual(["order-77"]);
    });

    test("each delivery resolves a fresh listener, and its request-scoped dependencies through that delivery's own store", async () =>
    {
        const serviceContainer = appContainer();
        const firstInvocation = invocationOf(asListenerClass(SendShippingEmail), new OrderShippedEvent("a"), serviceContainer);
        const secondInvocation = invocationOf(asListenerClass(SendShippingEmail), new OrderShippedEvent("b"), serviceContainer);
        const firstStoresLog = await serviceContainer.resolve<DeliveryLog>("DeliveryLogInterface", firstInvocation.requestScopedInstanceStore);
        const invoker = new QueuedListenerInvoker();

        await invoker.invokeHandle(firstInvocation);
        await invoker.invokeHandle(secondInvocation);

        expect(deliveries[0]?.listener).not.toBe(deliveries[1]?.listener);
        expect(deliveries[0]?.deliveryLog).toBe(firstStoresLog);
        expect(deliveries[1]?.deliveryLog).not.toBe(firstStoresLog);
    });

    test("it resolves only once handle() has finished", async () =>
    {
        const steps: string[] = [];

        class SlowListener extends Listener
        {
            public async handle(): Promise<void>
            {
                await Promise.resolve();
                await Promise.resolve();
                steps.push("handle finished");
            }
        }

        await new QueuedListenerInvoker().invokeHandle(
            invocationOf(asListenerClass(SlowListener), new OrderShippedEvent("order-77"), createTestServiceContainer())
        );
        steps.push("invokeHandle resolved");

        expect(steps).toEqual(["handle finished", "invokeHandle resolved"]);
    });

    test("a synchronous handle() is called and its return awaited like any other", async () =>
    {
        const handled: string[] = [];

        class SynchronousListener extends Listener
        {
            public handle(event: OrderShippedEvent): string
            {
                handled.push(event.orderId);

                return "ignored";
            }
        }

        await new QueuedListenerInvoker().invokeHandle(
            invocationOf(asListenerClass(SynchronousListener), new OrderShippedEvent("order-77"), createTestServiceContainer())
        );

        expect(handled).toEqual(["order-77"]);
    });

    test("a failure thrown by handle() propagates as itself, for the kernel's exception chain", async () =>
    {
        const failure = new Error("mailer unreachable");

        class FailingListener extends Listener
        {
            public async handle(): Promise<void>
            {
                throw failure;
            }
        }

        const rejection = await FailureCapture.rejection(
            () => new QueuedListenerInvoker().invokeHandle(
                invocationOf(asListenerClass(FailingListener), new OrderShippedEvent("order-77"), createTestServiceContainer())
            )
        );

        expect(rejection).toBe(failure);
    });

    test("a listener the container cannot build rejects the delivery with the wiring error, and handle() never runs", async () =>
    {
        const rejection = await FailureCapture.rejection(
            () => new QueuedListenerInvoker().invokeHandle(
                invocationOf(asListenerClass(UnwirableListener), new OrderShippedEvent("order-77"), appContainer())
            ),
            Error
        );

        expect(rejection.message).toContain("Cannot resolve parameter 'ledger: LedgerInterface' of 'UnwirableListener'");
        expect(UnwirableListener.handleRuns).toBe(0);
    });
});
