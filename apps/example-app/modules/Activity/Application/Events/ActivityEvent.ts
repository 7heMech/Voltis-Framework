import { ApplicationEvent } from '@shared/Application/Events/ApplicationEvent';

// The base of the Activity module's own events. A listener of a class hears
// every class that extends it too, so ActivityModule's closure listening to
// ActivityEvent hears every one of them.
export abstract class ActivityEvent extends ApplicationEvent
{
    public static override readonly displayName: string = 'ActivityEvent';

    /** The id the event is about. */
    public readonly subject: string;

    public constructor(subject: string)
    {
        super();
        this.subject = subject;
    }
}
