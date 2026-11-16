import { describe, expect, test } from "bun:test";

import { SessionStartedEvent } from "@voltis/modules/Session/Events/SessionStartedEvent";
import { SessionsRevokedEvent } from "@voltis/modules/Session/Events/SessionsRevokedEvent";
import { SessionEventRecording } from "@voltis/modules/Testing/Internal/Session/SessionEventRecording";

/**
 * `SessionEventRecording` is what the session's suites read the events
 * it dispatched from, so it must hear every session event through a real
 * dispatcher, in order, and run the listeners a case adds after its own.
 */
describe("SessionEventRecording", () =>
{
    test("its framework dispatcher delivers every session event to the recorder, in the order dispatched", async () =>
    {
        const recording = SessionEventRecording.create();

        await recording.frameworkEvents.dispatch(new SessionsRevokedEvent({ kind: "everyone" }, 3));
        await recording.frameworkEvents.dispatch(new SessionStartedEvent("0197a77e-0000-7000-8000-000000000001", null, null, null));

        expect(recording.namesHeard()).toEqual(["SessionsRevokedEvent", "SessionStartedEvent"]);
        expect(SessionEventRecording.SESSION_EVENT_CLASSES).toHaveLength(6);
    });

    test("the listeners a case registers run after the recorder's", async () =>
    {
        const order: string[] = [];
        const recording = SessionEventRecording.create((events) =>
        {
            events.listen(SessionStartedEvent, () =>
            {
                order.push(`case's listener, after ${recording.namesHeard().length} recorded`);
            });
        });

        await recording.frameworkEvents.dispatch(new SessionStartedEvent("0197a77e-0000-7000-8000-000000000001", null, null, null));

        expect(order).toEqual(["case's listener, after 1 recorded"]);
    });
});
