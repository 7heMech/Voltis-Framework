import type { RecordedFetchRequest } from "#voltis/modules/Testing/Internal/Client/Types/RecordedFetchRequest";

/**
 * A `fetch` for `VoltisClient`'s `fetch` option that sends nothing: it
 * records each address and what was sent with it, and answers from a
 * queue of answers the test scripted, one per request, in order. A
 * request with no answer left rejects, naming its address, so a case
 * never passes on an answer it did not script.
 *
 * An answer can be JSON, text, an empty body, the browser's answer to a
 * redirect it was told not to follow (`opaqueredirect`, which cannot be
 * built with `new Response()`), a failure of the request itself, or no
 * answer until the request's signal aborts.
 */
export class ScriptedFetch
{
    public static readonly displayName: string = "ScriptedFetch";

    /** Every request made, in order. */
    public readonly requests: RecordedFetchRequest[] = [];

    private readonly answers: Array<(init: RequestInit) => Promise<Response>> = [];

    /** The function to give the client. */
    public get fetch(): (address: string, init: RequestInit) => Promise<Response>
    {
        return (address: string, init: RequestInit) => this.answer(address, init);
    }

    /** The latest request; fails when none has been made. */
    public get latest(): RecordedFetchRequest
    {
        const latestRequest = this.requests.at(-1);

        if (latestRequest === undefined)
        {
            throw new Error("ScriptedFetch has been sent no request yet.");
        }

        return latestRequest;
    }

    /** Answers the next request with `body` as JSON, at `status`. */
    public answerJson(status: number, body: unknown): this
    {
        return this.answerWith(() => new Response(JSON.stringify(body), {
            status: status,
            headers: { "Content-Type": "application/json" },
        }));
    }

    /** Answers the next request with `text` as it is, at `status`. */
    public answerText(status: number, text: string, contentType: string = "text/html; charset=utf-8"): this
    {
        return this.answerWith(() => new Response(text, { status: status, headers: { "Content-Type": contentType } }));
    }

    /** Answers the next request with no body, at `status`. */
    public answerEmpty(status: number, headers: Readonly<Record<string, string>> = {}): this
    {
        return this.answerWith(() => new Response(null, { status: status, headers: { ...headers } }));
    }

    /**
     * Answers the next request as a browser answers a redirect it was
     * told not to follow: an answer of type `opaqueredirect`, which
     * hides the redirect's status and address.
     */
    public answerOpaqueRedirect(): this
    {
        return this.answerWith(() =>
        {
            const opaqueAnswer = new Response(null, { status: 200 });

            Object.defineProperty(opaqueAnswer, "type", { value: "opaqueredirect" });

            return opaqueAnswer;
        });
    }

    /** Makes the next request fail as `fetch()` does when nothing could be sent, rejecting with `failure`. */
    public failWith(failure: Error): this
    {
        this.answers.push(() => Promise.reject(failure));

        return this;
    }

    /**
     * Leaves the next request unanswered until its signal aborts, then
     * rejects with the signal's reason, as `fetch()` does. A signal that
     * has already aborted rejects at once. A request sent with no signal
     * rejects with an error saying so, since it could never be answered.
     */
    public holdUntilAborted(): this
    {
        this.answers.push((init) => new Promise<Response>((_resolve, reject) =>
        {
            const signal = init.signal ?? null;

            if (signal === null)
            {
                reject(new Error("ScriptedFetch was told to hold a request until it is aborted, and the request was sent with no signal."));
            }
            else if (signal.aborted)
            {
                reject(signal.reason);
            }
            else
            {
                signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            }
        }));

        return this;
    }

    /** Answers the next request with what `buildResponse` returns. */
    public answerWith(buildResponse: () => Response): this
    {
        this.answers.push(() => Promise.resolve(buildResponse()));

        return this;
    }

    private async answer(address: string, init: RequestInit): Promise<Response>
    {
        this.requests.push(ScriptedFetch.record(address, init));

        const nextAnswer = this.answers.shift();

        if (nextAnswer === undefined)
        {
            throw new Error(`ScriptedFetch has no answer scripted for ${init.method ?? "GET"} ${address}.`);
        }

        return await nextAnswer(init);
    }

    private static record(address: string, init: RequestInit): RecordedFetchRequest
    {
        const headers = new Headers(init.headers);

        return {
            address: address,
            method: init.method ?? "GET",
            headers: Object.fromEntries(headers.entries()),
            body: typeof init.body === "string" ? init.body : null,
            credentials: init.credentials ?? null,
            redirect: init.redirect ?? null,
            signal: init.signal ?? null,
        };
    }
}
