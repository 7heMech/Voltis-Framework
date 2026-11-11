import type { AccountOpenedEvent } from "../Events/AccountOpenedEvent";
import { Listener } from "../../../../shared/Application/Listeners/Listener";

// A queued listener naming a queue connection the app does not declare,
// so its registration fails the boot.
export class UnknownConnectionListener extends Listener
{
    public static override readonly queued: boolean = true;

    public static override readonly connection: string = "nowhere";

    public async handle(_event: AccountOpenedEvent): Promise<void>
    {
        // Never runs: its registration is refused.
    }
}
