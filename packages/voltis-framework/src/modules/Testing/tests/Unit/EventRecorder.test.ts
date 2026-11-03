import { afterEach, describe, expect, test } from "bun:test";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { EventRecorder } from "@voltis/modules/Testing/Internal/Events/EventRecorder";
import { TestEventDispatcher } from "@voltis/modules/Testing/Internal/Events/TestEventDispatcher";
import { runInEndingTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";

/**
 * The recording listener the event suites assert through: each delivery
 * kept with its event, its class name, and whether it ran inside an
 * open transaction and a live request scope, on one timeline with the
 * suite's own notes.
 */

class UserRegisteredEvent extends ApplicationEvent {}

class PasswordChangedEvent extends ApplicationEvent {}

/** A class whose name a minifier mangled, with the name it declares. */
class MangledNameEvent extends ApplicationEvent
{
    public static override readonly displayName: string = "OrderPlacedEvent";
}

const boundDatabases: FakeDatabase[] = [];

/** A gate a test opens once the work it holds back may go on. */
function gate(): { readonly opened: Promise<void>; readonly open: () => void }
{
    const { promise, resolve } = Promise.withResolvers<void>();

    return { opened: promise, open: () => resolve() };
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("EventRecorder", () => {
    test("records each delivery under its listener's label, with the event and its class name, oldest first", () => {
        const recorder = new EventRecorder();
        const registered = new UserRegisteredEvent();
        const changed = new PasswordChangedEvent();

        recorder.listenerFor("welcome")(registered);
        recorder.listenerFor("security")(changed);

        expect(recorder.deliveries().map((delivery) => [delivery.listenerLabel, delivery.eventName])).toEqual([
            ["welcome", "UserRegisteredEvent"],
            ["security", "PasswordChangedEvent"],
        ]);
        expect(recorder.events()).toEqual([registered, changed]);
        expect(recorder.events()[0]).toBe(registered);
    });

    test("names an event's class by its declared displayName, so a minified build records the same name", () => {
        const recorder = new EventRecorder();

        recorder.listenerFor("audit")(new MangledNameEvent());

        expect(recorder.timeline()).toEqual(["audit: OrderPlacedEvent"]);
    });

    test("note() marks the same timeline, so deliveries read in order against other work", () => {
        const recorder = new EventRecorder();

        recorder.note("callback");
        recorder.listenerFor("welcome")(new UserRegisteredEvent());
        recorder.note("statement");

        expect(recorder.timeline()).toEqual(["callback", "welcome: UserRegisteredEvent", "statement"]);
        // A note is no delivery.
        expect(recorder.deliveries()).toHaveLength(1);
    });

    test("observe is read at each delivery, never later, and the observation is null when the recorder has none", () => {
        let statementCount = 0;
        const observing = new EventRecorder({ observe: () => `statements=${statementCount}` });
        const plain = new EventRecorder();

        observing.listenerFor("first")(new UserRegisteredEvent());
        statementCount = 3;
        observing.listenerFor("second")(new UserRegisteredEvent());
        plain.listenerFor("plain")(new UserRegisteredEvent());

        expect(observing.deliveries().map((delivery) => delivery.observation)).toEqual(["statements=0", "statements=3"]);
        expect(plain.deliveries()[0]!.observation).toBeNull();
    });

    test("deliveries(), timeline() and events() hand back copies, so a test cannot rewrite what was recorded", () => {
        const recorder = new EventRecorder();

        recorder.listenerFor("welcome")(new UserRegisteredEvent());
        (recorder.deliveries() as unknown[]).length = 0;
        (recorder.timeline() as string[]).push("forged");
        (recorder.events() as unknown[]).length = 0;

        expect(recorder.timeline()).toEqual(["welcome: UserRegisteredEvent"]);
        expect(recorder.deliveries()).toHaveLength(1);
        expect(recorder.events()).toHaveLength(1);
    });

    test("its listener fits a registrar's listen() for any event class, and hears what a dispatcher delivers", async () => {
        const recorder = new EventRecorder();
        const dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) =>
        {
            events.listen(UserRegisteredEvent, recorder.listenerFor("welcome"));
            events.listen(PasswordChangedEvent, [recorder.listenerFor("security"), recorder.listenerFor("audit")]);
        });

        await dispatcher.dispatch(new PasswordChangedEvent());
        await dispatcher.dispatch(new UserRegisteredEvent());

        expect(recorder.timeline()).toEqual(["security: PasswordChangedEvent", "audit: PasswordChangedEvent", "welcome: UserRegisteredEvent"]);
    });

    describe("where a delivery ran", () => {
        test("outside any request scope: not in a live scope, and no frame", () => {
            const recorder = new EventRecorder();

            recorder.listenerFor("welcome")(new UserRegisteredEvent());

            expect(recorder.deliveries()[0]).toMatchObject({ insideLiveScope: false, frame: null, insideOpenTransaction: false });
        });

        test("inside a request scope: in a live scope, with the frame the delivery ran in", () => {
            const recorder = new EventRecorder();
            const frame = runInTestRequestScope(() =>
            {
                recorder.listenerFor("welcome")(new UserRegisteredEvent());

                return RequestScope.currentFrame();
            });

            expect(frame).not.toBeNull();
            expect(recorder.deliveries()[0]!.insideLiveScope).toBe(true);
            expect(recorder.deliveries()[0]!.frame).toBe(frame);
        });

        test("in work that outlived its request: the frame it inherited, recorded as no longer live", async () => {
            const recorder = new EventRecorder();
            const resume = gate();
            let lateWork: Promise<void> | null = null;
            let requestFrame: RequestScopeFrame | null = null;

            await runInEndingTestRequestScope(() =>
            {
                requestFrame = RequestScope.currentFrame();
                lateWork = (async () =>
                {
                    await resume.opened;
                    recorder.listenerFor("late")(new UserRegisteredEvent());
                })();
            });

            resume.open();
            await lateWork;

            expect(recorder.deliveries()[0]!.insideLiveScope).toBe(false);
            expect(requestFrame).not.toBeNull();
            expect(recorder.deliveries()[0]!.frame).toBe(requestFrame);
        });

        test("inside a transaction: recorded as inside an open one, and outside it as not", async () => {
            const database = FakeDatabase.bind();
            const recorder = new EventRecorder();

            boundDatabases.push(database);

            await database.manager.connection().transaction(async () =>
            {
                recorder.listenerFor("inside")(new UserRegisteredEvent());
            });
            recorder.listenerFor("after")(new UserRegisteredEvent());

            expect(recorder.deliveries().map((delivery) => [delivery.listenerLabel, delivery.insideOpenTransaction])).toEqual([
                ["inside", true],
                ["after", false],
            ]);
        });

        test("in work a transaction started and did not await, run after it settled: recorded as outside an open one", async () => {
            const database = FakeDatabase.bind();
            const recorder = new EventRecorder();
            const resume = gate();
            let lateWork: Promise<void> | null = null;

            boundDatabases.push(database);

            await database.manager.connection().transaction(async () =>
            {
                lateWork = (async () =>
                {
                    await resume.opened;
                    recorder.listenerFor("late")(new UserRegisteredEvent());
                })();
            });

            resume.open();
            await lateWork;

            // The settled session is still in the work's map; only an
            // unsettled one counts as open.
            expect(recorder.deliveries()[0]!.insideOpenTransaction).toBe(false);
        });
    });
});
