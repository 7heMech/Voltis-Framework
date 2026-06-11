import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ExceptionHandlerMapping } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { HttpKernel } from "@voltis/modules/Http/HttpKernel";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import type { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import type { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { Router } from "@voltis/modules/Http/Routing/Router";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

export type TestHttpKernelOverrides = {
    readonly exceptionHandlers?: readonly ExceptionHandlerMapping[];
    readonly serviceContainer?: ServiceContainer;
    // The global `http.maxBodySize` for body-limit tests. Omitted/null
    // (the default) disables the framework cap, matching a headless boot.
    readonly globalMaxBodySize?: number | null;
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
    });
}
