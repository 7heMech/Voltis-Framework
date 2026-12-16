// Composed over `minimal-app` as `modules/Journal/Infrastructure/Services/ScopeEndWitness.ts`.
import { RequestScope } from "#voltis/modules/Container/main";
import { log } from "#voltis/modules/Logging/main";

// Logs one record on the Witness channel when the request or command
// scope it is called in ends, with the outcome the scope ended with.
// Called after the scope has staged an entry: the unit of work added its
// own disposal listener when the scope first staged, so by the time this
// one logs, whatever the unit of work reported at the scope's end is in
// the log ahead of it.
export class ScopeEndWitness
{
    public static readonly displayName: string = "ScopeEndWitness";

    public static watch(key: string): void
    {
        const frame = RequestScope.currentFrame();

        if (frame === null)
        {
            throw new Error(`The scope end of '${key}' cannot be witnessed outside a request or command scope.`);
        }

        frame.requestScopedInstanceStore.onDispose((outcome) =>
        {
            log().channel("Witness").info("The scope ended.", {
                key: key,
                outcome: outcome.outcome,
                reason: outcome.outcome === "failed" ? outcome.reason : null,
            });
        });
    }
}
