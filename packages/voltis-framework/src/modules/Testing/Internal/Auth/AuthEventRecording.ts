import { EmailChangeRequestedEvent } from "#voltis/modules/Auth/Events/EmailChangeRequestedEvent";
import { EmailChangedEvent } from "#voltis/modules/Auth/Events/EmailChangedEvent";
import { EmailVerifiedEvent } from "#voltis/modules/Auth/Events/EmailVerifiedEvent";
import { ImpersonationEndedEvent } from "#voltis/modules/Auth/Events/ImpersonationEndedEvent";
import { ImpersonationStartedEvent } from "#voltis/modules/Auth/Events/ImpersonationStartedEvent";
import { PasswordChangedEvent } from "#voltis/modules/Auth/Events/PasswordChangedEvent";
import { PasswordResetRequestedEvent } from "#voltis/modules/Auth/Events/PasswordResetRequestedEvent";
import { SignInFailedEvent } from "#voltis/modules/Auth/Events/SignInFailedEvent";
import { UserCreatedEvent } from "#voltis/modules/Auth/Events/UserCreatedEvent";
import { UserDeletedEvent } from "#voltis/modules/Auth/Events/UserDeletedEvent";
import { UserSignedInEvent } from "#voltis/modules/Auth/Events/UserSignedInEvent";
import { UserSignedOutEvent } from "#voltis/modules/Auth/Events/UserSignedOutEvent";
import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";
import type { EventDispatcher } from "#voltis/modules/Events/EventDispatcher";
import type { EventRegistrar } from "#voltis/modules/Events/EventRegistrar";
import type { EventConstructor } from "#voltis/modules/Events/Types/EventConstructor";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";
import { SessionInvalidatedEvent } from "#voltis/modules/Session/Events/SessionInvalidatedEvent";
import { SessionsRevokedEvent } from "#voltis/modules/Session/Events/SessionsRevokedEvent";
import { SessionUserAttachedEvent } from "#voltis/modules/Session/Events/SessionUserAttachedEvent";
import { SessionUserDetachedEvent } from "#voltis/modules/Session/Events/SessionUserDetachedEvent";
import { EventRecorder } from "#voltis/modules/Testing/Internal/Events/EventRecorder";
import type { EventRecorderOptions } from "#voltis/modules/Testing/Internal/Events/EventRecorder";

/**
 * Records every event the Auth module dispatches, and the session events
 * a sign-in, a sign-out and a revocation dispatch beside them, as an
 * application's listeners hear them: through the real dispatcher, in the
 * order they were delivered.
 *
 * A dispatcher's listeners are registered in one window, which it opens
 * once, so a case that needs listeners of its own (one that throws, say)
 * registers them through `registerMore`, after the recorder's.
 */
export class AuthEventRecording
{
    public static readonly displayName: string = "AuthEventRecording";

    /** Every event the Auth module dispatches. */
    public static readonly AUTH_EVENT_CLASSES: readonly EventConstructor[] = [
        UserCreatedEvent,
        UserDeletedEvent,
        UserSignedInEvent,
        UserSignedOutEvent,
        SignInFailedEvent,
        PasswordChangedEvent,
        PasswordResetRequestedEvent,
        EmailVerifiedEvent,
        EmailChangeRequestedEvent,
        EmailChangedEvent,
        ImpersonationStartedEvent,
        ImpersonationEndedEvent,
    ];

    /** The session events auth's calls cause, recorded on the same timeline. */
    public static readonly SESSION_EVENT_CLASSES: readonly EventConstructor[] = [
        SessionUserAttachedEvent,
        SessionUserDetachedEvent,
        SessionInvalidatedEvent,
        SessionsRevokedEvent,
    ];

    public readonly recorder: EventRecorder;

    private constructor(dispatcher: EventDispatcher, registerMore: (events: EventRegistrar) => void, recorderOptions: EventRecorderOptions)
    {
        this.recorder = new EventRecorder(recorderOptions);

        const registrationWindow = dispatcher.openRegistration();
        const events = registrationWindow.registrarFor("tests/AuthEventRecording");
        const recordEvent = this.recorder.listenerFor("recorder");

        for (const eventClass of [...AuthEventRecording.AUTH_EVENT_CLASSES, ...AuthEventRecording.SESSION_EVENT_CLASSES])
        {
            events.listen(eventClass, recordEvent);
        }

        registerMore(events);
        registrationWindow.close();
    }

    /**
     * Opens `dispatcher`'s registration window, registers the recorder's
     * listeners and the ones `registerMore` registers, and closes it.
     */
    public static listenOn(
        dispatcher: EventDispatcher,
        registerMore: (events: EventRegistrar) => void = () => undefined,
        recorderOptions: EventRecorderOptions = {}
    ): AuthEventRecording
    {
        return new AuthEventRecording(dispatcher, registerMore, recorderOptions);
    }

    /** The class names of the events heard so far, in order. */
    public namesHeard(): readonly string[]
    {
        return this.recorder.events().map((event) => readConstructorName(event.constructor));
    }

    /** Every event of `eventClass` heard so far, in order. */
    public eventsOf<EventType extends DispatchableEvent>(eventClass: abstract new (...parameters: never[]) => EventType): readonly EventType[]
    {
        return this.recorder.events().filter((event): event is EventType => event instanceof eventClass);
    }

    /** The one event of `eventClass` heard so far. Fails loud when there was none, or more than one. */
    public onlyEventOf<EventType extends DispatchableEvent>(eventClass: abstract new (...parameters: never[]) => EventType): EventType
    {
        const heard = this.eventsOf(eventClass);
        const [onlyEvent] = heard;

        if (onlyEvent === undefined || heard.length !== 1)
        {
            throw new Error(
                `Expected one ${readConstructorName(eventClass)}, and heard ${String(heard.length)}. ` +
                `Heard, in order: ${this.namesHeard().join(", ") || "nothing"}.`
            );
        }

        return onlyEvent;
    }
}
