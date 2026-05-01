import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { HttpKernel } from "@voltis/modules/Http/HttpKernel";
import type { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import type { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { Router } from "@voltis/modules/Http/Routing/Router";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

export function createTestHttpKernel(
    router: Router,
    middlewareGlobalRegistry: MiddlewareGlobalRegistry,
    corsRequestProcessor: CorsRequestProcessor | null = null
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
        serviceContainer: createTestServiceContainer(),
    });
}
