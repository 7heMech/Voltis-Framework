import type { AccountOpenedEvent } from "../Events/AccountOpenedEvent";
import { Listener } from "../../../../shared/Application/Listeners/Listener";

// Deliberately left unexported: this is the mistake the fixture exists to
// show. A queued listener with no static export path is not registered by
// a production build, so a worker could not find it again, and its
// registration is refused at boot. The function below is only how a test
// reaches a class it cannot import, never a pattern for an app: a real app
// declares `export class HiddenQueuedListener extends Listener` and needs
// nothing else.
class HiddenQueuedListener extends Listener
{
    public static override readonly queued: boolean = true;

    public async handle(_event: AccountOpenedEvent): Promise<void>
    {
        // Never runs: its registration is refused.
    }
}

export function hiddenQueuedListenerClass(): typeof HiddenQueuedListener
{
    return HiddenQueuedListener;
}
