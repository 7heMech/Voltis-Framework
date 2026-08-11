import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test, beforeEach } from "bun:test";
import { ValidateSignatureMiddleware } from "@voltis/modules/Http/Middleware/ValidateSignatureMiddleware";
import { InvalidSignatureException } from "@voltis/modules/Http/Exceptions/InvalidSignatureException";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { Context } from "@voltis/modules/Http/Context";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { RouteUrlMaterialiser } from "@voltis/modules/Http/Routing/RouteUrlMaterialiser";
import { UrlSigner } from "@voltis/modules/Http/Url/UrlSigner";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * Integration tests for {@link ValidateSignatureMiddleware} — the route guard
 * mounted on signed routes that rejects any request whose `signature` query
 * parameter is missing, tampered, or otherwise fails verification, throwing a
 * 403 {@link InvalidSignatureException} BEFORE the handler runs.
 *
 * The middleware is a thin two-branch guard over a single collaborator:
 *
 *     if (urlGenerator.hasValidSignature(request) === false) throw 403;
 *     return next();
 *
 * So these tests exercise the genuine wiring — a REAL {@link UrlGenerator}
 * (backed by a compiled {@link Router} carrying a signed named route, and the
 * same `UrlSigner` + `makeEncryptionManager()` construction the sibling Url and
 * Redirector suites use). Requests are minted by signing a route through the
 * SAME generator, then routed through `router.resolve(context)` so that
 * `request.route.name` is populated — the canonical signing string the
 * generator verifies against is `<route name>\n<relative path + query>`, so a
 * request whose matched-route name is unset would never verify, regardless of
 * the signature.
 *
 * What this file pins is purely the MIDDLEWARE's contribution: which BRANCH it
 * takes (throw vs `next()`), the exact exception it raises, and its
 * constructor guard. The full tamper / expiry / ignored-parameter MATRIX of
 * signature verification belongs to the `UrlSigner` / `UrlGenerator` suites —
 * here a single valid case plus a couple of representative invalid cases are
 * enough to prove the guard's two branches and the exception it produces.
 *
 * The application base URL is `http://app.test` throughout, so a signed URL is
 * minted as an absolute `http://app.test<path>?...&signature=<token>` and used
 * verbatim as the request URL — the relative path + query (minus the signature)
 * is what the generator rebuilds and verifies.
 */

const APPLICATION_BASE_URL = "http://app.test";
const SIGNED_ROUTE_NAME = "unsubscribe";

/**
 * Build a compiled router carrying the signed named route the guard tests
 * drive. The handler is inert — the middleware never reaches it on the reject
 * path, and on the accept path the recording `next()` (not the handler) stands
 * in for the rest of the chain.
 */
function buildCompiledRouter(): Router
{
    const router = new Router();
    const inertHandler = (): HttpResponse => new HttpResponse();

    router.get("/unsubscribe/:user", inertHandler).name(SIGNED_ROUTE_NAME);

    return router.compile(createTestServiceContainer());
}

function buildUrlGenerator(router: Router): UrlGenerator
{
    return new UrlGenerator(
        router.namedRouteRegistry(),
        router.controllerActionRouteIndex(),
        new RouteUrlMaterialiser(),
        new UrlSigner(makeEncryptionManager()),
        () => APPLICATION_BASE_URL
    );
}

/**
 * Build a Context for `requestUrl` and resolve it against `router` so that
 * `context.request.route.name` is set — the precondition the generator's
 * canonical-string verification depends on. Throws loud if the URL doesn't
 * match the fixture route, so a misconfigured test fails as a test bug rather
 * than masquerading as a signature rejection.
 */
function resolvedContextFor(router: Router, requestUrl: string): Context
{
    const context = testContext(new Request(requestUrl));
    const resolveResult = router.resolve(context);

    if (resolveResult.status !== "matched")
    {
        throw new Error(
            `Fixture request '${requestUrl}' did not match the signed route — test is misconfigured.`
        );
    }

    return context;
}

/**
 * A recording `next()` — captures that the inner chain was reached and returns
 * the supplied response, so a test can assert both invocation and the
 * pass-through return value.
 */
function recordingNext(response: HttpResponse): { next: MiddlewareNext; wasCalled: () => boolean }
{
    let called = false;

    const next: MiddlewareNext = async (): Promise<HttpResponse> => {
        called = true;
        return response;
    };

    return { next: next, wasCalled: () => called };
}

/**
 * Flip the final character of a signed URL's `signature` token so the HMAC no
 * longer matches, while keeping the URL otherwise well-formed. Chooses a
 * replacement guaranteed to differ from the original character.
 */
function mutateLastSignatureCharacter(signedUrl: string): string
{
    const lastCharacter = signedUrl.slice(-1);
    const replacement = lastCharacter === "A" ? "B" : "A";

    return `${signedUrl.slice(0, -1)}${replacement}`;
}

describe("ValidateSignatureMiddleware", () => {
    let router: Router;
    let urlGenerator: UrlGenerator;
    let middleware: ValidateSignatureMiddleware;

    beforeEach(() => {
        router = buildCompiledRouter();
        urlGenerator = buildUrlGenerator(router);
        middleware = new ValidateSignatureMiddleware(urlGenerator);
    });

    describe("constructor guard", () => {
        test("throws a clear Error when constructed without a UrlGenerator — the wiring contract must fail loud", () => {
            // The parameter is required, so a zero-argument `new` is a compile
            // error at typed construction sites — the @ts-expect-error below IS
            // the pin for that half of the contract. The runtime guard behind it
            // is defence in depth: erased construction paths (plain JavaScript
            // callers, a mis-wired factory) sit outside what the type system can
            // police, so a missing dependency must still surface immediately
            // rather than produce a middleware that silently can't verify
            // anything. Pin the message so this is the missing-dependency
            // branch, not some other throw.
            expect(() =>
            {
                // @ts-expect-error — deliberately omitting the required UrlGenerator to prove the runtime guard.
                new ValidateSignatureMiddleware();
            }).toThrow(
                "ValidateSignatureMiddleware requires a UrlGenerator"
            );
        });

        test("the missing-dependency guard throws a plain Error, not an InvalidSignatureException", () => {
            // A construction-time wiring failure is categorically different from a
            // request-time 403: it must NOT masquerade as an HTTP signature
            // rejection. This keeps the two failure paths distinguishable.
            try
            {
                // @ts-expect-error — deliberately omitting the required UrlGenerator to reach the guard's throw.
                new ValidateSignatureMiddleware();
                throw new Error("unreachable — constructor should have thrown for a missing UrlGenerator");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(Error);
                expect(error).not.toBeInstanceOf(InvalidSignatureException);
                expect((error as Error).message).toContain("UrlGenerator");
            }
        });

        test("accepts a real UrlGenerator and constructs a usable middleware instance", () => {
            // The happy construction path — the sibling reject/accept tests rely on
            // this, but pinning it directly keeps the guard's success branch covered.
            const constructed = new ValidateSignatureMiddleware(urlGenerator);

            expect(constructed).toBeInstanceOf(ValidateSignatureMiddleware);
        });
    });

    describe("handle() — a request carrying a VALID signature", () => {
        test("calls next() and returns its response unchanged — the valid-signature branch passes through", async () => {
            // Mint a signed URL through the SAME generator, route it so the matched
            // route name is set, then drive the guard. A valid signature must take
            // the `return next()` branch, never the throw branch.
            const signedUrl = urlGenerator.signedRoute(SIGNED_ROUTE_NAME, { user: 1 });
            const context = resolvedContextFor(router, signedUrl);

            // Sanity: the generator itself agrees the signature is valid, so a
            // failure below is the middleware's branch, not a bad fixture.
            expect(urlGenerator.hasValidSignature(context.request)).toBe(true);

            const downstreamResponse = new HttpResponse();
            const { next, wasCalled } = recordingNext(downstreamResponse);

            const result = await middleware.handle(context, next);

            expect(wasCalled()).toBe(true);
            expect(result).toBe(downstreamResponse);
        });

        test("a valid signature on a route parameter containing an emoji (surrogate pair) still passes through", async () => {
            // "🙂".length === 2 (U+1F642 surrogate pair). The generator percent-
            // encodes it into the path on the sign side and rebuilds the identical
            // canonical string on the verify side, so the round-trip must hold and
            // the guard must call next().
            const smile = "🙂";
            expect(smile.length).toBe(2);

            const signedUrl = urlGenerator.signedRoute(SIGNED_ROUTE_NAME, { user: smile });
            const context = resolvedContextFor(router, signedUrl);

            expect(urlGenerator.hasValidSignature(context.request)).toBe(true);

            const downstreamResponse = new HttpResponse();
            const { next, wasCalled } = recordingNext(downstreamResponse);

            const result = await middleware.handle(context, next);

            expect(wasCalled()).toBe(true);
            expect(result).toBe(downstreamResponse);
        });
    });

    describe("handle() — a request with a MISSING signature", () => {
        test("throws InvalidSignatureException (403 'invalid_signature') and never calls next()", async () => {
            // No `signature` query parameter at all. The guard must take the throw
            // branch BEFORE the handler — pin the SPECIFIC exception, its 403 status,
            // and its 'invalid_signature' code so this is the signature-rejection
            // path, not some unrelated throw.
            const unsignedUrl = `${APPLICATION_BASE_URL}/unsubscribe/1`;
            const context = resolvedContextFor(router, unsignedUrl);

            expect(urlGenerator.hasValidSignature(context.request)).toBe(false);

            const downstreamResponse = new HttpResponse();
            const { next, wasCalled } = recordingNext(downstreamResponse);

            let captured: unknown;

            try
            {
                await middleware.handle(context, next);
                throw new Error("unreachable — handle() should have thrown InvalidSignatureException");
            }
            catch (error)
            {
                captured = error;
            }

            expect(captured).toBeInstanceOf(InvalidSignatureException);
            expect((captured as InvalidSignatureException).statusCode).toBe(HttpStatus.FORBIDDEN);
            expect((captured as InvalidSignatureException).statusCode).toBe(403);
            expect((captured as InvalidSignatureException).code).toBe("invalid_signature");

            // The throw must happen on the reject branch, before the inner chain runs.
            expect(wasCalled()).toBe(false);
        });
    });

    describe("handle() — a request with a TAMPERED signature", () => {
        test("throws InvalidSignatureException and never calls next() when the signature token is altered", async () => {
            // Start from a genuinely valid signed URL, then corrupt the LAST
            // character of the token so the HMAC no longer matches. Verification
            // must fail and the guard must take the throw branch.
            const signedUrl = urlGenerator.signedRoute(SIGNED_ROUTE_NAME, { user: 1 });
            const tamperedUrl = mutateLastSignatureCharacter(signedUrl);

            // The mutation must actually have changed the URL — otherwise we'd be
            // re-testing the valid case by accident.
            expect(tamperedUrl).not.toBe(signedUrl);

            const context = resolvedContextFor(router, tamperedUrl);

            expect(urlGenerator.hasValidSignature(context.request)).toBe(false);

            const downstreamResponse = new HttpResponse();
            const { next, wasCalled } = recordingNext(downstreamResponse);

            let captured: unknown;

            try
            {
                await middleware.handle(context, next);
                throw new Error("unreachable — handle() should have thrown InvalidSignatureException");
            }
            catch (error)
            {
                captured = error;
            }

            expect(captured).toBeInstanceOf(InvalidSignatureException);
            expect((captured as InvalidSignatureException).code).toBe("invalid_signature");
            expect(wasCalled()).toBe(false);
        });

        test("throws InvalidSignatureException when a route PARAMETER is tampered with after signing", async () => {
            // The signature binds the route's name + path + query. Swap the path
            // parameter (the signed value was user=1; the request claims user=2)
            // while keeping the original token. The rebuilt canonical string no
            // longer matches, so verification fails and the guard rejects. This is
            // the path-tamper branch, distinct from a corrupted token.
            const signedUrl = urlGenerator.signedRoute(SIGNED_ROUTE_NAME, { user: 1 });
            const tamperedUrl = signedUrl.replace("/unsubscribe/1", "/unsubscribe/2");

            expect(tamperedUrl).not.toBe(signedUrl);
            expect(tamperedUrl).toContain("/unsubscribe/2");

            const context = resolvedContextFor(router, tamperedUrl);

            expect(urlGenerator.hasValidSignature(context.request)).toBe(false);

            const downstreamResponse = new HttpResponse();
            const { next, wasCalled } = recordingNext(downstreamResponse);

            let captured: unknown;

            try
            {
                await middleware.handle(context, next);
                throw new Error("unreachable — handle() should have thrown InvalidSignatureException");
            }
            catch (error)
            {
                captured = error;
            }

            expect(captured).toBeInstanceOf(InvalidSignatureException);
            expect((captured as InvalidSignatureException).code).toBe("invalid_signature");
            expect(wasCalled()).toBe(false);
        });
    });

    describe("InvalidSignatureException shape", () => {
        test("carries the framework's static displayName for minification-safe diagnostics", () => {
            // displayName is the minification-safe identifier read by
            // readConstructorName — it must survive even when the class name is
            // mangled, so it is asserted directly rather than via constructor.name.
            expect(InvalidSignatureException.displayName).toBe("InvalidSignatureException");
        });

        test("a default-constructed instance sets name, 403 status, code, and a human-readable message", () => {
            const exception = new InvalidSignatureException();

            expect(exception.name).toBe("InvalidSignatureException");
            expect(exception.statusCode).toBe(HttpStatus.FORBIDDEN);
            expect(exception.statusCode).toBe(403);
            expect(exception.code).toBe("invalid_signature");
            expect(exception.message).toBe("The URL signature is missing, invalid, or has expired.");
        });

        test("is an HttpException and an Error, so prototype-chain handler dispatch and generic catches both reach it", () => {
            // The exception participates in the framework's exception-handler
            // dispatch (which walks the prototype chain) and in any `instanceof
            // Error` catch-all — both ancestors must hold.
            const exception = new InvalidSignatureException();

            expect(exception).toBeInstanceOf(InvalidSignatureException);
            expect(exception).toBeInstanceOf(HttpException);
            expect(exception).toBeInstanceOf(Error);
        });

        test("accepts a custom message override while preserving its 403 status and code", () => {
            // Userland may surface a friendlier "this link has expired" message; the
            // HTTP-boundary status and code must not change with the message.
            const exception = new InvalidSignatureException("This download link has expired.");

            expect(exception.message).toBe("This download link has expired.");
            expect(exception.statusCode).toBe(HttpStatus.FORBIDDEN);
            expect(exception.code).toBe("invalid_signature");
        });

        test("preserves a supplied cause for error chaining without altering its status or code", () => {
            const underlying = new Error("HMAC mismatch");
            const exception = new InvalidSignatureException(undefined, { cause: underlying });

            expect(exception.cause).toBe(underlying);
            expect(exception.statusCode).toBe(HttpStatus.FORBIDDEN);
            expect(exception.code).toBe("invalid_signature");
        });
    });
});
