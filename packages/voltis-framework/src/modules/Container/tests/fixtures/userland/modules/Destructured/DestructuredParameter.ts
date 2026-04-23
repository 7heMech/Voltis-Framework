export class DestructuredParameter
{
    public constructor({ alpha }: { alpha: string })
    {
        void alpha;
    }

    public handle({ beta, gamma }: { beta: number; gamma?: string }): void
    {
        void beta;
        void gamma;
    }
}
