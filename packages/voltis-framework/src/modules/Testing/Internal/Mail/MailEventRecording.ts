import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import type { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { MailFailedEvent } from "@voltis/modules/Mail/Events/MailFailedEvent";
import { MailSentEvent } from "@voltis/modules/Mail/Events/MailSentEvent";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { EventRecorder } from "@voltis/modules/Testing/Internal/Events/EventRecorder";
import type { EventRecorderOptions } from "@voltis/modules/Testing/Internal/Events/EventRecorder";
import { TestEventDispatcher } from "@voltis/modules/Testing/Internal/Events/TestEventDispatcher";

/**
 * A real event dispatcher with a recorder listening to both mail events,
 * for the suites that assert on what the Mail module dispatches. Its
 * `frameworkEvents` is what the mail wiring hands the module's outcome
 * reporter, as the Events module hands it at boot.
 *
 * The recorder notes, for each delivery, whether it ran inside an open
 * transaction, which no mail event may.
 */
export class MailEventRecording
{
    public static readonly displayName: string = "MailEventRecording";

    /** Every event the Mail module dispatches. */
    public static readonly MAIL_EVENT_CLASSES = [MailSentEvent, MailFailedEvent] as const;

    public readonly recorder: EventRecorder;

    public readonly frameworkEvents: FrameworkEventDispatcher;

    private constructor(registerMore: (events: EventRegistrar) => void, recorderOptions: EventRecorderOptions)
    {
        this.recorder = new EventRecorder(recorderOptions);

        const dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) =>
        {
            for (const eventClass of MailEventRecording.MAIL_EVENT_CLASSES)
            {
                events.listen(eventClass, this.recorder.listenerFor("recorder"));
            }

            registerMore(events);
        });

        this.frameworkEvents = dispatcher.connectFrameworkEvents();
    }

    /**
     * A recording whose dispatcher also holds the listeners `registerMore`
     * registers, after the recorder's. `recorderOptions.observe` is read
     * at each delivery, for a case that needs to know what else had
     * happened by then, such as the statements a fake database had run.
     */
    public static create(
        registerMore: (events: EventRegistrar) => void = () => undefined,
        recorderOptions: EventRecorderOptions = {}
    ): MailEventRecording
    {
        return new MailEventRecording(registerMore, recorderOptions);
    }

    /** The class names of the mail events heard so far, in order. */
    public namesHeard(): readonly string[]
    {
        return this.recorder.events().map((event) => readConstructorName(event.constructor));
    }

    /** Every `MailSentEvent` heard so far, in order. */
    public sentEvents(): readonly MailSentEvent[]
    {
        return this.recorder.events().filter((event): event is MailSentEvent => event instanceof MailSentEvent);
    }

    /** Every `MailFailedEvent` heard so far, in order. */
    public failedEvents(): readonly MailFailedEvent[]
    {
        return this.recorder.events().filter((event): event is MailFailedEvent => event instanceof MailFailedEvent);
    }
}
