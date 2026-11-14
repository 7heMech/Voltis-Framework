// Composed over `minimal-app` as `modules/Errands/Application/Services/ErrandScope.ts`.

// Request-scoped, so each request, each job attempt and each queued
// listener's delivery gets one of its own, told apart by its id.
export class ErrandScope
{
    public readonly scopeId: string = crypto.randomUUID();
}
