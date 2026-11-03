import { Listener } from '@shared/Application/Listeners/Listener';
import { ActivityLog } from '@modules/Activity/Application/Services/ActivityLog';
import type { ActivityPingedEvent } from '@modules/Activity/Application/Events/ActivityPingedEvent';

// Records a ping in the activity log. ActivityModule registers it with
// AcknowledgePing in one listen() call, and the two run in the order given.
export class RecordPing extends Listener
{
    public static override readonly displayName: string = 'RecordPing';

    public constructor(private readonly activityLog: ActivityLog)
    {
        super();
    }

    public handle(event: ActivityPingedEvent): void
    {
        this.activityLog.record({ kind: 'ping', subject: event.pingId, heardBy: 'RecordPing', occurredAt: event.occurredAt.toIso() });
    }
}
