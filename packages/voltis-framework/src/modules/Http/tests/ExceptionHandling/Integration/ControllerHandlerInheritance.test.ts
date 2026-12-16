import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";
import { Context } from "#voltis/modules/Http/Context";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { ScopeOutcomeRecorder } from "#voltis/modules/Container/Lifetime/ScopeOutcomeRecorder";
import { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { Controller } from "#voltis/modules/Http/Controllers/Controller";
import { ControllerActionInvoker } from "#voltis/modules/Http/Controllers/ControllerActionInvoker";
import { controllerActionReferenceBrand } from "#voltis/modules/Http/Controllers/ControllerActionReference";
import type { ControllerActionReference } from "#voltis/modules/Http/Controllers/ControllerActionReference";
import { ControllerExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/ControllerExceptionHandler";
import { AlreadyReportedError } from "#voltis/modules/ExceptionHandling/AlreadyReportedError";
import { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import { NotFoundException } from "#voltis/modules/Http/Exceptions/NotFoundException";
import { ForbiddenException } from "#voltis/modules/Http/Exceptions/ForbiddenException";
import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import {
    createTestClassMetadata,
    createTestParameterMetadata,
} from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

// ---------------------------------------------------------------------------
// Shared exception handlers used across tests
// ---------------------------------------------------------------------------

class DomainNotFoundHandler extends ControllerExceptionHandler
{
    public override report(error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.error(
            error instanceof Error ? error.message : "An unexpected error occurred."
        );
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof NotFoundException)
        {
            return context.response.json(
                { domain_code: "resource_not_found", hint: error.message },
                HttpStatus.NOT_FOUND
            );
        }

        return null;
    }
}

class AdminExceptionHandler extends ControllerExceptionHandler
{
    public override report(error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.error(
            error instanceof Error ? error.message : "An unexpected error occurred."
        );
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof ForbiddenException)
        {
            return context.response.json(
                { domain_code: "admin_forbidden", detail: "Insufficient privileges." },
                HttpStatus.FORBIDDEN
            );
        }

        return null;
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildContainer(
    controllerClass: ServiceConstructor<object>,
    handlerClasses: ServiceConstructor<object>[] = []
): ServiceContainer
{
    const methodParameters = new Map([
        ["index", [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })]],
        ["show",  [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })]],
    ]);

    const controllerMetadata = createTestClassMetadata({
        className: controllerClass.name,
        classKey: `modules/Test/${controllerClass.name}.ts#${controllerClass.name}`,
        filePath: `modules/Test/${controllerClass.name}.ts`,
        methodParameters: methodParameters,
    });

    const dependencyMap = new Map([[controllerMetadata.classKey, controllerMetadata]]);
    const classNameIndex = new Map([[controllerClass.name, [controllerMetadata.classKey]]]);

    const container = new ServiceContainer({
        basePath: process.cwd(),
        dependencyMap: dependencyMap,
        classNameIndex: classNameIndex,
    });

    container.registerFrameworkSingleton(
        controllerClass,
        new (controllerClass as new () => object)() as object
    );

    for (const handlerClass of handlerClasses)
    {
        container.registerFrameworkSingleton(
            handlerClass,
            new (handlerClass as new () => object)() as object
        );
    }

    return container;
}

function makeActionRef(
    controllerClass: ServiceConstructor,
    methodName: string = "index"
): ControllerActionReference
{
    return {
        [controllerActionReferenceBrand]: true,
        controllerClass: controllerClass,
        methodName: methodName,
    };
}

function makeContext(path: string = "/test"): Context
{
    return testContext(new Request(`https://voltis.test${path}`));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

ensureTestLoggerBootstrapped();

describe("ControllerExceptionHandler static inheritance (integration)", () => {
    describe("handler declared on a concrete controller", () => {
        test("handler on the concrete class intercepts a matching exception", async () => {
            class EventController extends Controller
            {
                protected static override exceptionHandler = DomainNotFoundHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new NotFoundException("Event missing.");
                }
            }

            const container = buildContainer(EventController, [DomainNotFoundHandler]);
            const invoker = new ControllerActionInvoker(container);
            const context = makeContext("/events/1");

            const response = await invoker.invoke(
                makeActionRef(EventController),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            const body = JSON.parse(await response.toBunResponse().text());
            expect(body.domain_code).toBe("resource_not_found");
            expect(body.hint).toBe("Event missing.");
        });

        test("handler returning null for unrecognised exceptions calls report() and throws AlreadyReportedError", async () => {
            class EventController extends Controller
            {
                protected static override exceptionHandler = DomainNotFoundHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new ForbiddenException("Not allowed.");
                }
            }

            const container = buildContainer(EventController, [DomainNotFoundHandler]);
            const invoker = new ControllerActionInvoker(container);

            // DomainNotFoundHandler only handles NotFoundException → returns null for
            // ForbiddenException → report() is called → AlreadyReportedError wraps the
            // original so HttpKernel knows not to log it a second time.
            let caughtError: unknown;

            try
            {
                await invoker.invoke(
                    makeActionRef(EventController),
                    makeContext("/events/1"),
                    container.createRequestScopedInstanceStore(),
                    new ScopeOutcomeRecorder()
                );
            }
            catch (error)
            {
                caughtError = error;
            }

            expect(caughtError).toBeInstanceOf(AlreadyReportedError);
            expect((caughtError as AlreadyReportedError).original).toBeInstanceOf(ForbiddenException);
        });
    });

    describe("handler inherited by subclasses (no redeclaration)", () => {
        test("subclass without its own exceptionHandler fires the base-class handler", async () => {
            // BaseResourceController declares the handler.
            // ConcreteResourceController inherits it silently — no override needed.
            class BaseResourceController extends Controller
            {
                protected static override exceptionHandler = DomainNotFoundHandler;
            }

            class ConcreteResourceController extends BaseResourceController
            {
                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new NotFoundException("Resource gone.");
                }
            }

            const container = buildContainer(ConcreteResourceController, [DomainNotFoundHandler]);
            const invoker = new ControllerActionInvoker(container);
            const context = makeContext("/resources/1");

            const response = await invoker.invoke(
                makeActionRef(ConcreteResourceController),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            const body = JSON.parse(await response.toBunResponse().text());
            expect(body.domain_code).toBe("resource_not_found");
        });

        test("multi-level inheritance chain — handler declared two levels up still fires", async () => {
            class RootController extends Controller
            {
                protected static override exceptionHandler = DomainNotFoundHandler;
            }

            class MiddleController extends RootController {}

            class LeafController extends MiddleController
            {
                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new NotFoundException("Leaf resource missing.");
                }
            }

            const container = buildContainer(LeafController, [DomainNotFoundHandler]);
            const invoker = new ControllerActionInvoker(container);
            const context = makeContext("/leaf/1");

            const response = await invoker.invoke(
                makeActionRef(LeafController),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            const body = JSON.parse(await response.toBunResponse().text());
            expect(body.domain_code).toBe("resource_not_found");
        });

        test("subclass can override the base-class exceptionHandler with its own handler", async () => {
            class BaseController extends Controller
            {
                protected static override exceptionHandler = DomainNotFoundHandler;
            }

            // AdminController overrides with a more specific handler for admin context.
            class AdminController extends BaseController
            {
                protected static override exceptionHandler = AdminExceptionHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new ForbiddenException("Admin access denied.");
                }
            }

            const container = buildContainer(AdminController, [AdminExceptionHandler]);
            const invoker = new ControllerActionInvoker(container);
            const context = makeContext("/admin/dashboard");

            const response = await invoker.invoke(
                makeActionRef(AdminController),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            // AdminExceptionHandler fires (not DomainNotFoundHandler)
            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            const body = JSON.parse(await response.toBunResponse().text());
            expect(body.domain_code).toBe("admin_forbidden");
        });
    });

    describe("no exceptionHandler on the controller", () => {
        test("exceptions bubble directly when no exceptionHandler is declared anywhere in the hierarchy", async () => {
            class PlainController extends Controller
            {
                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new NotFoundException("No handler for me.");
                }
            }

            const container = buildContainer(PlainController);
            const invoker = new ControllerActionInvoker(container);

            await expect(
                invoker.invoke(
                    makeActionRef(PlainController),
                    makeContext("/plain/1"),
                    container.createRequestScopedInstanceStore(),
                    new ScopeOutcomeRecorder()
                )
            ).rejects.toBeInstanceOf(NotFoundException);
        });
    });

    describe("handler DI resolution", () => {
        test("handler is resolved through the DI container — it can have injected dependencies", async () => {
            // Simulates a handler that has a collaborating service injected.
            // We just use a manual-registration pattern here to verify the container flow.
            class EventTracker
            {
                public readonly calls: string[] = [];

                public record(message: string): void
                {
                    this.calls.push(message);
                }
            }

            const tracker = new EventTracker();

            class TrackingExceptionHandler extends ControllerExceptionHandler
            {
                public override report(error: unknown, _context: Context): ExceptionReport
                {
                    return ExceptionReport.error(
                        error instanceof Error ? error.message : "Unknown error."
                    );
                }

                public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
                {
                    if (error instanceof HttpException)
                    {
                        tracker.record(`handled:${(error as HttpException).code}`);
                        return context.response.json({ handled: true }, (error as HttpException).statusCode);
                    }
                    return null;
                }
            }

            class TrackedController extends Controller
            {
                protected static override exceptionHandler = TrackingExceptionHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new NotFoundException("Tracked.");
                }
            }

            const container = buildContainer(TrackedController, [TrackingExceptionHandler]);
            const invoker = new ControllerActionInvoker(container);
            const context = makeContext("/tracked/1");

            await invoker.invoke(
                makeActionRef(TrackedController),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            // Side-effect proves the handler was resolved and executed
            expect(tracker.calls).toEqual(["handled:not_found"]);
        });
    });
});
