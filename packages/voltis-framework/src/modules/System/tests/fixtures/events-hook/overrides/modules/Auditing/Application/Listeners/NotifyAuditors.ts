// Composed over `app` as `modules/Auditing/Application/Listeners/NotifyAuditors.ts`.
import { Listener } from "#voltis/modules/Application/Listener";
import type { AuditorDirectoryInterface } from "../Contracts/AuditorDirectoryInterface";
import type { BootProbeEvent } from "../../../Zeta/Application/Events/BootProbeEvent";

/** A listener whose dependency no module binds. */
export class NotifyAuditors extends Listener
{
    public constructor(private readonly auditors: AuditorDirectoryInterface)
    {
        super();
    }

    public handle(event: BootProbeEvent): void
    {
        this.auditors.notify(`boot probe from ${event.dispatchedBy}`);
    }
}
