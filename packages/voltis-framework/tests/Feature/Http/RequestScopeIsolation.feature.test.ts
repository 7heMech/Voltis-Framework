import { describe, expect, test } from "bun:test";
import { FeatureApp } from "../Support/FeatureApp";
import { LifecycleAppFixture } from "../Support/LifecycleAppFixture";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Per-request DI scope isolation, proven over a real socket.
 *
 * `/scope-token` is served by a controller whose constructor takes a
 * request-scoped service (`RequestScopeToken`). That service generates a fresh
 * token in its constructor, and the kernel resolves the controller once per
 * request against that request's own scoped instance store. So two separate
 * requests construct two separate service instances and therefore observe two
 * distinct tokens — request-scoped state is never reused across requests.
 */
describe("HTTP request-scoped DI isolation (feature)", () => {
    FeatureTestHarness.installIsolation();

    async function fetchToken(featureApp: FeatureApp): Promise<string>
    {
        const response = await featureApp.fetch("/scope-token");

        expect(response.status).toBe(200);

        const body = await response.json() as { token: string };

        // A real, non-empty token guards against a silent "both undefined"
        // pass: two missing tokens would also be unequal-by-nothing, so the
        // test must first confirm a token was actually produced.
        expect(typeof body.token).toBe("string");
        expect(body.token.length).toBeGreaterThan(0);

        return body.token;
    }

    /**
     * Extract the opening and closing facade tokens from a fully-read
     * /facade-stream SSE body. Each frame is `event: <name>` + `data: <json>`
     * separated by a blank line; both tokens must be real non-empty strings —
     * two missing tokens would also compare "stable", so absence fails loud
     * here rather than passing by accident.
     */
    function parseStreamedTokens(rawSseBody: string): { opening: string; closing: string }
    {
        const tokensByEvent = new Map<string, string>();

        for (const frame of rawSseBody.split("\n\n"))
        {
            const eventMatch = frame.match(/^event: (.+)$/m);
            const dataMatch = frame.match(/^data: (.+)$/m);

            if (eventMatch !== null && dataMatch !== null)
            {
                const payload = JSON.parse(dataMatch[1] as string) as { token: string };
                tokensByEvent.set(eventMatch[1] as string, payload.token);
            }
        }

        const opening = tokensByEvent.get("opening");
        const closing = tokensByEvent.get("closing");

        if (typeof opening !== "string" || opening.length === 0 || typeof closing !== "string" || closing.length === 0)
        {
            throw new Error(`Expected the SSE body to carry non-empty opening and closing tokens, got: ${rawSseBody}`);
        }

        return { opening: opening, closing: closing };
    }

    test("two sequential GET /scope-token requests resolve distinct request-scoped instances and so return different tokens", async () => {
        const featureApp = await LifecycleAppFixture.serve();

        const firstToken = await fetchToken(featureApp);
        const secondToken = await fetchToken(featureApp);

        // The load-bearing assertion: distinct tokens mean the request-scoped
        // service was reconstructed for the second request rather than leaking
        // the first request's instance.
        expect(firstToken).not.toBe(secondToken);
    });

    test("two concurrent GET /facade-token requests read a request-scoped facade without cross-request leakage", async () => {
        // The assembled-surface case module-local fakes cannot reach: two
        // requests over the real socket, interleaving through Bun's accept
        // loop, each reading the request-scoped Scope facade twice around a
        // deliberate mid-handler pause — from a plain closure that nothing
        // threads the store into. Stable tokens within each response prove
        // the facade stayed on its own request's instance across the
        // interleaving; distinct tokens across responses prove no sharing.
        const featureApp = await LifecycleAppFixture.serve();

        type FacadeTokenBody = { firstToken: string; secondToken: string };

        const [slowResponse, fastResponse] = await Promise.all([
            featureApp.fetch("/facade-token?delay=30"),
            featureApp.fetch("/facade-token?delay=5"),
        ]);

        expect(slowResponse.status).toBe(200);
        expect(fastResponse.status).toBe(200);

        const slowBody = await slowResponse.json() as FacadeTokenBody;
        const fastBody = await fastResponse.json() as FacadeTokenBody;

        // Real tokens first — two missing values would also compare "stable".
        expect(typeof slowBody.firstToken).toBe("string");
        expect(slowBody.firstToken.length).toBeGreaterThan(0);
        expect(typeof fastBody.firstToken).toBe("string");
        expect(fastBody.firstToken.length).toBeGreaterThan(0);

        expect(slowBody.secondToken).toBe(slowBody.firstToken);
        expect(fastBody.secondToken).toBe(fastBody.firstToken);
        expect(slowBody.firstToken).not.toBe(fastBody.firstToken);
    });

    test("two concurrent GET /facade-stream SSE responses read the request-scoped facade mid-stream without cross-request leakage", async () => {
        // The streamed assembled-surface case: each producer only starts
        // once the client consumes over the real socket — after `handle()`
        // has returned — and reads the Scope facade twice around a pause
        // wide enough for the two producers to interleave. Stable tokens
        // within each stream prove the producer stayed inside its own
        // request's live scope for the stream's whole life; distinct
        // tokens across streams prove no sharing.
        const featureApp = await LifecycleAppFixture.serve();

        const [firstResponse, secondResponse] = await Promise.all([
            featureApp.fetch("/facade-stream"),
            featureApp.fetch("/facade-stream"),
        ]);

        expect(firstResponse.status).toBe(200);
        expect(secondResponse.status).toBe(200);
        expect(firstResponse.headers.get("Content-Type")).toBe("text/event-stream; charset=utf-8");

        const firstTokens = parseStreamedTokens(await firstResponse.text());
        const secondTokens = parseStreamedTokens(await secondResponse.text());

        expect(firstTokens.closing).toBe(firstTokens.opening);
        expect(secondTokens.closing).toBe(secondTokens.opening);
        expect(firstTokens.opening).not.toBe(secondTokens.opening);
    });
});
