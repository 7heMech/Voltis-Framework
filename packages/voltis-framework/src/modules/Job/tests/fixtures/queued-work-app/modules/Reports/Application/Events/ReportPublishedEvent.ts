import type { Instant } from "#voltis/modules/DateTime/Instant";
import { ApplicationEvent } from "../../../../shared/Application/Events/ApplicationEvent";

// The application event the fixture's queued listener hears. Its getter
// lets a suite see that a rebuilt event keeps its class's behaviour.
export class ReportPublishedEvent extends ApplicationEvent
{
    public constructor(
        public readonly reportId: string,
        public readonly approvedAt: Instant
    )
    {
        super();
    }

    public get headline(): string
    {
        return `Report ${this.reportId} was published`;
    }
}
