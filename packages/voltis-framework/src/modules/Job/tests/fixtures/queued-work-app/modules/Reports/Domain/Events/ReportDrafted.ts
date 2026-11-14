import { DomainEvent } from "../../../../shared/Domain/DomainEvent";

// A domain event, which is never queued for a listener: the commit that
// writes its aggregate releases it, inside the module.
export class ReportDrafted extends DomainEvent
{
    public constructor(public readonly reportId: string)
    {
        super();
    }
}
