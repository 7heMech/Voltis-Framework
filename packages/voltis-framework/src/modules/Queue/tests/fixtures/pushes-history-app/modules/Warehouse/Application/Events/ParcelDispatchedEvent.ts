import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";

// The application event the tree's queued listeners hear.
export class ParcelDispatchedEvent extends ApplicationEvent
{
    public constructor(
        public readonly parcelId: string,
        public readonly weightGrams: number
    )
    {
        super();
    }
}
