import { describe, expect, test } from "bun:test";

import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import type { Context } from "#voltis/modules/Http/Context";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { HttpExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/HttpExceptionHandler";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { RequestScopedTransformDependencyError } from "#voltis/modules/Http/Inputs/Transforms/Errors/RequestScopedTransformDependencyError";
import type { InputTransform } from "#voltis/modules/Http/Inputs/Transforms/InputTransform";
import { InputTransformGlobalRegistry } from "#voltis/modules/Http/Inputs/Transforms/InputTransformGlobalRegistry";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "#voltis/modules/Http/Routing/Router";
import {
    createTestClassMetadata,
    createTestParameterMetadata,
    createTestServiceContainer,
    createTestServiceContainerWith,
} from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "#voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createRequestContext } from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";

/**
 * The runner the HTTP kernel arms each request with: it resolves the
 * global input transforms, leaves out the ones a matched route opts out
 * of, and composes the rest into one runner the request applies when its
 * body is parsed, each transform in declaration order over the result of
 * the one before. With no transform left, no runner is armed and the body
 * reads as sent. How the request applies an armed runner is the body
 * suites' to pin; this suite owns what the kernel arms.
 *
 * It also pins which services a transform the kernel builds may take.
 * A transform is built once and kept for the life of the application,
 * so one that took a request-scoped service would share it between
 * requests: the kernel builds transforms inside the request's scope,
 * where that is refused.
 */

/** Appends its letter to the body's `value`, so the order transforms ran in reads off the result. */
abstract class AppendingTransform implements InputTransform
{
    protected abstract readonly letter: string;

    public apply(input: unknown): unknown
    {
        const body = input as { value: string };

        body.value = `${body.value}${this.letter}`;
        return body;
    }
}

class AppendA extends AppendingTransform
{
    protected readonly letter: string = "a";
}

class AppendB extends AppendingTransform
{
    protected readonly letter: string = "b";
}

/** A container that resolves both transforms, as a booted application's does. */
function containerWithTransforms(): ServiceContainer
{
    const container = createTestServiceContainer();
    container.registerFrameworkSingleton(AppendA, new AppendA());
    container.registerFrameworkSingleton(AppendB, new AppendB());

    return container;
}

/** What the handler reads from the JSON body `{ value: "x" }`, under the given global transforms and route. */
async function bodyValueReadBy(
    registry: InputTransformGlobalRegistry,
    configureRoute: (router: Router) => void
): Promise<unknown>
{
    const container = containerWithTransforms();
    const router = new Router();

    configureRoute(router);
    router.compile(container);

    const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
        serviceContainer: container,
        inputTransformGlobalRegistry: registry,
    });

    const response = await kernel.handle(createRequestContext("/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "x" }),
    }));

    return ((await response.json()) as { read: unknown }).read;
}

describe("the input-transform runner the HTTP kernel arms", () => {
    test("applies each global transform in declaration order when the body is parsed", async () => {
        const registry = new InputTransformGlobalRegistry().registerInputTransforms(AppendA, AppendB);

        const read = await bodyValueReadBy(registry, (router) => {
            router.post("/items", async (context) => context.response.json({ read: (await context.request.json() as { value: string }).value }));
        });

        expect(read).toBe("xab");
    });

    test("the declaration order is the order applied: the same transforms declared the other way round run the other way round", async () => {
        const registry = new InputTransformGlobalRegistry().registerInputTransforms(AppendB, AppendA);

        const read = await bodyValueReadBy(registry, (router) => {
            router.post("/items", async (context) => context.response.json({ read: (await context.request.json() as { value: string }).value }));
        });

        expect(read).toBe("xba");
    });

    test("a transform the matched route opts out of is left out of the runner, and the rest still run", async () => {
        const registry = new InputTransformGlobalRegistry().registerInputTransforms(AppendA, AppendB);

        const read = await bodyValueReadBy(registry, (router) => {
            router.post("/items", async (context) => context.response.json({ read: (await context.request.json() as { value: string }).value }))
                .withoutInputTransform(AppendA);
        });

        expect(read).toBe("xb");
    });

    test("with no transform left — none declared, or every one opted out — the body reads exactly as sent", async () => {
        const noneDeclared = await bodyValueReadBy(new InputTransformGlobalRegistry(), (router) => {
            router.post("/items", async (context) => context.response.json({ read: (await context.request.json() as { value: string }).value }));
        });
        const allOptedOut = await bodyValueReadBy(new InputTransformGlobalRegistry().registerInputTransforms(AppendA, AppendB), (router) => {
            router.post("/items", async (context) => context.response.json({ read: (await context.request.json() as { value: string }).value }))
                .withoutInputTransform(AppendA, AppendB);
        });

        expect(noneDeclared).toBe("x");
        expect(allOptedOut).toBe("x");
    });

    test("the form view of a body is transformed by the same runner", async () => {
        const container = containerWithTransforms();
        const router = new Router();

        router.post("/items", async (context) => context.response.json({ read: (await context.request.body.all())["value"] }));
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
            inputTransformGlobalRegistry: new InputTransformGlobalRegistry().registerInputTransforms(AppendA),
        });

        const response = await kernel.handle(createRequestContext("/items", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: "value=x",
        }));

        expect(await response.json()).toEqual({ read: "xa" });
    });
});

describe("the dependencies of a transform the HTTP kernel builds", () => {
    /** Per-request state, of the kind a request-scoped registration exists for. */
    class VisitCounter
    {
        public visits: number = 0;
    }

    /** A service that lives as long as the application, which a transform may take. */
    class SuffixPolicy
    {
        public suffix(): string
        {
            return "!";
        }
    }

    /** A transform whose constructor takes one service, registered as each case needs. */
    class SuffixingTransform implements InputTransform
    {
        public constructor(private readonly dependency: { suffix?: () => string })
        {
        }

        public apply(input: unknown): unknown
        {
            const body = input as { value: string };

            body.value = `${body.value}${this.dependency.suffix?.() ?? ""}`;
            return body;
        }
    }

    /** A container that knows `SuffixingTransform` through the dependency map, its one parameter typed as `dependencyTypeName`. */
    function containerWithSuffixingTransform(dependencyTypeName: string): ServiceContainer
    {
        return createTestServiceContainerWith({
            classMetadataEntries: [
                createTestClassMetadata({
                    className: "SuffixingTransform",
                    constructorParameters: [
                        createTestParameterMetadata({ name: "dependency", declaredTypeName: dependencyTypeName }),
                    ],
                }),
            ],
        });
    }

    test("a transform whose constructor takes a request-scoped service fails every request that runs it, and never keeps that service for later requests", async () => {
        // Regression: a transform is built once and kept for the life of the
        // application, and it was resolved with no store, so a request-scoped
        // service in its constructor was built once, kept with it and shared
        // by every request after the first.
        const transformFailuresSeen: unknown[] = [];
        let visitCountersBuilt = 0;

        class RecordTransformFailureHandler extends HttpExceptionHandler
        {
            public static readonly displayName = "RecordTransformFailureHandler";

            public override report(_error: unknown, _context: Context): ExceptionReport
            {
                return ExceptionReport.suppress();
            }

            public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
            {
                transformFailuresSeen.push(error);

                return context.response.json({ failed: true }, HttpStatus.INTERNAL_SERVER_ERROR);
            }
        }

        const container = containerWithSuffixingTransform("VisitCounter");
        container.bindFactoryRequestScoped("VisitCounter", () => {
            visitCountersBuilt += 1;
            return new VisitCounter();
        });

        const router = new Router();
        router.post("/items", async (context) => context.response.json({ read: (await context.request.json() as { value: string }).value }));
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
            inputTransformGlobalRegistry: new InputTransformGlobalRegistry().registerInputTransforms(SuffixingTransform),
            exceptionHandlers: [
                { exceptions: [RequestScopedTransformDependencyError], handler: RecordTransformFailureHandler },
            ],
        });

        const sendItem = function(): Promise<Response>
        {
            return kernel.handle(createRequestContext("/items", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ value: "x" }),
            }));
        };

        const firstResponse = await sendItem();
        const secondResponse = await sendItem();

        expect(firstResponse.status).toBe(500);
        expect(secondResponse.status).toBe(500);
        expect(visitCountersBuilt).toBe(0);
        expect(transformFailuresSeen).toHaveLength(2);

        const firstFailure = transformFailuresSeen[0];

        if (!(firstFailure instanceof RequestScopedTransformDependencyError))
        {
            throw new Error(`Expected a RequestScopedTransformDependencyError, but the handler was given: ${String(firstFailure)}`);
        }

        expect(firstFailure.transformName).toBe("SuffixingTransform");
        expect(firstFailure.requestScopedLabel).toBe("factory:string:VisitCounter");
    });

    test("a transform whose constructor takes a singleton is built inside the request and applied", async () => {
        const container = containerWithSuffixingTransform("SuffixPolicy");
        container.bindFactorySingleton("SuffixPolicy", () => new SuffixPolicy());

        const router = new Router();
        router.post("/items", async (context) => context.response.json({ read: (await context.request.json() as { value: string }).value }));
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, {
            serviceContainer: container,
            inputTransformGlobalRegistry: new InputTransformGlobalRegistry().registerInputTransforms(SuffixingTransform),
        });

        const response = await kernel.handle(createRequestContext("/items", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ value: "x" }),
        }));

        expect(await response.json()).toEqual({ read: "x!" });
    });
});
