import { afterEach, describe, expect, test } from "bun:test";
import { SignInFailureReason } from "#voltis/modules/Auth/Enums/SignInFailureReason";
import { SignInFailedEvent } from "#voltis/modules/Auth/Events/SignInFailedEvent";
import { UserCreatedEvent } from "#voltis/modules/Auth/Events/UserCreatedEvent";
import { EventsFrameworkModule } from "#voltis/modules/Events/EventsFrameworkModule";
import { Events } from "#voltis/modules/Events/Events";
import { AuthEventRecording } from "#voltis/modules/Testing/Internal/Auth/AuthEventRecording";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { resetFrameworkGlobals } from "#voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * Records the auth events an application's listeners would hear, through
 * the real dispatcher. A case reads the order of events from it, so it
 * must hear every auth event, keep the order, and still let a case
 * register listeners of its own in the one window a dispatcher opens.
 */

afterEach(() =>
{
    resetFrameworkGlobals();
});

function frameworkEvents(): ReturnType<ReturnType<typeof Events.current>["connectFrameworkEvents"]>
{
    new EventsFrameworkModule().register(createTestServiceContainer());

    return Events.current().connectFrameworkEvents();
}

describe("AuthEventRecording", () =>
{
    test("hears each auth event dispatched through the framework's path, in order, and reads one by its class", async () =>
    {
        const dispatch = frameworkEvents();
        const recording = AuthEventRecording.listenOn(Events.current());

        await dispatch.dispatch(new SignInFailedEvent(null, null, SignInFailureReason.WrongPassword));
        await dispatch.dispatch(new UserCreatedEvent(1, true, false));

        expect(recording.namesHeard()).toEqual(["SignInFailedEvent", "UserCreatedEvent"]);
        expect(recording.eventsOf(UserCreatedEvent)).toHaveLength(1);
        expect(() => recording.onlyEventOf(SignInFailedEvent)).not.toThrow();
    });

    test("onlyEventOf() fails loud, naming what was heard, when there was none of that class or more than one", async () =>
    {
        const dispatch = frameworkEvents();
        const recording = AuthEventRecording.listenOn(Events.current());

        await dispatch.dispatch(new UserCreatedEvent(1, true, false));
        await dispatch.dispatch(new UserCreatedEvent(2, true, false));

        expect(() => recording.onlyEventOf(UserCreatedEvent)).toThrow("Expected one UserCreatedEvent, and heard 2");
        expect(() => recording.onlyEventOf(SignInFailedEvent)).toThrow("Heard, in order: UserCreatedEvent, UserCreatedEvent");
    });

    test("a listener a case registers hears the events too, after the recorder", async () =>
    {
        const dispatch = frameworkEvents();
        const heardByCase: string[] = [];

        AuthEventRecording.listenOn(Events.current(), (events) =>
        {
            events.listen(UserCreatedEvent, () =>
            {
                heardByCase.push("case");
            });
        });

        await dispatch.dispatch(new UserCreatedEvent(1, true, false));

        expect(heardByCase).toEqual(["case"]);
    });
});
