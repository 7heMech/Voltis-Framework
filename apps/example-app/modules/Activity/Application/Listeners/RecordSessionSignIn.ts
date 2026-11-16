import { Clock } from 'voltis/datetime';
import type { SessionUserAttachedEvent } from 'voltis/session';
import { Listener } from '@shared/Application/Listeners/Listener';
import { ActivityLog } from '@modules/Activity/Application/Services/ActivityLog';

// Records each sign-in: a framework event, which the session dispatches
// once the session's new user is stored, and which application code
// listens to as it does to any event, but can never dispatch itself.
export class RecordSessionSignIn extends Listener
{
    public static override readonly displayName: string = 'RecordSessionSignIn';

    public constructor(private readonly activityLog: ActivityLog)
    {
        super();
    }

    public handle(event: SessionUserAttachedEvent): void
    {
        this.activityLog.record({
            kind: 'session-signed-in',
            subject: String(event.userId),
            heardBy: 'RecordSessionSignIn',
            occurredAt: Clock.now().toIso(),
        });
    }
}
