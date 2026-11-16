import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ExceptionHandlerMapping } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { HttpKernel } from "@voltis/modules/Http/HttpKernel";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import type { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import type { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import type { InputTransformGlobalRegistry } from "@voltis/modules/Http/Inputs/Transforms/InputTransformGlobalRegistry";
import type { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { Router } from "@voltis/modules/Http/Routing/Router";
import type { SecurityHeaderStamper } from "@voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import type { RequestSessionBinding } from "@voltis/modules/Http/Session/Contracts/RequestSessionBinding";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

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
    });
}
