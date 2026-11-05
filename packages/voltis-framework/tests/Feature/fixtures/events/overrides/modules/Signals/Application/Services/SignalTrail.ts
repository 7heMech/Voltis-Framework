// Composed over `minimal-app` as `modules/Signals/Application/Services/SignalTrail.ts`.

// What one request's or command's listeners heard, in the order they
// heard it. Request-scoped, so a controller or a command and the listeners
// it reaches share one trail, and the next request starts a new one.
export class SignalTrail
{
    public readonly trailId: string = crypto.randomUUID();

    private readonly heardEntries: string[] = [];

    public add(entry: string): void
    {
        this.heardEntries.push(entry);
    }

    public entries(): readonly string[]
    {
        return [...this.heardEntries];
    }
}
