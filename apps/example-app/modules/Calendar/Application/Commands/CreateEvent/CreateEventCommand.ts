export class CreateEventCommand
{
    public constructor(
        public readonly title: string,
        public readonly date: Date,
    ) {}
}
