import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { HttpKernel } from "@voltis/modules/Http/HttpKernel";
import type { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import type { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { Router } from "@voltis/modules/Http/Routing/Router";

export function createTestHttpKernel(
    router: Router,
    middlewareGlobalRegistry: MiddlewareGlobalRegistry,
    corsRequestProcessor: CorsRequestProcessor | null = null
): HttpKernel
{
    return new HttpKernel({
        router: router,
        middlewareGlobalRegistry: middlewareGlobalRegistry,
        corsRequestProcessor: corsRequestProcessor,
        serviceContainer: createTestServiceContainer(),
    });
}
