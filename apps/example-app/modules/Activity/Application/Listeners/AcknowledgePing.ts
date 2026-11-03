import { Listener } from '@shared/Application/Listeners/Listener';
import { ActivityLog } from '@modules/Activity/Application/Services/ActivityLog';
import type { ActivityPingedEvent } from '@modules/Activity/Application/Events/ActivityPingedEvent';

// Records that a ping was acknowledged; runs after RecordPing, the listener
// registered before it in the same listen() call.
export class AcknowledgePing extends Listener
{
    public static override readonly displayName: string = 'AcknowledgePing';

    public constructor(private readonly activityLog: ActivityLog)
    {
        super();
    }

    public handle(event: ActivityPingedEvent): void
    {
        this.activityLog.record({
            kind: 'ping-acknowledged',
            subject: event.pingId,
            heardBy: 'AcknowledgePing',
            occurredAt: event.occurredAt.toIso(),
        });
    }
}
