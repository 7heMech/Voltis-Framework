import type { Instant } from 'voltis/datetime';

export class GetEventsQuery
{
    public constructor(
        public readonly fromDate?: Instant,
        public readonly toDate?: Instant,
    ) {}
}
