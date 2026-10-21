import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";
import { ScopeOutcomeRecorder } from "@voltis/modules/Container/Lifetime/ScopeOutcomeRecorder";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";
import type { DependencyMap } from "@voltis/modules/Container/Types/DependencyMap";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { Context } from "@voltis/modules/Http/Context";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { ControllerActionInvoker } from "@voltis/modules/Http/Controllers/ControllerActionInvoker";
import {
    controllerActionReferenceBrand,
} from "@voltis/modules/Http/Controllers/ControllerActionReference";
import type { ControllerActionReference } from "@voltis/modules/Http/Controllers/ControllerActionReference";
import { Controller } from "@voltis/modules/Http/Controllers/Controller";
import { ControllerExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/ControllerExceptionHandler";
import { AlreadyReportedError } from "@voltis/modules/ExceptionHandling/AlreadyReportedError";
import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import {
    installCapturingLogger,
    ensureTestLoggerBootstrapped,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import {
    createTestClassMetadata,
    createTestParameterMetadata,
} from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

class FrameworkReportingService
{
    public report(): string { return "framework-report"; }
}

class FrameworkRequestTracker
{
    public readonly id = Math.random();

    public track(): string { return `tracked-${this.id}`; }
}

class HelloController extends Controller
{
    public async index(context: Context): Promise<HttpResponse>
    {
        return context.response.text("hello");
    }

    public async show(context: Context): Promise<HttpResponse>
    {
        return context.response.text(`id-${context.request.params.id ?? "unknown"}`);
    }
}

class ReportingController extends Controller
{
    public async generate(
        context: Context,
        reportingService: FrameworkReportingService
    ): Promise<HttpResponse>
    {
        return context.response.text(reportingService.report());
    }
}

class TrackedController extends Controller
{
    public async track(
        context: Context,
        tracker: FrameworkRequestTracker
    ): Promise<HttpResponse>
    {
        return context.response.text(tracker.track());
    }
}

class ControllerWithoutMetadata extends Controller
{
    public async index(context: Context): Promise<HttpResponse>
    {
        return context.response.text("no-metadata");
    }
}

// Simulates a real userland pattern where a base controller defines an action
// (e.g. `handle`) that subclasses inherit without redeclaring. The MethodParameterExtractor
// only scans methods declared directly in the subclass's AST node, so the subclass's
// ClassMetadata.methodParameters will not contain an entry for the inherited `handle` key.
abstract class BaseHandlerController extends Controller
{
    public async handle(context: Context): Promise<HttpResponse>
    {
        return context.response.text("base-handled");
    }
}

class InheritingController extends BaseHandlerController
{
    public async directAction(context: Context): Promise<HttpResponse>
    {
        return context.response.text(`direct-${context.request.params.id ?? "none"}`);
    }
}

function buildContainerWithControllerMetadata(
    controllerClass: ServiceConstructor,
    methodParameters: ReadonlyMap<string, readonly ParameterMetadata[]>
): ServiceContainer
{
    const controllerMetadata: ClassMetadata = createTestClassMetadata({
        className: controllerClass.name,
        classKey: `modules/Hello/${controllerClass.name}.ts#${controllerClass.name}`,
        filePath: `modules/Hello/${controllerClass.name}.ts`,
        methodParameters: methodParameters,
    });

    const dependencyMap: DependencyMap = new Map([[controllerMetadata.classKey, controllerMetadata]]);
    const classNameIndex = new Map([[controllerClass.name, [controllerMetadata.classKey]]]);

    return new ServiceContainer({
        basePath: process.cwd(),
        dependencyMap: dependencyMap,
        classNameIndex: classNameIndex,
    });
}

function buildContainerWithoutMetadata(): ServiceContainer
{
    return new ServiceContainer({
        basePath: process.cwd(),
        dependencyMap: new Map(),
        classNameIndex: new Map(),
    });
}

function createActionReference(
    controllerClass: ServiceConstructor,
    methodName: string
): ControllerActionReference
{
    return {
        [controllerActionReferenceBrand]: true,
        controllerClass: controllerClass,
        methodName: methodName,
    };
}

function createRequestContext(path: string): Context
{
    return testContext(new Request(`https://voltis.test${path}`));
}

describe("ControllerActionInvoker integration", () => {
    describe("framework-provided parameters", () => {
        test("injects the current request Context for a parameter typed as Context", async () => {
            const methodParameters = new Map([
                [
                    "index",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(HelloController, methodParameters);
            container.registerFrameworkSingleton(HelloController, new HelloController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/hello");

            await invoker.invoke(
                createActionReference(HelloController, "index"),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            expect(await context.response.toBunResponse().text()).toBe("hello");
        });

        test("resolves controller methods that read request params via context.request.params", async () => {
            const methodParameters = new Map([
                [
                    "show",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(HelloController, methodParameters);
            container.registerFrameworkSingleton(HelloController, new HelloController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/hello/unknown");

            await invoker.invoke(
                createActionReference(HelloController, "show"),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            expect(await context.response.toBunResponse().text()).toBe("id-unknown");
        });
    });

    describe("framework factory services as method parameters", () => {
        test("injects a framework singleton factory service alongside Context into a controller action", async () => {
            const methodParameters = new Map([
                [
                    "generate",
                    [
                        createTestParameterMetadata({ name: "context", declaredTypeName: "Context" }),
                        createTestParameterMetadata({ name: "reportingService", declaredTypeName: "FrameworkReportingService" }),
                    ],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(ReportingController, methodParameters);
            container.registerFrameworkSingleton(ReportingController, new ReportingController());
            container.registerFrameworkSingletonFactory(
                FrameworkReportingService,
                () => new FrameworkReportingService(),
                "FrameworkReportingService"
            );

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/report");

            await invoker.invoke(
                createActionReference(ReportingController, "generate"),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            expect(await context.response.toBunResponse().text()).toBe("framework-report");
        });

        test("injects a request-scoped framework factory service — same instance within a request, different across requests", async () => {
            const methodParameters = new Map([
                [
                    "track",
                    [
                        createTestParameterMetadata({ name: "context", declaredTypeName: "Context" }),
                        createTestParameterMetadata({ name: "tracker", declaredTypeName: "FrameworkRequestTracker" }),
                    ],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(TrackedController, methodParameters);
            container.registerFrameworkSingleton(TrackedController, new TrackedController());
            container.registerFrameworkRequestScopedFactory(
                FrameworkRequestTracker,
                () => new FrameworkRequestTracker(),
                "FrameworkRequestTracker"
            );

            const invoker = new ControllerActionInvoker(container);

            const storeA = container.createRequestScopedInstanceStore();
            const storeB = container.createRequestScopedInstanceStore();

            const contextA1 = createRequestContext("/track");
            const contextA2 = createRequestContext("/track");
            const contextB = createRequestContext("/track");

            await invoker.invoke(createActionReference(TrackedController, "track"), contextA1, storeA, new ScopeOutcomeRecorder());
            await invoker.invoke(createActionReference(TrackedController, "track"), contextA2, storeA, new ScopeOutcomeRecorder());
            await invoker.invoke(createActionReference(TrackedController, "track"), contextB, storeB, new ScopeOutcomeRecorder());

            const responseA1 = await contextA1.response.toBunResponse().text();
            const responseA2 = await contextA2.response.toBunResponse().text();
            const responseB = await contextB.response.toBunResponse().text();

            // Same store → same tracker instance → same id in response text
            expect(responseA1).toBe(responseA2);
            // Different store → different tracker instance → different id
            expect(responseA1).not.toBe(responseB);
        });
    });

    describe("fallback when the controller has no metadata in the dependency map", () => {
        test("passes only the Context as argument when no method parameter metadata exists", async () => {
            const container = buildContainerWithoutMetadata();
            container.registerFrameworkSingleton(ControllerWithoutMetadata, new ControllerWithoutMetadata());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/no-meta");

            await invoker.invoke(
                createActionReference(ControllerWithoutMetadata, "index"),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            expect(await context.response.toBunResponse().text()).toBe("no-metadata");
        });
    });

    describe("fallback when the controller has metadata but the action method is missing from it", () => {
        // Regression for a bug where metadata was present for the controller class but the
        // specific action name was absent from ClassMetadata.methodParameters (the common
        // cause being an action inherited from a base class — MethodParameterExtractor
        // only scans methods declared directly on the child's AST node).
        //
        // Previously, the invocation parameter resolver returned [] in this case, and the
        // controller action was invoked with zero arguments — silently dropping the
        // framework Context and crashing any action expecting it.
        test("passes only the Context as argument for an inherited action that is not in the child's methodParameters map", async () => {
            // Mimics the real extractor behaviour: only methods declared directly on
            // InheritingController (directAction) are recorded; `handle` is inherited from
            // BaseHandlerController and therefore has no entry here.
            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                [
                    "directAction",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(InheritingController, methodParameters);
            container.registerFrameworkSingleton(InheritingController, new InheritingController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/inherited");

            await invoker.invoke(
                createActionReference(InheritingController, "handle"),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            expect(await context.response.toBunResponse().text()).toBe("base-handled");
        });

        test("still uses recorded metadata for directly-declared actions on the same controller (does not over-fallback)", async () => {
            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                [
                    "directAction",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(InheritingController, methodParameters);
            container.registerFrameworkSingleton(InheritingController, new InheritingController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/inherited/direct?id=42");

            await invoker.invoke(
                createActionReference(InheritingController, "directAction"),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            expect(await context.response.toBunResponse().text()).toBe("direct-none");
        });

        test("falls back to [Context] for a known controller when methodParameters is an empty map (pathological metadata)", async () => {
            // Covers the degenerate case where the extractor produced an entry for the
            // class but no method metadata at all — callers must still receive Context
            // rather than a zero-argument call.
            const container = buildContainerWithControllerMetadata(
                HelloController,
                new Map<string, readonly ParameterMetadata[]>()
            );
            container.registerFrameworkSingleton(HelloController, new HelloController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/hello");

            await invoker.invoke(
                createActionReference(HelloController, "index"),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            expect(await context.response.toBunResponse().text()).toBe("hello");
        });
    });

    describe("error handling", () => {
        test("throws with a clear error when the referenced method does not exist on the controller", async () => {
            const container = buildContainerWithoutMetadata();
            container.registerFrameworkSingleton(ControllerWithoutMetadata, new ControllerWithoutMetadata());

            const invoker = new ControllerActionInvoker(container);

            await expect(
                invoker.invoke(
                    createActionReference(ControllerWithoutMetadata, "missingMethod"),
                    createRequestContext("/missing"),
                    container.createRequestScopedInstanceStore(),
                    new ScopeOutcomeRecorder()
                )
            ).rejects.toThrow(/does not have a method named 'missingMethod'/);
        });
    });

    describe("return contract (strict context.response)", () => {
        // Every request has exactly one response object — `context.response`. Actions
        // must return it. Returning a fresh HttpResponse, returning void, or forgetting
        // to return entirely all throw a runtime error. For "no body" responses use
        // `context.response.empty()` (204 by default) or its `noContent()` alias.
        class ExplicitReturnController extends Controller
        {
            public async index(context: Context): Promise<HttpResponse>
            {
                return context.response.text("explicit-returning");
            }
        }

        class EmptyResponseController extends Controller
        {
            // Idiomatic shape for actions that have no response body — a fire-and-forget
            // trigger, webhook acknowledgement, or `DELETE /resource`. `empty()` defaults
            // to 204 but any status can be passed explicitly.
            public async destroy(context: Context): Promise<HttpResponse>
            {
                return context.response.empty();  // 204 No Content (default)
            }
        }

        class NoContentAliasController extends Controller
        {
            // `noContent()` is a semantic alias for `empty(204)`. Functionally identical.
            public async destroy(context: Context): Promise<HttpResponse>
            {
                return context.response.noContent();
            }
        }

        class ForgotReturnController extends Controller
        {
            // Regression guard for the "mutate-and-forget-return" bug class. TypeScript's
            // `Promise<HttpResponse>` should catch this at compile time, but the runtime
            // guard covers cases where the type system is bypassed (e.g. `any` return
            // type on an overridden method, `unknown` casts, etc.). We force the bypass
            // here via an unknown cast so the test actually exercises the runtime path.
            public index(context: Context): Promise<HttpResponse>
            {
                context.response.text("mutations-never-land");
                return undefined as unknown as Promise<HttpResponse>;
            }
        }

        class FreshInstanceController extends Controller
        {
            // Regression guard for the CORS-decorator-loss footgun. Returning a fresh
            // HttpResponse would silently strip any framework middleware that writes to
            // context.response on the way out (CORS Access-Control-Allow-Origin, etc.).
            public async index(_context: Context): Promise<HttpResponse>
            {
                return new HttpResponse().json({ should: "throw" });
            }
        }

        class MisbehavingController extends Controller
        {
            // Returns something that is not an HttpResponse at all — caught at runtime
            // by the type-guard check in the invoker.
            public async index(_context: Context): Promise<HttpResponse>
            {
                return { not: "a response" } as unknown as HttpResponse;
            }
        }

        test("action returning context.response has its return used to finalise the response", async () => {
            const methodParameters = new Map([
                [
                    "index",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(ExplicitReturnController, methodParameters);
            container.registerFrameworkSingleton(ExplicitReturnController, new ExplicitReturnController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/explicit");

            const result = await invoker.invoke(
                createActionReference(ExplicitReturnController, "index"),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            expect(result).toBe(context.response);
            expect(await result.toBunResponse().text()).toBe("explicit-returning");
        });

        test("action returning context.response.empty() produces a 204 No Content response", async () => {
            const methodParameters = new Map([
                [
                    "destroy",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(EmptyResponseController, methodParameters);
            container.registerFrameworkSingleton(EmptyResponseController, new EmptyResponseController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/empty");

            const result = await invoker.invoke(
                createActionReference(EmptyResponseController, "destroy"),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            expect(result).toBe(context.response);
            expect(result.status).toBe(HttpStatus.NO_CONTENT);
            expect(await result.toBunResponse().text()).toBe("");
        });

        test("action returning context.response.noContent() is equivalent to empty() and produces 204", async () => {
            const methodParameters = new Map([
                [
                    "destroy",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(NoContentAliasController, methodParameters);
            container.registerFrameworkSingleton(NoContentAliasController, new NoContentAliasController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/no-content");

            const result = await invoker.invoke(
                createActionReference(NoContentAliasController, "destroy"),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            expect(result).toBe(context.response);
            expect(result.status).toBe(HttpStatus.NO_CONTENT);
            expect(await result.toBunResponse().text()).toBe("");
        });

        test("action that forgets to return throws a clear runtime error naming the action and suggesting empty()", async () => {
            // Regression guard for the "mutate-and-forget-return" anti-pattern. Under
            // earlier drafts of this contract the invoker silently fell back to
            // context.response, hiding the bug. Now the framework fails loudly with an
            // error that names the action and points at `empty()`/`noContent()` as the
            // fix for actions that really wanted a no-body response.
            const methodParameters = new Map([
                [
                    "index",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(ForgotReturnController, methodParameters);
            container.registerFrameworkSingleton(ForgotReturnController, new ForgotReturnController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/forgot");

            await expect(invoker.invoke(
                createActionReference(ForgotReturnController, "index"),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            )).rejects.toThrow(/ForgotReturnController\.index.*did not return an HttpResponse.*context\.response\.empty\(\)/s);
        });

        test("action returning a fresh HttpResponse instance throws a clear runtime error", async () => {
            const methodParameters = new Map([
                [
                    "index",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(FreshInstanceController, methodParameters);
            container.registerFrameworkSingleton(FreshInstanceController, new FreshInstanceController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/fresh");

            await expect(invoker.invoke(
                createActionReference(FreshInstanceController, "index"),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            )).rejects.toThrow(/FreshInstanceController\.index.*returned a different HttpResponse instance than `context\.response`/);
        });

        test("action returning something that is not an HttpResponse at all throws a clear runtime error", async () => {
            const methodParameters = new Map([
                [
                    "index",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(MisbehavingController, methodParameters);
            container.registerFrameworkSingleton(MisbehavingController, new MisbehavingController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/broken");

            await expect(invoker.invoke(
                createActionReference(MisbehavingController, "index"),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            )).rejects.toThrow(/must return `context\.response`/);
        });
    });

    describe("per-controller exception handler delegation", () => {
        // A controller that always throws a NotFoundException from its action.
        class ThrowingController extends Controller
        {
            public async index(_context: Context): Promise<HttpResponse>
            {
                throw new NotFoundException("Event not found.");
            }
        }

        // A handler that intercepts NotFoundException and renders a domain-specific JSON body.
        class DomainExceptionHandler extends ControllerExceptionHandler
        {
            public override report(error: unknown, _context: Context): ExceptionReport
            {
                return ExceptionReport.error(
                    error instanceof Error ? error.message : "Unknown error."
                );
            }

            public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
            {
                if (error instanceof NotFoundException)
                {
                    return context.response.json(
                        { domain_error: "not_found", detail: error.message },
                        HttpStatus.NOT_FOUND
                    );
                }

                return null;
            }
        }

        // A handler that always returns null (pass-through) for every error.
        class PassThroughExceptionHandler extends ControllerExceptionHandler
        {
            public override report(error: unknown, _context: Context): ExceptionReport
            {
                return ExceptionReport.error(
                    error instanceof Error ? error.message : "Unknown error."
                );
            }

            public override async render(_error: unknown, _context: Context): Promise<HttpResponse | null>
            {
                return null;
            }
        }

        test("controller exception handler intercepts a thrown exception and returns a domain-specific response, recording the request as failed because it threw", async () => {
            class HandledController extends Controller
            {
                protected static override exceptionHandler = DomainExceptionHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new NotFoundException("Event not found.");
                }
            }

            const methodParameters = new Map([
                ["index", [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })]],
            ]);
            const container = buildContainerWithControllerMetadata(HandledController, methodParameters);
            container.registerFrameworkSingleton(HandledController, new HandledController());
            container.registerFrameworkSingleton(DomainExceptionHandler, new DomainExceptionHandler());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/events/1");
            const scopeOutcomeRecorder = new ScopeOutcomeRecorder();

            const response = await invoker.invoke(
                createActionReference(HandledController, "index"),
                context,
                container.createRequestScopedInstanceStore(),
                scopeOutcomeRecorder
            );

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            const body = JSON.parse(await response.toBunResponse().text());
            expect(body.domain_error).toBe("not_found");
            expect(body.detail).toBe("Event not found.");

            // The kernel never sees a throw the controller's handler
            // rendered, so the invoker is the one place that can record it.
            expect(scopeOutcomeRecorder.outcome).toEqual({ outcome: "failed", reason: "threw" });
        });

        test("controller exception handler returning null calls report() then throws AlreadyReportedError wrapping the original", async () => {
            class PassThroughController extends Controller
            {
                protected static override exceptionHandler = PassThroughExceptionHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new NotFoundException("Will pass through.");
                }
            }

            const methodParameters = new Map([
                ["index", [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })]],
            ]);
            const container = buildContainerWithControllerMetadata(PassThroughController, methodParameters);
            container.registerFrameworkSingleton(PassThroughController, new PassThroughController());
            container.registerFrameworkSingleton(PassThroughExceptionHandler, new PassThroughExceptionHandler());

            const invoker = new ControllerActionInvoker(container);
            const scopeOutcomeRecorder = new ScopeOutcomeRecorder();

            // render() returns null → report() is called → AlreadyReportedError wraps the
            // original for HttpKernel to unwrap. The original NotFoundException is preserved
            // in AlreadyReportedError.original so the kernel can render the correct response.
            let caughtError: unknown;

            try
            {
                await invoker.invoke(
                    createActionReference(PassThroughController, "index"),
                    createRequestContext("/events/1"),
                    container.createRequestScopedInstanceStore(),
                    scopeOutcomeRecorder
                );
            }
            catch (error)
            {
                caughtError = error;
            }

            expect(caughtError).toBeInstanceOf(AlreadyReportedError);
            expect((caughtError as AlreadyReportedError).original).toBeInstanceOf(NotFoundException);

            // The escalated throw reaches the kernel, whose catch records
            // it; the invoker records only the throws its handler rendered.
            expect(scopeOutcomeRecorder.outcome).toEqual({ outcome: "completed" });
        });

        test("controller with no exceptionHandler lets exceptions bubble directly to the caller", async () => {
            // No static exceptionHandler on the class — exceptions propagate unmodified.
            const methodParameters = new Map([
                ["index", [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })]],
            ]);
            const container = buildContainerWithControllerMetadata(ThrowingController, methodParameters);
            container.registerFrameworkSingleton(ThrowingController, new ThrowingController());

            const invoker = new ControllerActionInvoker(container);

            await expect(
                invoker.invoke(
                    createActionReference(ThrowingController, "index"),
                    createRequestContext("/events/1"),
                    container.createRequestScopedInstanceStore(),
                    new ScopeOutcomeRecorder()
                )
            ).rejects.toBeInstanceOf(NotFoundException);
        });

        test("exception handler is inherited by a subclass that does not redeclare it", async () => {
            // Declares the handler on the base — ConcreteInheritingController does not
            // redeclare it, verifying that static property inheritance works through the
            // invoker's read of controllerClass.exceptionHandler.
            class BaseWithHandler extends Controller
            {
                protected static override exceptionHandler = DomainExceptionHandler;
            }

            class ConcreteInheritingController extends BaseWithHandler
            {
                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new NotFoundException("Inherited handler should fire.");
                }
            }

            const methodParameters = new Map([
                ["index", [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })]],
            ]);
            const container = buildContainerWithControllerMetadata(ConcreteInheritingController, methodParameters);
            container.registerFrameworkSingleton(ConcreteInheritingController, new ConcreteInheritingController());
            container.registerFrameworkSingleton(DomainExceptionHandler, new DomainExceptionHandler());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/inherited/1");

            const response = await invoker.invoke(
                createActionReference(ConcreteInheritingController, "index"),
                context,
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            // Handler fired via inherited static property → domain response
            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            const body = JSON.parse(await response.toBunResponse().text());
            expect(body.domain_error).toBe("not_found");
        });

        test("exception handler only intercepts errors it recognises — unrecognised errors are wrapped in AlreadyReportedError", async () => {
            class PartialHandler extends ControllerExceptionHandler
            {
                public override report(error: unknown, _context: Context): ExceptionReport
                {
                    return ExceptionReport.error(
                        error instanceof Error ? error.message : "Unknown error."
                    );
                }

                public override async render(error: unknown, _context: Context): Promise<HttpResponse | null>
                {
                    // Only handles NotFoundException, passes everything else through.
                    if (error instanceof NotFoundException)
                    {
                        return null; // even NotFoundException passes through here
                    }
                    return null;
                }
            }

            class UnexpectedErrorController extends Controller
            {
                protected static override exceptionHandler = PartialHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new Error("Unexpected system failure.");
                }
            }

            const methodParameters = new Map([
                ["index", [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })]],
            ]);
            const container = buildContainerWithControllerMetadata(UnexpectedErrorController, methodParameters);
            container.registerFrameworkSingleton(UnexpectedErrorController, new UnexpectedErrorController());
            container.registerFrameworkSingleton(PartialHandler, new PartialHandler());

            const invoker = new ControllerActionInvoker(container);

            let caughtError: unknown;

            try
            {
                await invoker.invoke(
                    createActionReference(UnexpectedErrorController, "index"),
                    createRequestContext("/system"),
                    container.createRequestScopedInstanceStore(),
                    new ScopeOutcomeRecorder()
                );
            }
            catch (error)
            {
                caughtError = error;
            }

            expect(caughtError).toBeInstanceOf(AlreadyReportedError);
            expect((caughtError as AlreadyReportedError).original).toBeInstanceOf(Error);
            expect(((caughtError as AlreadyReportedError).original as Error).message).toBe("Unexpected system failure.");
        });

        test.each([
            ["a client disconnect", (broker: RequestAbortBroker) => broker.abortForClientDisconnect(), "disconnected"],
            ["the shutdown drain", (broker: RequestAbortBroker) => broker.abortForServerShutdown(), "shutdown"],
        ] as const)("the unwind of %s that the controller's handler renders is recorded with the abort's reason, never as a throw", async (_, abortRequest, expectedReason) => {
            const broker = RequestAbortBroker.standalone();

            class AbortRenderingHandler extends ControllerExceptionHandler
            {
                public override report(_error: unknown, _context: Context): ExceptionReport
                {
                    return ExceptionReport.suppress();
                }

                public override async render(_error: unknown, context: Context): Promise<HttpResponse | null>
                {
                    return context.response.empty(HttpStatus.SERVICE_UNAVAILABLE);
                }
            }

            class AbortedController extends Controller
            {
                protected static override exceptionHandler = AbortRenderingHandler;

                public async index(context: Context): Promise<HttpResponse>
                {
                    abortRequest(broker);

                    // The unwind an aborted upstream call produces: the signal's own reason.
                    throw context.request.signal.reason;
                }
            }

            const methodParameters = new Map([
                ["index", [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })]],
            ]);
            const container = buildContainerWithControllerMetadata(AbortedController, methodParameters);
            container.registerFrameworkSingleton(AbortedController, new AbortedController());
            container.registerFrameworkSingleton(AbortRenderingHandler, new AbortRenderingHandler());

            const scopeOutcomeRecorder = new ScopeOutcomeRecorder();
            const response = await new ControllerActionInvoker(container).invoke(
                createActionReference(AbortedController, "index"),
                testContext(new Request("https://voltis.test/events/1"), { abortBroker: broker }),
                container.createRequestScopedInstanceStore(),
                scopeOutcomeRecorder
            );

            expect(response.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
            expect(scopeOutcomeRecorder.outcome).toEqual({ outcome: "failed", reason: expectedReason });
        });
    });

    describe("report() semantics", () => {
        // Exercises the report() path: render() returns null → report() is called →
        // log entry written (or suppressed) → AlreadyReportedError thrown.
        ensureTestLoggerBootstrapped();

        function buildSimpleContainer(controllerClass: ServiceConstructor<object>, handlerClass: ServiceConstructor<object>): ServiceContainer
        {
            const methodParameters = new Map([
                ["index", [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })]],
            ]);
            const container = buildContainerWithControllerMetadata(controllerClass, methodParameters);
            container.registerFrameworkSingleton(controllerClass, new (controllerClass as new () => object)() as object);
            container.registerFrameworkSingleton(handlerClass, new (handlerClass as new () => object)() as object);
            return container;
        }

        test("report() is called with the thrown error and a log entry is written when render() returns null", async () => {
            class ErrorReportingHandler extends ControllerExceptionHandler
            {
                public override report(error: unknown, _context: Context): ExceptionReport
                {
                    return ExceptionReport.error(
                        "calendar_module_error",
                        { detail: error instanceof Error ? error.message : String(error) }
                    );
                }

                public override async render(_error: unknown, _context: Context): Promise<HttpResponse | null>
                {
                    return null;
                }
            }

            class ErrorController extends Controller
            {
                protected static override exceptionHandler = ErrorReportingHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new Error("Something went wrong.");
                }
            }

            const container = buildSimpleContainer(ErrorController, ErrorReportingHandler);
            const invoker = new ControllerActionInvoker(container);
            const { transport, restore } = installCapturingLogger();

            try
            {
                await invoker.invoke(
                    createActionReference(ErrorController, "index"),
                    createRequestContext("/errors/1"),
                    container.createRequestScopedInstanceStore(),
                    new ScopeOutcomeRecorder()
                );
            }
            catch
            {
                // AlreadyReportedError expected — ignore at this level
            }
            finally
            {
                await log().flush();
                restore();
            }

            const record = transport.records().find((r) =>
                r.level === LogLevel.ERROR && r.channel === "HTTP"
            );

            expect(record).toBeDefined();
            expect(record?.message).toBe("calendar_module_error");
            expect(record?.context.detail).toBe("Something went wrong.");
        });

        test("report() ALSO runs when render() handles the exception — render and report are independent", async () => {
            // Symmetry rule: a handler's report() always runs when the
            // handler matches, regardless of whether render() produced a
            // response. The previous "render-means-no-log" rule was a
            // foot-gun — handlers that rendered silently lost the audit
            // trail unless they remembered to log inside render(). Now
            // both methods are independent: report describes the log,
            // render describes the response, both run.
            let reportCallCount = 0;

            class InterceptingHandler extends ControllerExceptionHandler
            {
                public override report(_error: unknown, _context: Context): ExceptionReport
                {
                    reportCallCount++;
                    return ExceptionReport.error("intercepted_and_reported");
                }

                public override async render(_error: unknown, context: Context): Promise<HttpResponse | null>
                {
                    return context.response.json({ handled: true }, 200);
                }
            }

            class InterceptedController extends Controller
            {
                protected static override exceptionHandler = InterceptingHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new Error("Handled by render.");
                }
            }

            const container = buildSimpleContainer(InterceptedController, InterceptingHandler);
            const invoker = new ControllerActionInvoker(container);

            const response = await invoker.invoke(
                createActionReference(InterceptedController, "index"),
                createRequestContext("/intercepted/1"),
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            // render produced the 200 response.
            expect(response.status).toBe(200);
            // AND report() ran exactly once — the audit trail is preserved.
            expect(reportCallCount).toBe(1);
        });

        test("ExceptionReport.suppress() prevents any log entry from being written", async () => {
            class SuppressingHandler extends ControllerExceptionHandler
            {
                public override report(_error: unknown, _context: Context): ExceptionReport
                {
                    return ExceptionReport.suppress();
                }

                public override async render(_error: unknown, _context: Context): Promise<HttpResponse | null>
                {
                    return null;
                }
            }

            class SuppressedController extends Controller
            {
                protected static override exceptionHandler = SuppressingHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new Error("Silent failure.");
                }
            }

            const container = buildSimpleContainer(SuppressedController, SuppressingHandler);
            const invoker = new ControllerActionInvoker(container);
            const { transport, restore } = installCapturingLogger();

            try
            {
                await invoker.invoke(
                    createActionReference(SuppressedController, "index"),
                    createRequestContext("/suppressed/1"),
                    container.createRequestScopedInstanceStore(),
                    new ScopeOutcomeRecorder()
                );
            }
            catch
            {
                // AlreadyReportedError expected
            }
            finally
            {
                await log().flush();
                restore();
            }

            const httpRecords = transport.records().filter((r) => r.channel === "HTTP");
            expect(httpRecords).toHaveLength(0);
        });

        test("ExceptionReport.warn() writes a warn-level log entry", async () => {
            class WarnReportingHandler extends ControllerExceptionHandler
            {
                public override report(_error: unknown, _context: Context): ExceptionReport
                {
                    return ExceptionReport.warn("degraded_mode_activated", { reason: "external_service_timeout" });
                }

                public override async render(_error: unknown, _context: Context): Promise<HttpResponse | null>
                {
                    return null;
                }
            }

            class WarnController extends Controller
            {
                protected static override exceptionHandler = WarnReportingHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new Error("External timeout.");
                }
            }

            const container = buildSimpleContainer(WarnController, WarnReportingHandler);
            const invoker = new ControllerActionInvoker(container);
            const { transport, restore } = installCapturingLogger();

            try
            {
                await invoker.invoke(
                    createActionReference(WarnController, "index"),
                    createRequestContext("/warn/1"),
                    container.createRequestScopedInstanceStore(),
                    new ScopeOutcomeRecorder()
                );
            }
            catch
            {
                // AlreadyReportedError expected
            }
            finally
            {
                await log().flush();
                restore();
            }

            const record = transport.records().find((r) =>
                r.level === LogLevel.WARN && r.channel === "HTTP"
            );

            expect(record).toBeDefined();
            expect(record?.message).toBe("degraded_mode_activated");
            expect(record?.context.reason).toBe("external_service_timeout");
        });
    });

    describe("exception handler return contract (strict context.response)", () => {
        // Regression: exception handlers must mutate context.response and
        // return it — never construct a fresh HttpResponse. A fresh response
        // would silently bypass framework decorators (CORS, response
        // middleware) on the per-controller path and would be dropped
        // outright on the global path.
        //
        // Under the per-controller safety net, the assertion that catches
        // this no longer propagates its diagnostic out of invoke() — instead
        // the misuse is logged at ERROR on the HTTP channel (so the buggy
        // handler is visible to operators) and the ORIGINAL exception
        // escalates to the global / framework-default layers. The
        // regression intent is unchanged ("framework loudly tells operators
        // about the bad handler"); only the mechanism moved from
        // exception-propagation to error-log-plus-escalation.

        function buildSimpleContainer(
            controllerClass: ServiceConstructor<object>,
            handlerClass: ServiceConstructor<object>
        ): ServiceContainer
        {
            const methodParameters = new Map([
                ["index", [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })]],
            ]);
            const container = buildContainerWithControllerMetadata(controllerClass, methodParameters);
            container.registerFrameworkSingleton(controllerClass, new (controllerClass as new () => object)() as object);
            container.registerFrameworkSingleton(handlerClass, new (handlerClass as new () => object)() as object);
            return container;
        }

        test("render() returning a fresh HttpResponse trips the assertion, logs the handler crash at ERROR, and escalates the original exception", async () => {
            class FreshResponseHandler extends ControllerExceptionHandler
            {
                public override report(_error: unknown, _context: Context): ExceptionReport
                {
                    return ExceptionReport.suppress();
                }

                public override async render(_error: unknown, _context: Context): Promise<HttpResponse | null>
                {
                    // Construct a fresh HttpResponse — wrong. The handler is
                    // expected to mutate context.response and return it.
                    return new HttpResponse();
                }
            }

            class FreshResponseController extends Controller
            {
                protected static override exceptionHandler = FreshResponseHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new Error("triggers the bad handler");
                }
            }

            const container = buildSimpleContainer(FreshResponseController, FreshResponseHandler);
            const invoker = new ControllerActionInvoker(container);
            const installed = installCapturingLogger();

            try
            {
                // report() suppressed its own log entry but still RAN — so
                // the safety net counts it as completed and wraps the
                // escalated original in AlreadyReportedError. Downstream
                // layers see "original was already reported", which is
                // exactly the semantics we want (the suppress() opt-out is
                // honoured all the way through).
                let caughtError: unknown;

                try
                {
                    await invoker.invoke(
                        createActionReference(FreshResponseController, "index"),
                        createRequestContext("/contract/1"),
                        container.createRequestScopedInstanceStore(),
                        new ScopeOutcomeRecorder()
                    );
                }
                catch (error)
                {
                    caughtError = error;
                }

                await log().flush();

                // Original exception is preserved — wrapped, not replaced.
                expect(caughtError).toBeInstanceOf(AlreadyReportedError);
                expect((caughtError as AlreadyReportedError).original).toBeInstanceOf(Error);
                expect(((caughtError as AlreadyReportedError).original as Error).message).toBe("triggers the bad handler");

                // Safety net wrote a single, distinctive ERROR-level entry
                // identifying the bad handler and the diagnostic the
                // assertion produced. Asserting on the specific message
                // (not just "an ERROR record exists") pins the failure
                // path so the test cannot pass for the wrong reason — a
                // regression that silently swallowed the assertion would
                // fail this even if some other ERROR happened to fire.
                const crashRecords = installed.transport.records().filter(
                    (r) => r.message === "Per-controller exception handler crashed — escalating the original exception."
                );
                expect(crashRecords).toHaveLength(1);
                expect(crashRecords[0]?.level).toBe(LogLevel.ERROR);
                expect(crashRecords[0]?.channel).toBe("HTTP");
                expect(String(crashRecords[0]?.context.handler)).toBe("FreshResponseHandler");
                expect(String(crashRecords[0]?.context.handlerCrash))
                    .toContain("returned a different HttpResponse instance than `context.response`");
            }
            finally
            {
                installed.restore();
            }
        });

        test("accepts context.response.* return value (the supported contract)", async () => {
            // Sanity: the same shape the docs recommend must continue to
            // work. Mutating context.response and returning it is the only
            // supported pattern.
            class ContextResponseHandler extends ControllerExceptionHandler
            {
                public override report(_error: unknown, _context: Context): ExceptionReport
                {
                    return ExceptionReport.suppress();
                }

                public override async render(_error: unknown, context: Context): Promise<HttpResponse | null>
                {
                    return context.response.json({ handled: true }, 200);
                }
            }

            class GoodController extends Controller
            {
                protected static override exceptionHandler = ContextResponseHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new Error("handler will catch");
                }
            }

            const container = buildSimpleContainer(GoodController, ContextResponseHandler);
            const invoker = new ControllerActionInvoker(container);

            const response = await invoker.invoke(
                createActionReference(GoodController, "index"),
                createRequestContext("/contract/2"),
                container.createRequestScopedInstanceStore(),
                new ScopeOutcomeRecorder()
            );

            expect(response.status).toBe(200);
        });
    });

    describe("safety net: per-controller handler crash escalates the original exception", () => {
        // The contract these tests pin:
        //
        //   A per-controller exception handler is userland code; it can
        //   crash. When it does, the ORIGINAL exception must still escalate
        //   to the global handlers and the framework default — never be
        //   replaced by the handler-crash error. That would silently lose
        //   the user's exception (turning a domain 404 into a generic 500),
        //   defeat the layered exception-handling design, and break
        //   observability (the original would disappear from logs, alerts,
        //   and the global handler chain).
        //
        //   Whether downstream layers re-report depends on whether THIS
        //   handler's report() completed before the crash:
        //
        //     - report() crashed → original was NOT reported. The invoker
        //       throws the raw original so downstream reports it normally.
        //     - report() succeeded, render() crashed → original WAS reported.
        //       The invoker throws AlreadyReportedError(original) so
        //       downstream skips re-reporting.

        function buildCrashTestContainer(
            controllerClass: ServiceConstructor<object>,
            handlerClass: ServiceConstructor<object>
        ): ServiceContainer
        {
            const methodParameters = new Map([
                ["index", [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })]],
            ]);
            const container = buildContainerWithControllerMetadata(controllerClass, methodParameters);
            container.registerFrameworkSingleton(controllerClass, new (controllerClass as new () => object)() as object);
            container.registerFrameworkSingleton(handlerClass, new (handlerClass as new () => object)() as object);
            return container;
        }

        test("handler.report() crash → invoker throws the raw original exception (NOT wrapped) so downstream reports it", async () => {
            class CrashingReportHandler extends ControllerExceptionHandler
            {
                public override report(_error: unknown, _context: Context): ExceptionReport
                {
                    throw new Error("report() itself blew up");
                }

                public override async render(_error: unknown, context: Context): Promise<HttpResponse | null>
                {
                    // This must never run — report() crashed first.
                    return context.response.json({ should_not_render: true }, 500);
                }
            }

            class OrderController extends Controller
            {
                protected static override exceptionHandler = CrashingReportHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new NotFoundException("Order 42 not found.");
                }
            }

            const container = buildCrashTestContainer(OrderController, CrashingReportHandler);
            const invoker = new ControllerActionInvoker(container);
            const installed = installCapturingLogger();

            try
            {
                let caughtError: unknown;

                try
                {
                    await invoker.invoke(
                        createActionReference(OrderController, "index"),
                        createRequestContext("/orders/42"),
                        container.createRequestScopedInstanceStore(),
                        new ScopeOutcomeRecorder()
                    );
                }
                catch (error)
                {
                    caughtError = error;
                }

                await log().flush();

                // The original NotFoundException escalates RAW — not wrapped
                // in AlreadyReportedError — because the handler's report()
                // crashed before it could log. Downstream layers must
                // report this themselves (normal flow), so AlreadyReported
                // would be the wrong signal.
                expect(caughtError).toBeInstanceOf(NotFoundException);
                expect(caughtError).not.toBeInstanceOf(AlreadyReportedError);
                expect((caughtError as NotFoundException).message).toBe("Order 42 not found.");

                // The handler crash itself is captured at ERROR on the HTTP
                // channel so the buggy handler is visible to operators.
                // Asserting on the distinctive message rules out the test
                // passing for the wrong reason if a different ERROR fires
                // elsewhere in the flow.
                const crashRecords = installed.transport.records().filter(
                    (r) => r.message === "Per-controller exception handler crashed — escalating the original exception."
                );
                expect(crashRecords).toHaveLength(1);
                expect(crashRecords[0]?.level).toBe(LogLevel.ERROR);
                expect(crashRecords[0]?.channel).toBe("HTTP");
                expect(String(crashRecords[0]?.context.handler)).toBe("CrashingReportHandler");
                expect(String(crashRecords[0]?.context.handlerCrash)).toBe("report() itself blew up");
                expect(String(crashRecords[0]?.context.originalError)).toBe("Order 42 not found.");
            }
            finally
            {
                installed.restore();
            }
        });

        test("handler.render() crash (with report() already succeeded) → invoker throws AlreadyReportedError wrapping the original so downstream skips re-reporting", async () => {
            class CrashingRenderHandler extends ControllerExceptionHandler
            {
                public override report(_error: unknown, _context: Context): ExceptionReport
                {
                    // report() returns cleanly — the original IS considered
                    // reported. Use an info-level entry with a distinctive
                    // message so we can later assert "report() ran exactly
                    // once and was THIS handler's report".
                    return ExceptionReport.info("CrashingRenderHandler.report() ran.");
                }

                public override async render(_error: unknown, _context: Context): Promise<HttpResponse | null>
                {
                    throw new Error("render() itself blew up");
                }
            }

            class OrderController extends Controller
            {
                protected static override exceptionHandler = CrashingRenderHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new NotFoundException("Order 99 not found.");
                }
            }

            const container = buildCrashTestContainer(OrderController, CrashingRenderHandler);
            const invoker = new ControllerActionInvoker(container);
            const installed = installCapturingLogger();

            try
            {
                let caughtError: unknown;

                try
                {
                    await invoker.invoke(
                        createActionReference(OrderController, "index"),
                        createRequestContext("/orders/99"),
                        container.createRequestScopedInstanceStore(),
                        new ScopeOutcomeRecorder()
                    );
                }
                catch (error)
                {
                    caughtError = error;
                }

                await log().flush();

                // The original NotFoundException escalates wrapped in
                // AlreadyReportedError because report() ran cleanly before
                // the crash. Downstream layers must skip their report — the
                // single-log-entry rule says exactly one log entry per
                // exception across all layers.
                expect(caughtError).toBeInstanceOf(AlreadyReportedError);
                expect((caughtError as AlreadyReportedError).original).toBeInstanceOf(NotFoundException);
                expect(((caughtError as AlreadyReportedError).original as NotFoundException).message)
                    .toBe("Order 99 not found.");

                const records = installed.transport.records();

                // report() ran exactly once, before the render() crash.
                // Asserting on the distinctive message pins this to THIS
                // handler's report rather than some other log entry.
                const reportRecords = records.filter(
                    (r) => r.message === "CrashingRenderHandler.report() ran."
                );
                expect(reportRecords).toHaveLength(1);

                // The handler crash itself is also logged separately so
                // operators see the bug.
                const crashRecords = records.filter(
                    (r) => r.message === "Per-controller exception handler crashed — escalating the original exception."
                );
                expect(crashRecords).toHaveLength(1);
                expect(crashRecords[0]?.level).toBe(LogLevel.ERROR);
                expect(String(crashRecords[0]?.context.handler)).toBe("CrashingRenderHandler");
                expect(String(crashRecords[0]?.context.handlerCrash)).toBe("render() itself blew up");
            }
            finally
            {
                installed.restore();
            }
        });

        test("handler resolve() failure (e.g. DI factory throws) → invoker throws the raw original exception (NOT wrapped) so downstream reports it", async () => {
            // The resolve() call inside ControllerActionInvoker is what gives
            // the per-controller handler an instance to call. If resolution
            // itself throws — a misconfigured DI binding, a factory that
            // raises, a missing constructor parameter the AST extractor
            // never saw — the handler never produces a response. That's
            // morally identical to a handler crash, and the safety net's
            // contract requires the SAME escalation: log the failure with
            // the resolve error in handlerCrash, then escalate the ORIGINAL
            // exception so the global + framework default layers can still
            // render the user's intended response shape.
            //
            // This case is distinct from report()/render() crashing because
            // report() never runs — so the escalated exception must be raw
            // (NOT wrapped in AlreadyReportedError); the framework default
            // is responsible for the single log entry on the original.
            //
            // The fixture uses registerFrameworkSingletonFactory with a
            // factory that throws — the closest production-realistic
            // analogue of a DI failure, and the cleanest way to force
            // resolve() to fail at the exact site the safety net protects.

            class ResolveFailingHandler extends ControllerExceptionHandler
            {
                public override report(_error: unknown, _context: Context): ExceptionReport
                {
                    // Unreachable — resolve() throws before this can run.
                    return ExceptionReport.suppress();
                }
            }

            class OrderController extends Controller
            {
                protected static override exceptionHandler = ResolveFailingHandler;

                public async index(_context: Context): Promise<HttpResponse>
                {
                    throw new NotFoundException("Order 7 not found.");
                }
            }

            const methodParameters = new Map([
                ["index", [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })]],
            ]);
            const container = buildContainerWithControllerMetadata(OrderController, methodParameters);
            container.registerFrameworkSingleton(OrderController, new OrderController());

            // Register the handler via a factory that throws — the
            // realistic "DI miswiring / constructor failure" failure mode.
            // Cannot use registerFrameworkSingleton (which pre-instantiates),
            // because that would surface the crash at registration time
            // rather than at resolve time.
            container.registerFrameworkSingletonFactory(
                ResolveFailingHandler as never,
                () => { throw new Error("Handler factory blew up during resolve"); },
                "ResolveFailingHandler"
            );

            const invoker = new ControllerActionInvoker(container);
            const installed = installCapturingLogger();

            try
            {
                let caughtError: unknown;

                try
                {
                    await invoker.invoke(
                        createActionReference(OrderController, "index"),
                        createRequestContext("/orders/7"),
                        container.createRequestScopedInstanceStore(),
                        new ScopeOutcomeRecorder()
                    );
                }
                catch (error)
                {
                    caughtError = error;
                }

                await log().flush();

                // Resolve failure happens BEFORE report() can run, so the
                // original escalates RAW — not wrapped in
                // AlreadyReportedError. Asserting on both the instance
                // and the absence of the wrapper pins the failure path:
                // a regression where the resolve crash replaced the
                // original would fail the instanceof check; a regression
                // where the original was incorrectly wrapped would fail
                // the not.toBeInstanceOf check.
                expect(caughtError).toBeInstanceOf(NotFoundException);
                expect(caughtError).not.toBeInstanceOf(AlreadyReportedError);
                expect((caughtError as NotFoundException).message).toBe("Order 7 not found.");

                // Crash log fired with the resolve error in handlerCrash.
                // The distinctive message is what proves THIS code path
                // (the safety net's catch) wrote the entry — not some
                // other ERROR happening to fire elsewhere.
                const crashRecords = installed.transport.records().filter(
                    (r) => r.message === "Per-controller exception handler crashed — escalating the original exception."
                );
                expect(crashRecords).toHaveLength(1);
                expect(crashRecords[0]?.level).toBe(LogLevel.ERROR);
                expect(crashRecords[0]?.channel).toBe("HTTP");
                expect(String(crashRecords[0]?.context.handler)).toBe("ResolveFailingHandler");
                expect(String(crashRecords[0]?.context.handlerCrash)).toBe("Handler factory blew up during resolve");
                expect(String(crashRecords[0]?.context.originalError)).toBe("Order 7 not found.");
            }
            finally
            {
                installed.restore();
            }
        });
    });
});
