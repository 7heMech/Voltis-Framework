import { ActivityEvent } from '@modules/Activity/Application/Events/ActivityEvent';

// Dispatched by ActivityController.ping(), which reports which listeners
// heard it, in the order they ran.
export class ActivityPingedEvent extends ActivityEvent
{
    public static override readonly displayName: string = 'ActivityPingedEvent';

    public constructor(public readonly pingId: string)
    {
        super(pingId);
    }
}
