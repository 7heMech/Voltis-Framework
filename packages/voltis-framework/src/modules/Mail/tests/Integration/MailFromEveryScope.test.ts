import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { RequestScopeEndedError } from "@voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { EventDispatcher } from "@voltis/modules/Events/EventDispatcher";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LeftRunningWork } from "@voltis/modules/Testing/Internal/Async/LeftRunningWork";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { JobKernelHarness } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { MailTestWiring } from "@voltis/modules/Testing/Internal/Mail/MailTestWiring";
import { runInEndingTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { SendingRequestedEvent } from "../fixtures/mail-classes-app/modules/Sending/Application/Events/SendingRequestedEvent";
import { SendingQueuedListener } from "../fixtures/mail-classes-app/modules/Sending/Application/Listeners/SendingQueuedListener";
import { SendingScopedMail } from "../fixtures/mail-classes-app/modules/Sending/Application/Mail/SendingScopedMail";
import { SendingJournal } from "../fixtures/mail-classes-app/modules/Sending/Application/Services/SendingJournal";
import { SendingScopeMarker } from "../fixtures/mail-classes-app/modules/Sending/Application/Services/SendingScopeMarker";

/**
 * Where a mail class is built when `send()` is called from each place an
 * application runs code: a request, a command, a job's attempt, a queued
 * listener, out-of-band work, and code in no scope at all.
 *
 * A mail class is built in the scope of the code that sends it, so a
 * dependency registered once per request is the same instance for every
 * mail that scope sends, and another instance in the next scope. Outside
 * any scope there is nothing to share it through, so each mail gets its
 * own. `SendingScopedMail` shows which: its subject carries the serial of
 * the request-scoped marker it was built with.
 *
 * A send or a queueing from work that outlived its request is refused,
 * since what the mail class would be built from has gone.
 */

const MAIL_CLASSES_APP_PATH: string = fileURLToPath(new URL("../fixtures/mail-classes-app", import.meta.url));

/** One sync connection, the app's default, as a new app ships it, so a queued listener's delivery runs at once. */
const SYNC_QUEUE_CONFIG: QueueConfigShape = {
    default: "sync",
    connections: {
        sync: { driver: "sync" },
    },
};

/** The module the listener is registered for, named in a registration's refusal. */
const MODULE_LABEL: string = "modules/Sending/SendingModule.ts";

/** The mail module over a container of the scanned mail classes, the scope marker registered once per request. */
type ScopedMailSetup = {
    readonly wiring: MailTestWiring;
    readonly container: ServiceContainer;
};

let mailClassesTree: ScannedFixtureTree;

let restoreLogger: () => void = () => undefined;

/**
 * The wiring a case sends through. The scope marker is bound as an app
 * binds a per-request service. The wiring registers its manager under
 * its type name, as the Mail module does, so the fixture's job and
 * listener are given it through their constructors.
 */
async function scopedMailSetup(): Promise<ScopedMailSetup>
{
    const container = mailClassesTree.createContainer();

    container.requestScoped(SendingScopeMarker, SendingScopeMarker);

    const wiring = await MailTestWiring.create({ container: container, withQueue: true });

    return { wiring: wiring, container: container };
}

/** Sends `SendingScopedMail` once through the wiring, from wherever the call is made. */
async function sendScopedMail(wiring: MailTestWiring): Promise<void>
{
    await wiring.manager.to("ada@example.test").send(SendingScopedMail);
}

/** The scope marker's serial each sent mail was built with, read from its subject, in the order the mails were sent. */
function markerSerialsOfSentMails(wiring: MailTestWiring): readonly number[]
{
    return wiring.driver().sentMails.map((mail) => Number(mail.subject.replace("Built with scope marker ", "")));
}

/** A queue manager over `container` with only the sync connection, its job kernel connected, as the Queue module connects it. */
function syncQueueManagerOver(container: ServiceContainer): QueueManager
{
    const queueManager = new QueueManager(QueueSettings.fromConfig(SYNC_QUEUE_CONFIG, false, null), container, new FrameworkJobRegistry());

    queueManager.connectJobKernel(JobKernelHarness.kernelOver(container));

    return queueManager;
}

/** A dispatcher over `container` whose one listener is the fixture's queued listener, its deliveries run by a sync queue. */
function dispatcherWithQueuedListenerOver(container: ServiceContainer): EventDispatcher
{
    const dispatcher = new EventDispatcher(container);
    const queueManager = syncQueueManagerOver(container);

    dispatcher.connectQueuedDelivery({
        requireQueueableListener: (listenerClass) =>
        {
            queueManager.requireQueueableListener(listenerClass);
        },
        requireQueueableEvent: (event) =>
        {
            queueManager.requireQueueableEvent(event);
        },
        push: async (listenerClass, event) =>
        {
            await queueManager.pushListener(listenerClass, event);
        },
    });

    const registrationWindow = dispatcher.openRegistration();

    registrationWindow.registrarFor(MODULE_LABEL).listen(SendingRequestedEvent, SendingQueuedListener);
    registrationWindow.close();

    return dispatcher;
}

beforeAll(async () =>
{
    mailClassesTree = await ScannedFixtureTree.scan(MAIL_CLASSES_APP_PATH);
});

beforeEach(() =>
{
    restoreLogger = installCapturingLogger().restore;
});

afterEach(() =>
{
    SendingScopeMarker.resetBuiltCount();
    SendingJournal.clear();
    restoreLogger();
});

describe("send() — the mail class is built in the scope of the code that sends it", () =>
{
    test("in a request, every mail the request sends is built with the request's own marker, and the next request's with another", async () =>
    {
        const { wiring } = await scopedMailSetup();

        await runInTestRequestScope(async () =>
        {
            await sendScopedMail(wiring);
            await sendScopedMail(wiring);
        }, { channel: RequestScopeChannel.HTTP });
        await runInTestRequestScope(async () =>
        {
            await sendScopedMail(wiring);
        }, { channel: RequestScopeChannel.HTTP });

        expect(markerSerialsOfSentMails(wiring)).toEqual([1, 1, 2]);
    });

    test("in a command's scope, the same holds: one marker for the command's mails, another for the next command's", async () =>
    {
        const { wiring } = await scopedMailSetup();

        await runInTestRequestScope(async () =>
        {
            await sendScopedMail(wiring);
            await sendScopedMail(wiring);
        }, { channel: RequestScopeChannel.CONSOLE });
        await runInTestRequestScope(async () =>
        {
            await sendScopedMail(wiring);
        }, { channel: RequestScopeChannel.CONSOLE });

        expect(markerSerialsOfSentMails(wiring)).toEqual([1, 1, 2]);
    });

    test("in a job's attempt, run by the job runtime, both mails the job sends share the attempt's marker, and a second attempt has its own", async () =>
    {
        const { wiring, container } = await scopedMailSetup();
        const kernel = JobKernelHarness.kernelOver(container);
        const jobClassKey = mailClassesTree.classKeyOf("SendingScopedMailJob");

        const firstAttempt = await kernel.runAttempt(JobKernelHarness.attemptAt(jobClassKey, { payload: { recipient: "ada@example.test" } }));
        const secondAttempt = await kernel.runAttempt(JobKernelHarness.attemptAt(jobClassKey, { payload: { recipient: "ada@example.test" } }));

        JobKernelHarness.requireOutcome(firstAttempt, "finished");
        JobKernelHarness.requireOutcome(secondAttempt, "finished");
        expect(markerSerialsOfSentMails(wiring)).toEqual([1, 1, 2, 2]);
        expect(SendingJournal.entries().map((entry) => entry.sentBy)).toEqual(["SendingScopedMailJob", "SendingScopedMailJob"]);
        expect(SendingJournal.entries().flatMap((entry) => entry.messageIds)).toEqual(wiring.driver().sentMails.map((mail) => mail.messageId));
    });

    test("in a queued listener, the mails are built in the delivery's own scope, not the scope of the request that dispatched the event", async () =>
    {
        const { wiring, container } = await scopedMailSetup();
        const dispatcher = dispatcherWithQueuedListenerOver(container);

        await runInTestRequestScope(async () =>
        {
            await sendScopedMail(wiring);
            await dispatcher.dispatch(new SendingRequestedEvent("grace@example.test"));
            await sendScopedMail(wiring);
        }, { channel: RequestScopeChannel.HTTP });

        // The request's own two mails share its marker; the listener's two share another.
        expect(markerSerialsOfSentMails(wiring)).toEqual([1, 2, 2, 1]);
        expect(wiring.driver().sentMails.map((mail) => mail.to[0]?.address)).toEqual([
            "ada@example.test", "grace@example.test", "grace@example.test", "ada@example.test",
        ]);
        expect(SendingJournal.entries().map((entry) => entry.sentBy)).toEqual(["SendingQueuedListener"]);
    });

    test("in container.runInScope(), out-of-band work has a scope of its own, so its mails share one marker", async () =>
    {
        const { wiring, container } = await scopedMailSetup();

        await container.runInScope(async () =>
        {
            await sendScopedMail(wiring);
            await sendScopedMail(wiring);
        });
        await container.runInScope(async () =>
        {
            await sendScopedMail(wiring);
        });

        expect(markerSerialsOfSentMails(wiring)).toEqual([1, 1, 2]);
    });

    test("outside any scope, there is nothing to share a per-request dependency through, so each mail is built with a marker of its own", async () =>
    {
        const { wiring } = await scopedMailSetup();

        await sendScopedMail(wiring);
        await sendScopedMail(wiring);

        expect(markerSerialsOfSentMails(wiring)).toEqual([1, 2]);
        expect(wiring.events.namesHeard()).toEqual(["MailSentEvent", "MailSentEvent"]);
    });

    test("two requests sending at the same time each keep their own marker", async () =>
    {
        const { wiring } = await scopedMailSetup();
        const bothStarted = Promise.withResolvers<void>();
        let requestsStarted = 0;
        const sendTwiceInOneRequest = async (): Promise<void> => await runInTestRequestScope(async () =>
        {
            await sendScopedMail(wiring);
            requestsStarted += 1;

            // The second mail of each request waits until both requests have sent their first.
            if (requestsStarted === 2)
            {
                bothStarted.resolve();
            }

            await bothStarted.promise;
            await sendScopedMail(wiring);
        }, { channel: RequestScopeChannel.HTTP });

        await Promise.all([sendTwiceInOneRequest(), sendTwiceInOneRequest()]);

        // Each request's first mail, then each request's second: the pairs interleave and never mix.
        expect(markerSerialsOfSentMails(wiring)).toEqual([1, 2, 1, 2]);
    });
});

describe("send() and queue() from work that outlived its request", () =>
{
    test("a send left running past the end of its request is refused with RequestScopeEndedError, naming the send, and builds no mail", async () =>
    {
        const { wiring } = await scopedMailSetup();
        const requestEnded = Promise.withResolvers<void>();
        const leftRunning = await runInEndingTestRequestScope(() => LeftRunningWork.startAfter(
            requestEnded.promise,
            async () => await FailureCapture.rejection(async () => await sendScopedMail(wiring), RequestScopeEndedError)
        ));

        requestEnded.resolve();

        const refusal = await leftRunning.settled;

        expect(refusal.serviceLabel).toBe("The send of the mail 'SendingScopedMail'");
        expect(SendingScopeMarker.builtCount).toBe(0);
        expect(wiring.driver().sentMails).toEqual([]);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("a queueing left running past the end of its request is refused the same way, naming the queueing, and hands the queue nothing", async () =>
    {
        const { wiring } = await scopedMailSetup();
        const requestEnded = Promise.withResolvers<void>();
        const leftRunning = await runInEndingTestRequestScope(() => LeftRunningWork.startAfter(
            requestEnded.promise,
            async () => await FailureCapture.rejection(
                async () => await wiring.manager.to("ada@example.test").queue({ subject: "Too late", text: "body" }),
                RequestScopeEndedError
            )
        ));

        requestEnded.resolve();

        const refusal = await leftRunning.settled;

        expect(refusal.serviceLabel).toBe("The queueing of an inline mail");
        expect(wiring.pushes).toEqual([]);
    });

    test("the same send made before the request ends goes out, so the refusal is about the ended scope and nothing else", async () =>
    {
        const { wiring } = await scopedMailSetup();

        await runInEndingTestRequestScope(async () =>
        {
            await sendScopedMail(wiring);
        });

        expect(markerSerialsOfSentMails(wiring)).toEqual([1]);
    });
});
