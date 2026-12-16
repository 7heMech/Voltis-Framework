import { describe, expect, test } from "bun:test";
import { Application } from "#voltis/modules/System/Application";
import type { Context } from "#voltis/modules/Http/Context";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { HttpExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/HttpExceptionHandler";
import { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import type { ExceptionHandlerMapping } from "#voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { HttpKernelDefinition } from "#voltis/modules/Http/HttpKernelDefinition";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "#voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createRequestContext } from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";

/**
 * Integration coverage for the wiring path
 *
 *   userland HttpKernel.exceptionHandlers field
 *     → HttpKernelDefinition.register()
 *     → Application.exceptionHandlers()
 *     → Application.registeredExceptionHandlers
 *     → SystemKernel → ServerManager → HttpServer
 *     → runtime HttpKernel dispatch
 *
 * Why this lives here, separate from the two adjacent tests:
 *
 *   - HttpKernelDefinition.test.ts already proves
 *     HttpKernelDefinition.register() calls Application.exceptionHandlers()
 *     with the right args — but only against a stub Application.
 *
 *   - GlobalExceptionFlow.test.ts already proves mappings passed to the
 *     runtime HttpKernel constructor dispatch correctly — but it constructs
 *     the runtime kernel directly with a literal mappings array.
 *
 *   The integration that nothing else covers is the middle: does a real
 *   HttpKernelDefinition subclass land its declared mappings into a real
 *   Application, and do those same mappings dispatch correctly through the
 *   runtime kernel that consumes them? A regression in
 *   HttpKernelDefinition.register(), Application.exceptionHandlers(), or
 *   the registeredExceptionHandlers storage would surface here as a
 *   kernel-declared handler that no longer fires.
 */
describe("Exception handlers declared on HttpKernelDefinition flow through to the runtime HttpKernel (integration)", () => {
    test("a mapping declared on the userland HttpKernel definition reaches the application's registered list and dispatches when its exception is thrown through the runtime kernel", async () => {
        
        class WiringProbeException extends Error
        {
            public static readonly displayName = "WiringProbeException";

            public constructor()
            {
                super("Probe exception thrown to verify kernel-declared handler dispatch.");
                this.name = "WiringProbeException";
            }
        }

        class WiringProbeHandler extends HttpExceptionHandler
        {
            public static readonly displayName = "WiringProbeHandler";

            public override report(_error: unknown, _context: Context): ExceptionReport
            {
                // Suppressed because this test verifies dispatch, not log
                // output. The default report() would emit an ERROR record
                // and pollute the test's stderr; using suppress() is the
                // explicit, visible opt-out per the report() contract.
                return ExceptionReport.suppress();
            }

            public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
            {
                if (error instanceof WiringProbeException)
                {
                    return context.response.json(
                        { code: "wiring_probe_handler_ran" },
                        HttpStatus.CONFLICT
                    );
                }

                return null;
            }
        }

        class HttpKernelDeclaringProbeHandler extends HttpKernelDefinition
        {
            protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
                { exceptions: [WiringProbeException], handler: WiringProbeHandler },
            ];
        }

        const application = new Application({
            basePath: "/tmp/voltis-app-kernel-exception-handler-wiring-test",
            kernels: {
                http: new HttpKernelDeclaringProbeHandler(),
            },
        });

        // Application.registeredExceptionHandlers is private — there is no
        // public reader because SystemKernel consumes it during boot and
        // threads it down to ServerManager → HttpServer → runtime HttpKernel
        // without ever exposing it back to callers. We reach for it here via
        // index access so this test can verify the wiring without driving a
        // full Application.boot() + Bun.serve request (an order of magnitude
        // heavier for one wiring assertion). If the field is ever renamed
        // this access fails loudly, pointing the reader at the new contract.
        const registeredHandlers = (application as unknown as {
            registeredExceptionHandlers: readonly ExceptionHandlerMapping[];
        }).registeredExceptionHandlers;

        // Sanity check first: the kernel's mapping actually landed in the
        // Application's registered list. Without this, a regression that
        // silently dropped mappings would still allow the dispatch check
        // below to pass if any other code path happened to register
        // WiringProbeHandler somewhere — exactly the false-pass failure
        // mode the "pin the failure path" rule warns about.
        expect(registeredHandlers).toHaveLength(1);
        expect(registeredHandlers[0]?.handler).toBe(WiringProbeHandler);
        expect(registeredHandlers[0]?.exceptions).toEqual([WiringProbeException]);

        // Drive a runtime HttpKernel with the application's registered
        // mappings and verify that the handler fires for the matching
        // exception. This closes the loop: kernel field → Application →
        // runtime dispatch.
        const router = new Router();
        const serviceContainer = createTestServiceContainer();
        serviceContainer.registerFrameworkSingleton(
            WiringProbeHandler as never,
            new WiringProbeHandler()
        );

        const httpKernel = createTestHttpKernel(
            router,
            new MiddlewareGlobalRegistry(),
            null,
            {
                exceptionHandlers: registeredHandlers,
                serviceContainer: serviceContainer,
            }
        );

        router.get("/wiring-probe", () => {
            throw new WiringProbeException();
        });
        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(createRequestContext("/wiring-probe"));
        const body = JSON.parse(await response.text());

        expect(response.status).toBe(HttpStatus.CONFLICT);
        expect(body.code).toBe("wiring_probe_handler_ran");
    });
});
