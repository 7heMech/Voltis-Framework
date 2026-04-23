export class CircularDependencyDetector
{
    private readonly activeResolutionStack: string[];
    private readonly activeResolutionSet: Set<string>;

    public constructor()
    {
        this.activeResolutionStack = [];
        this.activeResolutionSet = new Set();
    }

    public enter(resolutionKey: string): void
    {
        if (this.activeResolutionSet.has(resolutionKey))
        {
            const cyclePath = [...this.activeResolutionStack, resolutionKey].join(" -> ");
            throw new Error(`Circular dependency detected while resolving services: ${cyclePath}`);
        }

        this.activeResolutionStack.push(resolutionKey);
        this.activeResolutionSet.add(resolutionKey);
    }

    public exit(resolutionKey: string): void
    {
        const topOfStack = this.activeResolutionStack[this.activeResolutionStack.length - 1];

        if (topOfStack !== resolutionKey)
        {
            throw new Error(
                `Circular dependency detector stack imbalance: expected to exit '${resolutionKey}' but top of stack was '${topOfStack ?? "<empty>"}'.`
            );
        }

        this.activeResolutionStack.pop();
        this.activeResolutionSet.delete(resolutionKey);
    }
}
