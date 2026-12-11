import type { EventRegistrar } from "#voltis/modules/Events/EventRegistrar";
import type { FrameworkEventDispatcher } from "#voltis/modules/Events/FrameworkEventDispatcher";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";
import { SessionInvalidatedEvent } from "#voltis/modules/Session/Events/SessionInvalidatedEvent";
import { SessionRegeneratedEvent } from "#voltis/modules/Session/Events/SessionRegeneratedEvent";
import { SessionsRevokedEvent } from "#voltis/modules/Session/Events/SessionsRevokedEvent";
import { SessionStartedEvent } from "#voltis/modules/Session/Events/SessionStartedEvent";
import { SessionUserAttachedEvent } from "#voltis/modules/Session/Events/SessionUserAttachedEvent";
import { SessionUserDetachedEvent } from "#voltis/modules/Session/Events/SessionUserDetachedEvent";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { EventRecorder } from "#voltis/modules/Testing/Internal/Events/EventRecorder";
import { TestEventDispatcher } from "#voltis/modules/Testing/Internal/Events/TestEventDispatcher";

/**
 * A real event dispatcher with a recorder listening to every session
 * event, for the suites that assert on what the session dispatches. Its
 * `frameworkEvents` is what the session wiring, or the kernel harness,
 * takes as its `frameworkEvents` option.
 */
export class SessionEventRecording
{
    public static readonly displayName: string = "SessionEventRecording";

    /** Every event the Session module dispatches. */
    public static readonly SESSION_EVENT_CLASSES = [
        SessionStartedEvent,
        SessionRegeneratedEvent,
        SessionInvalidatedEvent,
        SessionUserAttachedEvent,
        SessionUserDetachedEvent,
        SessionsRevokedEvent,
    ] as const;

    public readonly recorder: EventRecorder = new EventRecorder();

    public readonly frameworkEvents: FrameworkEventDispatcher;

    private constructor(registerMore: (events: EventRegistrar) => void)
    {
        const dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) =>
        {
            for (const eventClass of SessionEventRecording.SESSION_EVENT_CLASSES)
            {
                events.listen(eventClass, this.recorder.listenerFor("recorder"));
            }

            registerMore(events);
        });

        this.frameworkEvents = dispatcher.connectFrameworkEvents();
    }

    /** A recording whose dispatcher also holds the listeners `registerMore` registers, after the recorder's. */
    public static create(registerMore: (events: EventRegistrar) => void = () => undefined): SessionEventRecording
    {
        return new SessionEventRecording(registerMore);
    }

    /** The class names of the events heard so far, in order. */
    public namesHeard(): readonly string[]
    {
        return this.recorder.events().map((event) => readConstructorName(event.constructor));
    }
}
