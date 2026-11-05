// Composed over `minimal-app` as `modules/Signals/Interface/Commands/AnnounceUnscopedCommand.ts`.
import { Command, defineSignature } from "@voltis/modules/Console/main";
import { NoticeEvent } from "../../Application/Events/NoticeEvent";

// Announces a notice two ways with no request scope: it declares
// runsInRequestScope = false, so it runs outside any frame, its dispatch()
// delivers at once, and its commit() writes nothing and delivers the event
// declared on it at once as well.
export class AnnounceUnscopedCommand extends Command
{
    public static readonly signature = defineSignature("signals:announce-unscoped");

    public static readonly description = "Announce notices outside any request scope.";

    public static override readonly runsInRequestScope: boolean = false;

    public async handle(): Promise<number>
    {
        await this.dispatch(new NoticeEvent("dispatched"));
        await this.commit({ events: [new NoticeEvent("declared")] });

        return Command.SUCCESS;
    }
}
