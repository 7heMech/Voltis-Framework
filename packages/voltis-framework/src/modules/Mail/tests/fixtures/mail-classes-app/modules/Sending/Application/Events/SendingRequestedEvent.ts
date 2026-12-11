import { ApplicationEvent } from "#voltis/modules/Application/ApplicationEvent";

/** An application event of plain data, which a queued listener can hear: somebody asked for a mail to be sent. */
export class SendingRequestedEvent extends ApplicationEvent
{
    public constructor(public readonly recipient: string)
    {
        super();
    }
}
