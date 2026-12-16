import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ExceptionHandlerMapping } from "#voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { HttpKernel } from "#voltis/modules/Http/HttpKernel";
import { ForwardedHeaderResolver } from "#voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import type { CookieManager } from "#voltis/modules/Http/Cookies/CookieManager";
import type { CorsRequestProcessor } from "#voltis/modules/Http/Cors/CorsRequestProcessor";
import type { InputTransformGlobalRegistry } from "#voltis/modules/Http/Inputs/Transforms/InputTransformGlobalRegistry";
import type { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { ErrorViewMap } from "#voltis/modules/Http/ExceptionHandling/ErrorViewMap";
import type { PublicFileIndex } from "#voltis/modules/Http/PublicFiles/PublicFileIndex";
import type { UrlGenerator } from "#voltis/modules/Http/Url/UrlGenerator";
import type { RequestIdPolicy } from "#voltis/modules/Http/RequestId/RequestIdPolicy";
import type { ViewRenderer } from "#voltis/modules/View/Rendering/ViewRenderer";
import type { Router } from "#voltis/modules/Http/Routing/Router";
import type { SecurityHeaderStamper } from "#voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import type { RequestSessionBinding } from "#voltis/modules/Http/Session/Contracts/RequestSessionBinding";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

export type TestHttpKernelOverrides = {
    readonly exceptionHandlers?: readonly ExceptionHandlerMapping[];
    readonly serviceContainer?: ServiceContainer;
    // The global `http.maxBodySize` for body-limit tests. Omitted/null
    // (the default) disables the framework cap, matching a headless boot.
    readonly globalMaxBodySize?: number | null;
    // A configured security-header stamper (e.g. one with CSP enabled).
    // Omitted (the default) leaves the kernel's own default-policy fallback
    // in place, so tests see the same secure defaults production stamps.
    readonly securityHeaderStamper?: SecurityHeaderStamper;
    // A cookie manager whose flush behaviour the test controls (e.g. one
    // that throws on an oversized cookie, driving the finalisation failure
    // path). Omitted (the default) leaves the kernel's plaintext fallback.
    readonly cookieManager?: CookieManager;
    // The global input transforms, as a kernel definition's `inputTransforms`
    // field collects them. Omitted (the default) leaves the kernel with none.
    readonly inputTransformGlobalRegistry?: InputTransformGlobalRegistry;
    // The session system the kernel finalises each request's session
    // through. A test that gives it here gives the same one to its request
    // contexts (`testContext(request, { sessionBinding })`). Omitted (the
    // default), the kernel serves requests without sessions.
    readonly sessionBinding?: RequestSessionBinding;
    // The public files the kernel serves ahead of routing, already built by
    // the test. Omitted (the default), the kernel serves no public file.
    readonly publicFileIndex?: PublicFileIndex;
    // What the kernel's default exception handler renders HTML error pages
    // with: the views mapped to error statuses, the renderer they render
    // through, and what their link helpers build URLs with. Omitted (the
    // default), every HTML error page is the built-in one.
    readonly errorViews?: ErrorViewMap;
    readonly viewRenderer?: ViewRenderer;
    readonly urlGenerator?: UrlGenerator;
    // Where a request's id is shown to the client. Omitted (the default),
    // the kernel uses the standard policy: a request that has an id has
    // it sent as the response header and shown on error responses.
    readonly requestIdPolicy?: RequestIdPolicy;
};

export function createTestHttpKernel(
    router: Router,
    middlewareGlobalRegistry: MiddlewareGlobalRegistry,
    corsRequestProcessor: CorsRequestProcessor | null = null,
    overrides: TestHttpKernelOverrides = {}
): HttpKernel
{
    // HttpKernel.handle calls log() in its error path. Ensure a default logger
    // is bootstrapped so unit tests that exercise that path do not fail with
    // "log() was called before bootstrap". Production code reaches the same
    // logger via Application's constructor (Phase 1).
    ensureTestLoggerBootstrapped();

    return new HttpKernel({
        router: router,
        middlewareGlobalRegistry: middlewareGlobalRegistry,
        corsRequestProcessor: corsRequestProcessor,
        serviceContainer: overrides.serviceContainer ?? createTestServiceContainer(),
        trustedProxyResolver: ForwardedHeaderResolver.disabled(),
        exceptionHandlers: overrides.exceptionHandlers ?? [],
        globalMaxBodySize: overrides.globalMaxBodySize ?? null,
        // Spread rather than passed directly: under exactOptionalPropertyTypes
        // an explicit `undefined` is not assignable to the optional option, and
        // omission is what lets the kernel's default-policy fallback apply.
        ...(overrides.securityHeaderStamper !== undefined
            ? { securityHeaderStamper: overrides.securityHeaderStamper }
            : {}),
        ...(overrides.cookieManager !== undefined
            ? { cookieManager: overrides.cookieManager }
            : {}),
        ...(overrides.inputTransformGlobalRegistry !== undefined
            ? { inputTransformGlobalRegistry: overrides.inputTransformGlobalRegistry }
            : {}),
        ...(overrides.sessionBinding !== undefined
            ? { sessionBinding: overrides.sessionBinding }
            : {}),
        ...(overrides.publicFileIndex !== undefined
            ? { publicFileIndex: overrides.publicFileIndex }
            : {}),
        ...(overrides.errorViews !== undefined
            ? { errorViews: overrides.errorViews }
            : {}),
        ...(overrides.viewRenderer !== undefined
            ? { viewRenderer: overrides.viewRenderer }
            : {}),
        ...(overrides.urlGenerator !== undefined
            ? { urlGenerator: overrides.urlGenerator }
            : {}),
        ...(overrides.requestIdPolicy !== undefined
            ? { requestIdPolicy: overrides.requestIdPolicy }
            : {}),
    });
}
