export class GetEventsQuery
{
    public constructor(
        public readonly fromDate?: Date,
        public readonly toDate?: Date,
    ) {}
}
