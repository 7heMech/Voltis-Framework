// Composed over `minimal-app` as `modules/Lifecycle/Application/Services/RequestScopeToken.ts`.
// A request-scoped marker service. The token is generated once in the
// constructor, so a fresh value exists for each request-scoped instance the
// container creates. Registered request-scoped in LifecycleModule, it lets a
// feature test prove that two separate requests resolve two distinct
// instances (per-request scope isolation) rather than sharing one.
export class RequestScopeToken
{
    private readonly value: string;

    public constructor()
    {
        this.value = crypto.randomUUID();
    }

    public token(): string
    {
        return this.value;
    }
}
