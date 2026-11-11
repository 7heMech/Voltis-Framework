import { Listener } from "../../../../shared/Application/Listeners/Listener";
import type { ReportPublishedEvent } from "../Events/ReportPublishedEvent";
import { AttemptLedger } from "../Services/AttemptLedger";
import { FixtureBehaviour } from "../Services/FixtureBehaviour";

// A queued listener, whose handle() does what the running case set in
// FixtureBehaviour. Its dependency comes through its constructor.
export class NotifySubscribers extends Listener
{
    public static override readonly queued: boolean = true;

    public constructor(private readonly ledger: AttemptLedger)
    {
        super();
    }

    public async handle(event: ReportPublishedEvent): Promise<void>
    {
        await FixtureBehaviour.runListener({ listener: this, event: event, ledger: this.ledger });
    }
}
