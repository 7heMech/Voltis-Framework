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

    test("two sequential GET /scope-token requests resolve distinct request-scoped instances and so return different tokens", async () => {
        const featureApp = await LifecycleAppFixture.serve();

        const firstToken = await fetchToken(featureApp);
        const secondToken = await fetchToken(featureApp);

        // The load-bearing assertion: distinct tokens mean the request-scoped
        // service was reconstructed for the second request rather than leaking
        // the first request's instance.
        expect(firstToken).not.toBe(secondToken);
    });
});
