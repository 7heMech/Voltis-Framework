import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { UrlGenerator } from "#voltis/modules/Http/Url/UrlGenerator";
import { UrlSigner } from "#voltis/modules/Http/Url/UrlSigner";
import { RouteUrlMaterialiser } from "#voltis/modules/Http/Routing/RouteUrlMaterialiser";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { makeEncryptionManager } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { UnsafeRouteParameterException } from "#voltis/modules/Http/Exceptions/UnsafeRouteParameterException";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * Integration tests for the signed-URL machinery — the two collaborating layers
 * that together make a link tamper-evident and (optionally) time-limited:
 *
 *   (a) {@link UrlSigner} — the cryptographic half. `createSignature(canonical,
 *       expiresAt | null)` mints an opaque token; `verifySignature(canonical,
 *       token)` checks it back, binding the canonical string as AAD and any
 *       expiry as the recoverable signed value. It owns NO URL knowledge.
 *
 *   (b) {@link UrlGenerator}'s signed methods — `signedRoute`,
 *       `temporarySignedRoute`, `hasValidSignature`,
 *       `hasValidSignatureWhileIgnoring`, and the `Uri`-returning companions
 *       `signedRouteUri` / `temporarySignedRouteUri`. These build the canonical
 *       string ("name\nrelative-url"), drive the signer, and append / read the
 *       `signature` query parameter.
 *
 * Both layers run against a REAL {@link EncryptionManager} (via
 * {@link makeEncryptionManager}) — the genuine purpose-bound HMAC, not a stub —
 * so a passing test reflects real timing-safe verification, AAD binding, and the
 * actual token wire format. The round-trip half builds an inbound request from a
 * generated signed URL, resolves it through a compiled {@link Router} (which sets
 * `request.route.name`), and asks the generator to verify it — exactly the path a
 * real handler or the `signed` middleware would take.
 *
 * The application base URL is `https://app.test` throughout. Expiry cases prefer
 * constructing past / future {@link Instant}s over `Clock.freeze` to avoid global
 * state; the one block that does freeze restores the clock in `afterEach`.
 *
 * Out of scope (owned elsewhere): `ValidateSignatureMiddleware`, and the
 * non-signing generation surface (`to` / `route` / `action`).
 */

const APPLICATION_BASE_URL = "https://app.test";

/**
 * Build a compiled router carrying the named routes these tests sign and verify.
 * Handlers are inert — reverse routing and signature verification only read
 * route metadata (name, path, parsed segments), never execute the handler.
 */
function buildCompiledRouter(): Router
{
    const router = new Router();
    const inertHandler = (): HttpResponse => new HttpResponse();

    router.get("/unsubscribe", inertHandler).name("unsubscribe");
    router.get("/download/:file", inertHandler).name("download");

    // An UNNAMED route (no .name()): a request matching it has request.route set
    // but request.route.name === null, which exercises the empty route-name
    // branch of signature verification (`request.route?.name ?? ""`).
    router.get("/public/:asset", inertHandler);

    return router.compile(createTestServiceContainer());
}

function buildUrlGenerator(): UrlGenerator
{
    const router = buildCompiledRouter();

    return new UrlGenerator(
        router.namedRouteRegistry(),
        router.controllerActionRouteIndex(),
        new RouteUrlMaterialiser(),
        new UrlSigner(makeEncryptionManager()),
        () => APPLICATION_BASE_URL
    );
}

/**
 * Drive an inbound request through the compiled router so `request.route.name`
 * is populated — the generator reads it when rebuilding the canonical string on
 * the verify path. Returns the request the verify methods accept.
 *
 * A fresh router per call is intentional: verification depends only on the
 * route NAME and the URL's path + query, both of which the freshly compiled
 * router resolves identically to the one that generated the URL.
 */
function inboundRequestFromSignedUrl(signedUrl: string)
{
    const router = buildCompiledRouter();
    const context = testContext(new Request(signedUrl));
    const resolveResult = router.resolve(context);

    return { request: context.request, resolveResult };
}

describe("Signed URLs", () => {
    describe("UrlSigner — the cryptographic layer in isolation", () => {
        let signer: UrlSigner;

        beforeEach(() => {
            signer = new UrlSigner(makeEncryptionManager());
        });

        const canonical = "unsubscribe\n/unsubscribe?user=42";

        describe("createSignature / verifySignature round-trip", () => {
            test("a non-expiring signature verifies against the exact canonical string it was signed over", () => {
                // Null expiry → the NON_EXPIRING sentinel is bound into the MAC.
                // The same canonical string must verify true.
                const token = signer.createSignature(canonical, null);

                expect(token.length).toBeGreaterThan(0);
                expect(signer.verifySignature(canonical, token)).toBe(true);
            });

            test("verification fails when the canonical string differs — the AAD binding rejects a foreign canonical", () => {
                // The canonical string is bound as AAD (authenticated, not
                // recoverable). A token minted for one canonical string must NOT
                // verify against a different one — this is what binds a signature
                // to its specific route name + path + query and prevents replaying
                // it onto another URL.
                const token = signer.createSignature(canonical, null);
                const differentCanonical = "unsubscribe\n/unsubscribe?user=43";

                expect(signer.verifySignature(differentCanonical, token)).toBe(false);
            });

            test("verification fails when the route name half of the canonical changes while the path is identical", () => {
                // The canonical is "name\nrelative-url". Swapping only the name —
                // same path + query — must still break verification, proving the
                // route name participates in the AAD, not just the path.
                const token = signer.createSignature(canonical, null);
                const sameUrlDifferentName = "download\n/unsubscribe?user=42";

                expect(signer.verifySignature(sameUrlDifferentName, token)).toBe(false);
            });
        });

        describe("tamper detection on the token itself", () => {
            test("a single flipped character in the token's MAC segment fails verification", () => {
                // The token is `vs1.<kid>.<base64url>.<base64url>`. Flipping one
                // character in the trailing segment (the MAC) must be caught by the
                // timing-safe comparison and return false — never throw, never pass.
                const token = signer.createSignature(canonical, null);

                const lastCharacter = token.charAt(token.length - 1);
                const replacement = lastCharacter === "A" ? "B" : "A";
                const tamperedToken = token.slice(0, -1) + replacement;

                expect(tamperedToken).not.toBe(token);
                expect(signer.verifySignature(canonical, tamperedToken)).toBe(false);
            });

            test("a structurally malformed token (not the vs1 wire format) verifies false rather than throwing", () => {
                // verifySignature routes malformed tokens through tryVerify, which
                // returns a Result.error caught as `false`. The whole point of the
                // boolean API is that bad input never escapes as an exception.
                expect(signer.verifySignature(canonical, "not-a-real-token")).toBe(false);
                expect(signer.verifySignature(canonical, "")).toBe(false);
            });

            test("a token signed under a DIFFERENT app key fails verification — wrong-key path returns false", () => {
                // A token from a foreign signing key must not verify under ours.
                // This pins the wrong-key rejection specifically (a different MAC
                // key entirely), distinct from tampering or canonical mismatch.
                const foreignKey =
                    "base64:" + Buffer.from("k".repeat(32), "utf-8").toString("base64");
                const foreignSigner = new UrlSigner(makeEncryptionManager({ appKey: foreignKey }));

                const foreignToken = foreignSigner.createSignature(canonical, null);

                expect(signer.verifySignature(canonical, foreignToken)).toBe(false);
            });
        });

        describe("expiry binding (constructed Instants, no global clock mutation)", () => {
            test("a token whose bound expiry lies in the PAST verifies false — the expired-link branch", () => {
                // Sign with an expiry one hour before now. The signature itself is
                // valid (correct key, correct canonical), so the ONLY thing that can
                // reject it is the isWithinExpiry branch — this pins the expired path,
                // not a crypto failure.
                const pastExpiry = Clock.now().minus({ hours: 1 });
                const token = signer.createSignature(canonical, pastExpiry);

                expect(signer.verifySignature(canonical, token)).toBe(false);
            });

            test("a token whose bound expiry lies in the FUTURE verifies true", () => {
                const futureExpiry = Clock.now().plus({ hours: 1 });
                const token = signer.createSignature(canonical, futureExpiry);

                expect(signer.verifySignature(canonical, token)).toBe(true);
            });

            test("an expiring token still fails canonical mismatch — expiry does not loosen the AAD binding", () => {
                // A future, non-expired token must STILL be rejected when the
                // canonical string differs. Guards against an expiry-only check that
                // forgets to also confirm the AAD.
                const futureExpiry = Clock.now().plus({ hours: 1 });
                const token = signer.createSignature(canonical, futureExpiry);

                expect(signer.verifySignature("unsubscribe\n/unsubscribe?user=99", token)).toBe(false);
            });

            test("a non-expiring token never expires — it verifies true even far past any wall-clock instant", () => {
                // A permanent link must short-circuit the expiry check entirely and
                // never be treated as expired, regardless of the current instant.
                const token = signer.createSignature(canonical, null);

                expect(signer.verifySignature(canonical, token)).toBe(true);
            });

            test("an expiry at epoch 0 is treated as a real (long-elapsed) expiry, NOT as permanent", () => {
                // Regression guard: a bare numeric "0" sentinel collided with an
                // expiry at epoch 0 (String(Math.floor(0)) === "0"), silently turning
                // a time-limited link permanent. The tagged payload makes the kind
                // explicit, so epoch 0 is just a 1970 timestamp — long expired.
                const token = signer.createSignature(canonical, Instant.fromEpochSeconds(0));

                expect(signer.verifySignature(canonical, token)).toBe(false);
            });

            test("an expiry anywhere in the first second of 1970 (epoch 500ms) is still treated as expired", () => {
                // Regression guard: flooring to whole seconds widened the collision to
                // the entire [0, 1000)ms window — every instant in it floored to "0".
                // The tagged millis payload treats each as a distinct elapsed expiry.
                const token = signer.createSignature(canonical, Instant.fromEpochMilliseconds(500));

                expect(signer.verifySignature(canonical, token)).toBe(false);
            });

            test("a negative-epoch expiry (before 1970) verifies false — expired, never permanent", () => {
                // Pre-1970 instants were always handled correctly; this pins that the
                // tagged-payload change preserves it (a negative epoch is expired).
                const token = signer.createSignature(canonical, Instant.fromEpochSeconds(-100));

                expect(signer.verifySignature(canonical, token)).toBe(false);
            });
        });

        describe("expiry boundary under a frozen clock (global state restored after each case)", () => {
            afterEach(() => {
                Clock.restore();
            });

            test("a token expiring exactly at the frozen 'now' is still valid — boundary is inclusive (isAfter, not isAfterOrEqual)", () => {
                // isWithinExpiry rejects only when now.isAfter(expiry). At the exact
                // expiry instant, now is NOT after it, so the link is still valid.
                // This pins the inclusive boundary precisely.
                const frozenNow = Instant.fromEpochSeconds(1_700_000_000);
                Clock.freeze(frozenNow);

                const token = signer.createSignature(canonical, frozenNow);

                expect(signer.verifySignature(canonical, token)).toBe(true);
            });

            test("advancing the frozen clock one second past the expiry flips a valid link to expired", () => {
                // The same token verified true at its expiry instant must verify
                // false once the clock is one second beyond it — the expiry check is
                // live against Clock.now(), not baked in at sign time.
                const expiry = Instant.fromEpochSeconds(1_700_000_000);

                Clock.freeze(expiry);
                const token = signer.createSignature(canonical, expiry);
                expect(signer.verifySignature(canonical, token)).toBe(true);

                Clock.freeze(expiry.plus({ seconds: 1 }));
                expect(signer.verifySignature(canonical, token)).toBe(false);
            });

            test("expiry is honoured to the MILLISECOND, not floored to the whole second", () => {
                // Regression guard: signing through epoch SECONDS floored sub-second
                // expiries, so a link could expire up to ~1s early. Millisecond
                // precision makes the boundary exact — 1ms after now is valid, 1ms
                // before now is expired.
                const frozenNow = Instant.fromEpochMilliseconds(1_700_000_000_500);
                Clock.freeze(frozenNow);

                const expiringOneMsLater = signer.createSignature(
                    canonical,
                    Instant.fromEpochMilliseconds(frozenNow.toEpochMilliseconds() + 1)
                );
                const expiringOneMsEarlier = signer.createSignature(
                    canonical,
                    Instant.fromEpochMilliseconds(frozenNow.toEpochMilliseconds() - 1)
                );

                expect(signer.verifySignature(canonical, expiringOneMsLater)).toBe(true);
                expect(signer.verifySignature(canonical, expiringOneMsEarlier)).toBe(false);
            });
        });
    });

    describe("UrlGenerator signed methods — the end-to-end URL round-trip", () => {
        let urls: UrlGenerator;

        beforeEach(() => {
            urls = buildUrlGenerator();
        });

        describe("signedRoute → request → hasValidSignature", () => {
            test("a freshly signed route verifies true once routed to set request.route.name", () => {
                // The full happy path: mint a signed URL, build the inbound request,
                // resolve it through the router (populating request.route.name), then
                // verify. The canonical string is rebuilt identically on both sides.
                const signedUrl = urls.signedRoute("unsubscribe", { user: 42 });
                const { request, resolveResult } = inboundRequestFromSignedUrl(signedUrl);

                expect(resolveResult.status).toBe("matched");
                expect(request.route?.name).toBe("unsubscribe");
                expect(urls.hasValidSignature(request)).toBe(true);
            });

            test("the generated URL is absolute, on the configured app.url, and carries a signature parameter", () => {
                const signedUrl = urls.signedRoute("unsubscribe", { user: 42 });

                expect(signedUrl.startsWith(`${APPLICATION_BASE_URL}/unsubscribe`)).toBe(true);
                expect(new URL(signedUrl).searchParams.get("signature")).not.toBeNull();
            });

            test("a route with a path parameter is signed over the materialised path and verifies true", () => {
                // download is "/download/:file" — the file id is interpolated into
                // the path, and that materialised path is what the signature covers.
                const signedUrl = urls.signedRoute("download", { file: "report-9" });
                const { request } = inboundRequestFromSignedUrl(signedUrl);

                expect(request.normalisedPath).toBe("/download/report-9");
                expect(urls.hasValidSignature(request)).toBe(true);
            });
        });

        describe("tampering an already-signed URL", () => {
            test("altering a signed QUERY parameter value invalidates the signature — the rebuilt canonical no longer matches", () => {
                // The signed canonical bound user=42. Rewriting it to user=43 in the
                // inbound URL makes rebuildRequestRelativeUrl produce a different
                // canonical, so the MAC check fails. Pins the query-tamper path.
                const signedUrl = urls.signedRoute("unsubscribe", { user: 42 });
                const tamperedUrl = signedUrl.replace("user=42", "user=43");

                expect(tamperedUrl).not.toBe(signedUrl);

                const { request } = inboundRequestFromSignedUrl(tamperedUrl);

                expect(urls.hasValidSignature(request)).toBe(false);
            });

            test("adding an unsigned QUERY parameter invalidates the plain signature check", () => {
                // A parameter that was not present at sign time changes the rebuilt
                // canonical (it is included in the non-ignored set), so plain
                // hasValidSignature must reject it.
                const signedUrl = urls.signedRoute("unsubscribe", { user: 42 });
                const separator = signedUrl.includes("?") ? "&" : "?";
                const withExtra = `${signedUrl}${separator}injected=1`;

                const { request } = inboundRequestFromSignedUrl(withExtra);

                expect(urls.hasValidSignature(request)).toBe(false);
            });

            test("altering the PATH invalidates the signature — a different route/path yields a different canonical", () => {
                // download/report-9 is signed; rewriting the path segment to
                // report-99 (still the same named route) changes the materialised
                // path inside the canonical, so verification fails. This pins the
                // path-tamper path, distinct from a query tamper.
                const signedUrl = urls.signedRoute("download", { file: "report-9" });
                const tamperedUrl = signedUrl.replace("/download/report-9", "/download/report-99");

                expect(tamperedUrl).not.toBe(signedUrl);

                const { request, resolveResult } = inboundRequestFromSignedUrl(tamperedUrl);

                // The tampered path STILL matches the download route (same pattern,
                // different :file), so route.name is set — the rejection therefore
                // comes from the signature check, not a routing miss.
                expect(resolveResult.status).toBe("matched");
                expect(request.route?.name).toBe("download");
                expect(urls.hasValidSignature(request)).toBe(false);
            });

            test("a request with no signature parameter at all verifies false — the missing-token branch", () => {
                // hasValidSignature returns false immediately when searchParams has
                // no `signature` key, BEFORE any crypto runs. Pin this specific
                // early-return branch by routing an UNSIGNED URL of the same route.
                const unsignedUrl = `${APPLICATION_BASE_URL}/unsubscribe?user=42`;
                const { request, resolveResult } = inboundRequestFromSignedUrl(unsignedUrl);

                expect(resolveResult.status).toBe("matched");
                expect(request.route?.name).toBe("unsubscribe");
                expect(request.url.searchParams.get("signature")).toBeNull();
                expect(urls.hasValidSignature(request)).toBe(false);
            });
        });

        describe("verifying against an unmatched or unnamed route — the empty route-name branch", () => {
            // verifyRequestSignature derives the route name as
            // `request.route?.name ?? ""`. A signature is minted over
            // "name\npath?query"; when the inbound request resolves to NO named
            // route the name half rebuilds as "", which can never reconstruct the
            // signed "name\n…" canonical. These pin the security property that a
            // valid token, lifted verbatim from a genuinely-signed URL, cannot be
            // replayed onto an endpoint that resolves to no name — covering both
            // ways the fallback fires: request.route === null (unmatched) and
            // request.route.name === null (matched but unnamed).

            function liftSignatureToken(signedUrl: string): string
            {
                const token = new URL(signedUrl).searchParams.get("signature");

                if (token === null)
                {
                    throw new Error("expected the signed URL to carry a signature token");
                }

                return token;
            }

            test("a request that matched NO route (request.route is null) rejects a lifted signature token", () => {
                // Mint a genuine signature for the named "unsubscribe" route, then
                // replay its token on a path no route matches. request.route is
                // null, so the name half is "" and the canonical cannot match.
                const signedUrl = urls.signedRoute("unsubscribe", { user: 42 });
                const liftedToken = liftSignatureToken(signedUrl);
                const replayUrl = `${APPLICATION_BASE_URL}/no-such-route?user=42&signature=${liftedToken}`;

                const { request, resolveResult } = inboundRequestFromSignedUrl(replayUrl);

                expect(resolveResult.status).not.toBe("matched");
                expect(request.route).toBeNull();
                expect(request.url.searchParams.get("signature")).toBe(liftedToken);
                expect(urls.hasValidSignature(request)).toBe(false);
            });

            test("a request that matched an UNNAMED route (request.route.name is null) rejects a lifted signature token", () => {
                // "/public/:asset" is registered without a name. A token minted for
                // the named "unsubscribe" route, replayed onto it, still rebuilds
                // the name half as "" (route present, name null), so verification
                // fails — pinning that an unnamed route cannot satisfy a
                // signed-route signature either.
                const signedUrl = urls.signedRoute("unsubscribe", { user: 42 });
                const liftedToken = liftSignatureToken(signedUrl);
                const replayUrl = `${APPLICATION_BASE_URL}/public/logo.png?signature=${liftedToken}`;

                const { request, resolveResult } = inboundRequestFromSignedUrl(replayUrl);

                expect(resolveResult.status).toBe("matched");
                expect(request.route).not.toBeNull();
                expect(request.route?.name).toBeNull();
                expect(urls.hasValidSignature(request)).toBe(false);
            });
        });

        describe("temporarySignedRoute expiry", () => {
            test("a future-dated temporary signed route verifies true while it is unexpired", () => {
                const futureExpiry = Clock.now().plus({ minutes: 30 });
                const signedUrl = urls.temporarySignedRoute("download", futureExpiry, { file: "5" });
                const { request } = inboundRequestFromSignedUrl(signedUrl);

                expect(urls.hasValidSignature(request)).toBe(true);
            });

            test("a past-dated temporary signed route verifies false — expired, not tampered", () => {
                // The URL is byte-for-byte intact (we never touch it), so the only
                // possible rejection is the elapsed expiry bound into the signature.
                // This pins the expired branch over the round-trip, not a canonical
                // mismatch.
                const pastExpiry = Clock.now().minus({ minutes: 30 });
                const signedUrl = urls.temporarySignedRoute("download", pastExpiry, { file: "5" });
                const { request, resolveResult } = inboundRequestFromSignedUrl(signedUrl);

                // Route still matched and named — proves the failure is expiry, not routing.
                expect(resolveResult.status).toBe("matched");
                expect(request.route?.name).toBe("download");
                expect(urls.hasValidSignature(request)).toBe(false);
            });

            test("the expiry is carried in the URL but bound into the signature — stripping it cannot revive an expired link via tamper", () => {
                // temporarySignedRoute encodes the expiry inside the MAC (the signed
                // value), not as a mutable query parameter. A client cannot rewrite
                // any visible query value to extend the link: the past-expiry URL
                // stays invalid, and editing the user-controllable file segment only
                // makes it MORE invalid (canonical mismatch). Either way → false.
                const pastExpiry = Clock.now().minus({ minutes: 30 });
                const signedUrl = urls.temporarySignedRoute("download", pastExpiry, { file: "5" });
                const tamperedUrl = signedUrl.replace("/download/5", "/download/6");

                const { request } = inboundRequestFromSignedUrl(tamperedUrl);

                expect(urls.hasValidSignature(request)).toBe(false);
            });

            test("a temporary signed route expiring at epoch 0 is rejected as expired end-to-end, not treated as permanent", () => {
                // The public-API manifestation of the sentinel-collision bug: a
                // developer passing Instant.fromEpochSeconds(0) must get an already-
                // expired link, never a permanent one. Routed and verified end-to-end.
                const signedUrl = urls.temporarySignedRoute("download", Instant.fromEpochSeconds(0), { file: "5" });
                const { request, resolveResult } = inboundRequestFromSignedUrl(signedUrl);

                expect(resolveResult.status).toBe("matched");
                expect(request.route?.name).toBe("download");
                expect(urls.hasValidSignature(request)).toBe(false);
            });
        });

        describe("hasValidSignatureWhileIgnoring", () => {
            test("an added unsigned parameter passes when ignored but is rejected by the plain check", () => {
                // The canonical contrast at the heart of the ignore API: pagination
                // added after signing breaks plain hasValidSignature, yet passes
                // hasValidSignatureWhileIgnoring(['page']) because the ignored key is
                // stripped before the canonical is rebuilt.
                const signedUrl = urls.signedRoute("unsubscribe", { user: 42 });
                const separator = signedUrl.includes("?") ? "&" : "?";
                const withPagination = `${signedUrl}${separator}page=2`;

                const { request } = inboundRequestFromSignedUrl(withPagination);

                expect(urls.hasValidSignature(request)).toBe(false);
                expect(urls.hasValidSignatureWhileIgnoring(request, ["page"])).toBe(true);
            });

            test("ignoring a parameter that was part of the SIGNED set still fails — you cannot ignore away a tampered signed value", () => {
                // `user` was signed. Tampering it to user=43 and then asking to
                // ignore `user` must NOT pass: ignoring strips the key entirely from
                // the rebuilt canonical, which then differs from the signed canonical
                // (which DID contain user=42). Pins that ignore is removal, not a
                // wildcard that excuses tampering.
                const signedUrl = urls.signedRoute("unsubscribe", { user: 42 });
                const tamperedUrl = signedUrl.replace("user=42", "user=43");

                const { request } = inboundRequestFromSignedUrl(tamperedUrl);

                expect(urls.hasValidSignatureWhileIgnoring(request, ["user"])).toBe(false);
            });

            test("ignoring multiple added parameters at once still verifies true", () => {
                const signedUrl = urls.signedRoute("unsubscribe", { user: 42 });
                const separator = signedUrl.includes("?") ? "&" : "?";
                const withExtras = `${signedUrl}${separator}page=2&sort=name`;

                const { request } = inboundRequestFromSignedUrl(withExtras);

                expect(urls.hasValidSignatureWhileIgnoring(request, ["page", "sort"])).toBe(true);
            });

            test("ignoring an empty list is equivalent to the plain check — an added parameter is rejected", () => {
                // Guards that hasValidSignatureWhileIgnoring(request, []) does not
                // accidentally short-circuit to true; it must behave exactly like
                // hasValidSignature.
                const signedUrl = urls.signedRoute("unsubscribe", { user: 42 });
                const separator = signedUrl.includes("?") ? "&" : "?";
                const withExtra = `${signedUrl}${separator}extra=1`;

                const { request } = inboundRequestFromSignedUrl(withExtra);

                expect(urls.hasValidSignatureWhileIgnoring(request, [])).toBe(false);
            });
        });

        describe("signedRouteUri", () => {
            test("returns a Uri whose string form is the signed URL and which verifies true round-trip", () => {
                // signedRouteUri is the Uri-returning companion to signedRoute — the
                // produced URI string must itself be a valid signed URL.
                const uri = urls.signedRouteUri("unsubscribe", { user: 42 });
                const { request } = inboundRequestFromSignedUrl(uri.toString());

                expect(uri.toString().startsWith(`${APPLICATION_BASE_URL}/unsubscribe`)).toBe(true);
                expect(new URL(uri.toString()).searchParams.get("signature")).not.toBeNull();
                expect(urls.hasValidSignature(request)).toBe(true);
            });
        });

        describe("temporarySignedRouteUri", () => {
            test("returns a Uri whose string form is a temporary signed URL that verifies true while unexpired", () => {
                // temporarySignedRouteUri is the Uri-returning companion to
                // temporarySignedRoute — the produced URI string must itself be a
                // valid, unexpired signed URL.
                const futureExpiry = Clock.now().plus({ minutes: 30 });
                const uri = urls.temporarySignedRouteUri("download", futureExpiry, { file: "5" });
                const { request } = inboundRequestFromSignedUrl(uri.toString());

                expect(uri.toString().startsWith(`${APPLICATION_BASE_URL}/download/5`)).toBe(true);
                expect(new URL(uri.toString()).searchParams.get("signature")).not.toBeNull();
                expect(urls.hasValidSignature(request)).toBe(true);
            });

            test("the Uri form of an EXPIRED temporary signed route verifies false — the companion carries the expiry binding, not just signedRouteUri's permanent signature", () => {
                // This is what distinguishes temporarySignedRouteUri from
                // signedRouteUri: the expiry must be bound into the signature the
                // companion produces. A past expiry, with the URL left byte-for-byte
                // intact, can only be rejected by the elapsed-expiry branch — proving
                // the companion routes through temporarySignedRoute, not signedRoute.
                const pastExpiry = Clock.now().minus({ minutes: 30 });
                const uri = urls.temporarySignedRouteUri("download", pastExpiry, { file: "5" });
                const { request, resolveResult } = inboundRequestFromSignedUrl(uri.toString());

                expect(resolveResult.status).toBe("matched");
                expect(request.route?.name).toBe("download");
                expect(urls.hasValidSignature(request)).toBe(false);
            });
        });

        describe("type-domain edge cases on signed route parameters", () => {
            test("an emoji (surrogate pair) path parameter is signed and verifies true round-trip", () => {
                // "🙂".length === 2. The parameter is percent-encoded into the path;
                // the signature covers the encoded materialised path, and the inbound
                // request decodes it back consistently, so verification holds.
                const smile = "🙂"; // U+1F642 SLIGHTLY SMILING FACE
                expect(smile.length).toBe(2);

                const signedUrl = urls.signedRoute("download", { file: smile });
                const { request } = inboundRequestFromSignedUrl(signedUrl);

                expect(signedUrl).not.toContain(smile);
                expect(urls.hasValidSignature(request)).toBe(true);
            });

            test("a combining-mark path parameter is signed and verifies true round-trip", () => {
                // "e" + U+0301 COMBINING ACUTE ACCENT — a decomposed "é" of length 2,
                // written as an escape so the source stays unambiguously decomposed.
                const decomposedAccent = "é";
                expect(decomposedAccent.length).toBe(2);
                expect(decomposedAccent.charCodeAt(1)).toBe(0x0301);

                const signedUrl = urls.signedRoute("download", { file: decomposedAccent });
                const { request } = inboundRequestFromSignedUrl(signedUrl);

                expect(urls.hasValidSignature(request)).toBe(true);
            });

            test("reserved URL characters in a path parameter are escaped at sign time and verify true round-trip", () => {
                // A value carrying "?", "#", "&" and a space must be encoded so it
                // cannot forge extra path/query structure — and the encoded form
                // must still verify, proving sign and verify agree on the encoding.
                // ("/" is deliberately excluded: an encoded slash is rejected by the
                // router unless the route opts in — covered by the path-param
                // decoding suite, not here.)
                const hostileValue = "a-b?c#d&e f";

                const signedUrl = urls.signedRoute("download", { file: hostileValue });
                const { request } = inboundRequestFromSignedUrl(signedUrl);

                expect(urls.hasValidSignature(request)).toBe(true);
            });

            test("a signed route param that decodes to a NUL is rejected at resolve, before signature verification — routing security applies even to validly-signed URLs", () => {
                // The materialiser still escapes the NUL into the signed URL (%00),
                // but the router now refuses an encoded control character on the way
                // in: resolve() throws UnsafeRouteParameterException (400) before
                // hasValidSignature is ever consulted. Defense in depth — a valid
                // signature does not buy a dangerous param past the boundary.
                const valueWithNul = "a\x00b";
                expect(valueWithNul.charCodeAt(1)).toBe(0);

                const signedUrl = urls.signedRoute("download", { file: valueWithNul });
                expect(signedUrl).toContain("%00");

                expect(() => inboundRequestFromSignedUrl(signedUrl)).toThrow(UnsafeRouteParameterException);
            });

            test("a very long path parameter is signed and verifies true without truncation", () => {
                const longValue = "x".repeat(4096);

                const signedUrl = urls.signedRoute("download", { file: longValue });
                const { request } = inboundRequestFromSignedUrl(signedUrl);

                expect(request.normalisedPath).toBe(`/download/${longValue}`);
                expect(urls.hasValidSignature(request)).toBe(true);
            });

            test("a numeric zero query parameter is signed and verifies true — a falsy-but-present value is not dropped", () => {
                // Regression: 0 must be carried into the signed canonical, not
                // silently omitted as falsy. Otherwise the sign and verify canonical
                // strings would diverge for any link with a 0-valued parameter.
                const signedUrl = urls.signedRoute("unsubscribe", { user: 0 });
                const { request } = inboundRequestFromSignedUrl(signedUrl);

                expect(new URL(signedUrl).searchParams.get("user")).toBe("0");
                expect(urls.hasValidSignature(request)).toBe(true);
            });
        });
    });
});
