// Composed over `minimal-app` as `modules/Signals/Application/Listeners/LogNotice.ts`.
import { RequestScope } from "@voltis/modules/Container/main";
import { log } from "@voltis/modules/Logging/main";
import { Listener } from "../../../../shared/Application/Listeners/Listener";
import type { NoticeEvent } from "../Events/NoticeEvent";

// Logs each notice, and whether a request scope was running around it.
export class LogNotice extends Listener
{
    public handle(event: NoticeEvent): void
    {
        log().channel("Witness").info("A notice was heard.", {
            notice: event.noticeName,
            insideScope: RequestScope.currentFrame() !== null,
        });
    }
}
