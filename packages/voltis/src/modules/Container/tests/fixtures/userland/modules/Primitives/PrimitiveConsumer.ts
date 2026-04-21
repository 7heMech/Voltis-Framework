export class PrimitiveConsumer
{
    public constructor(
        public readonly id: string,
        public readonly count: number,
        public readonly active: boolean,
        public readonly tag?: string
    )
    {
    }

    public mutate(label: string, retries: number = 3): void
    {
        void label;
        void retries;
    }
}
