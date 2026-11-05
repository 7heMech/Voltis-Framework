import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';

import { ActivityPingedEvent } from '@modules/Activity/Application/Events/ActivityPingedEvent';
import { ActivityLog } from '@modules/Activity/Application/Services/ActivityLog';

export class ActivityControllerDefinition extends Controller
{
    public static readonly displayName: string = 'ActivityController';

    public constructor(private readonly activityLog: ActivityLog)
    {
        super();
    }

    /** The activity recorded so far, newest first. */
    public async index(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ data: this.activityLog.entries() });
    }

    /**
     * Dispatches an `ActivityPingedEvent` and reports which listeners
     * heard it, in the order they ran: the two listener classes registered
     * in one `listen()` call, the subscriber, then the closure listening to
     * the `ActivityEvent` base class. `this.dispatch()` resolves once every
     * listener has run. The e2e build smoke asserts this order on the
     * minified bundle.
     */
    public async ping(context: Context): Promise<HttpResponse>
    {
        const pingId = crypto.randomUUID();

        await this.dispatch(new ActivityPingedEvent(pingId));

        return context.response.json({
            pingId: pingId,
            heardBy: this.activityLog.entriesAbout(pingId).map((entry) => entry.heardBy),
        }, HttpStatus.CREATED);
    }
}

export const ActivityController = bindController(ActivityControllerDefinition);
