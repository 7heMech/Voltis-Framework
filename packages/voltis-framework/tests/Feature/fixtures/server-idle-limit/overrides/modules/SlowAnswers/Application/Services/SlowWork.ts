// Composed over `minimal-app` as `modules/SlowAnswers/Application/Services/SlowWork.ts`.

/** How a stretch of slow work ended: it ran its full length, or its request ended first. */
export type SlowWorkOutcome = "ran-its-full-length" | "request-ended-first";

/**
 * Work that keeps a handler busy, sending nothing, for a set length of
 * time, as a slow query or a slow call to another service would. It
 * stops early when its request's signal aborts, so a request whose
 * connection the server closed does not hold the server's shutdown
 * back for the rest of the wait.
 */
export class SlowWork
{
    public static readonly displayName: string = "SlowWork";

    public static async runFor(durationMs: number, requestSignal: AbortSignal): Promise<SlowWorkOutcome>
    {
        if (requestSignal.aborted)
        {
            return "request-ended-first";
        }

        return await new Promise<SlowWorkOutcome>((resolveOutcome) =>
        {
            const stopWhenTheRequestEnds = function(): void
            {
                clearTimeout(fullLengthTimer);
                resolveOutcome("request-ended-first");
            };

            const finishAtFullLength = function(): void
            {
                requestSignal.removeEventListener("abort", stopWhenTheRequestEnds);
                resolveOutcome("ran-its-full-length");
            };

            const fullLengthTimer = setTimeout(finishAtFullLength, durationMs);

            requestSignal.addEventListener("abort", stopWhenTheRequestEnds, { once: true });
        });
    }
}
