import { describe, expect, spyOn, test } from "bun:test";
import { DependencyResolver } from "@voltis/modules/Container/DependencyResolver";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";
import {
    createTestClassMetadata,
    createTestParameterMetadata,
    createTestServiceContainer,
    createTestServiceContainerWith,
} from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

describe("InvocationParameterResolver", () => {
    describe("resolveMethodParameters", () => {
        test("returns null (metadata missing) when the class has no recorded parameters for the requested method", async () => {
            const container = createTestServiceContainerWith();
            const invocationParameterResolver = container.getInvocationParameterResolver();

            const ownerClassMetadata = createTestClassMetadata({
                className: "EmptyController",
            });

            const resolvedArguments = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "index",
                frameworkParameterProvider: () => undefined,
            });

            expect(resolvedArguments).toBeNull();
        });

        test("distinguishes a zero-parameter method ([]) from a missing method entry (null)", async () => {
            // The resolver must not conflate "method exists and takes no arguments" with
            // "method is absent from the class metadata" — the caller's fallback policy
            // depends on the distinction (e.g. ControllerActionInvoker falls back to
            // [context] only for the missing case).
            const container = createTestServiceContainerWith();
            const invocationParameterResolver = container.getInvocationParameterResolver();

            const methodParameters = new Map<string, readonly ParameterMetadata[]>([["declared", []]]);
            const ownerClassMetadata = createTestClassMetadata({
                className: "MixedController",
                methodParameters: methodParameters,
            });

            const declaredResult = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "declared",
                frameworkParameterProvider: () => undefined,
            });
            const inheritedResult = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "inheritedFromBase",
                frameworkParameterProvider: () => undefined,
            });

            expect(declaredResult).toEqual([]);
            expect(inheritedResult).toBeNull();
        });

        test("returns an empty array when the method exists in metadata with no parameters", async () => {
            const container = createTestServiceContainerWith();
            const invocationParameterResolver = container.getInvocationParameterResolver();

            const methodParameters = new Map<string, readonly ParameterMetadata[]>([["index", []]]);
            const ownerClassMetadata = createTestClassMetadata({
                className: "NoArgController",
                methodParameters: methodParameters,
            });

            const resolvedArguments = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "index",
                frameworkParameterProvider: () => undefined,
            });

            expect(resolvedArguments).toEqual([]);
        });

        test("uses the framework-provided value when the provider returns something defined", async () => {
            const container = createTestServiceContainerWith();
            const invocationParameterResolver = container.getInvocationParameterResolver();

            const parameter = createTestParameterMetadata({
                name: "context",
                declaredTypeName: "Context",
            });
            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                ["index", [parameter]],
            ]);
            const ownerClassMetadata = createTestClassMetadata({
                className: "CalendarController",
                methodParameters: methodParameters,
            });

            const providedValue = { marker: "framework-context" };

            const resolvedArguments = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "index",
                frameworkParameterProvider: () => providedValue,
            });

            expect(resolvedArguments).toEqual([providedValue]);
        });

        test("falls back to the dependency resolver when the framework provider returns undefined", async () => {
            const container = createTestServiceContainerWith();
            const invocationParameterResolver = container.getInvocationParameterResolver();

            // Optional primitive: the resolver returns undefined without throwing, which
            // is the correct delegation outcome for an optional parameter with no
            // framework-provided value. The test exercises the delegation path itself,
            // not any specific primitive semantics — required primitives now throw at
            // the resolver, so they are covered by their own dedicated test below.
            const optionalPrimitiveParameter = createTestParameterMetadata({
                name: "label",
                declaredTypeName: "string",
                isPrimitive: true,
                isOptional: true,
            });
            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                ["run", [optionalPrimitiveParameter]],
            ]);
            const ownerClassMetadata = createTestClassMetadata({
                className: "Runner",
                methodParameters: methodParameters,
            });

            const resolvedArguments = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "run",
                frameworkParameterProvider: () => undefined,
            });

            expect(resolvedArguments).toEqual([undefined]);
        });

        // Regression for the bug where DependencyResolver.resolveParameter silently
        // returned undefined for required primitives — the validator caught this at boot
        // for classes reachable from explicit class bindings, but method parameters are
        // invoked via a separate path (InvocationParameterResolver) that bypassed that
        // validation. Controllers declaring a required primitive method param (e.g.
        // `show(context: Context, id: string)`) would silently receive undefined for the
        // primitive, corrupting the invocation with no error. The resolver must now throw
        // so the mistake is visible at the exact invocation site.
        test("throws when the framework provider returns undefined for a required primitive parameter", async () => {
            const container = createTestServiceContainerWith();
            const invocationParameterResolver = container.getInvocationParameterResolver();

            const requiredPrimitiveParameter = createTestParameterMetadata({
                name: "id",
                declaredTypeName: "string",
                isPrimitive: true,
                isOptional: false,
            });
            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                ["show", [requiredPrimitiveParameter]],
            ]);
            const ownerClassMetadata = createTestClassMetadata({
                className: "ShowController",
                methodParameters: methodParameters,
            });

            await expect(invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "show",
                frameworkParameterProvider: () => undefined,
            })).rejects.toThrow(/Cannot resolve required primitive parameter 'id: string' of 'ShowController'/);
        });

        test("preserves parameter order across mixed framework-provided and DI-resolved sources", async () => {
            const container = createTestServiceContainerWith();
            const invocationParameterResolver = container.getInvocationParameterResolver();

            const parameterOne = createTestParameterMetadata({
                name: "first",
                declaredTypeName: "Context",
            });
            // Optional primitive so the middle slot legitimately resolves to undefined
            // via the optional-primitive branch; a required primitive would now throw.
            const parameterTwo = createTestParameterMetadata({
                name: "second",
                declaredTypeName: "number",
                isPrimitive: true,
                isOptional: true,
            });
            const parameterThree = createTestParameterMetadata({
                name: "third",
                declaredTypeName: "Context",
            });
            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                ["handle", [parameterOne, parameterTwo, parameterThree]],
            ]);
            const ownerClassMetadata = createTestClassMetadata({
                className: "Handler",
                methodParameters: methodParameters,
            });

            const resolvedArguments = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "handle",
                frameworkParameterProvider: (parameter) => {
                    if (parameter.declaredTypeName === "Context")
                    {
                        return { marker: parameter.name };
                    }

                    return undefined;
                },
            });

            expect(resolvedArguments).toEqual([
                { marker: "first" },
                undefined,
                { marker: "third" },
            ]);
        });

        test("resolves a framework singleton factory service declared as a method parameter", async () => {
            class MethodInjectedFrameworkService
            {
                public readonly identity = "framework-singleton-via-method";
            }

            const container = createTestServiceContainer();
            container.registerFrameworkSingletonFactory(
                MethodInjectedFrameworkService,
                () => new MethodInjectedFrameworkService(),
                "MethodInjectedFrameworkService"
            );

            const invocationParameterResolver = container.getInvocationParameterResolver();

            const parameter = createTestParameterMetadata({
                name: "service",
                declaredTypeName: "MethodInjectedFrameworkService",
            });
            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                ["execute", [parameter]],
            ]);
            const ownerClassMetadata = createTestClassMetadata({
                className: "ActionHandler",
                methodParameters: methodParameters,
            });

            const resolvedArguments = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "execute",
                frameworkParameterProvider: () => undefined,
            });

            expect(resolvedArguments).toHaveLength(1);
            expect(resolvedArguments?.[0]).toBeInstanceOf(MethodInjectedFrameworkService);
            expect((resolvedArguments?.[0] as MethodInjectedFrameworkService).identity).toBe(
                "framework-singleton-via-method"
            );
        });

        test("returns the same singleton instance across two method invocations", async () => {
            class MethodSingletonService
            {
                public readonly id = Math.random();
            }

            const container = createTestServiceContainer();
            container.registerFrameworkSingletonFactory(
                MethodSingletonService,
                () => new MethodSingletonService(),
                "MethodSingletonService"
            );

            const invocationParameterResolver = container.getInvocationParameterResolver();

            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                [
                    "handle",
                    [createTestParameterMetadata({ name: "service", declaredTypeName: "MethodSingletonService" })],
                ],
            ]);
            const ownerClassMetadata = createTestClassMetadata({
                className: "RepeatHandler",
                methodParameters: methodParameters,
            });

            const firstCall = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "handle",
                frameworkParameterProvider: () => undefined,
            });
            const secondCall = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "handle",
                frameworkParameterProvider: () => undefined,
            });

            expect(firstCall?.[0]).toBe(secondCall?.[0]);
        });

        test("resolves a transient framework factory service — returns a fresh instance on every method invocation", async () => {
            class MethodTransientService
            {
                public readonly id = Math.random();
            }

            const container = createTestServiceContainer();
            container.registerFrameworkTransientFactory(
                MethodTransientService,
                () => new MethodTransientService(),
                "MethodTransientService"
            );

            const invocationParameterResolver = container.getInvocationParameterResolver();

            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                [
                    "handle",
                    [createTestParameterMetadata({ name: "service", declaredTypeName: "MethodTransientService" })],
                ],
            ]);
            const ownerClassMetadata = createTestClassMetadata({
                className: "TransientHandler",
                methodParameters: methodParameters,
            });

            const firstCall = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "handle",
                frameworkParameterProvider: () => undefined,
            });
            const secondCall = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "handle",
                frameworkParameterProvider: () => undefined,
            });

            expect(firstCall?.[0]).toBeInstanceOf(MethodTransientService);
            expect(secondCall?.[0]).toBeInstanceOf(MethodTransientService);
            expect(firstCall?.[0]).not.toBe(secondCall?.[0]);
        });

        test("resolves a request-scoped framework factory service using the supplied request store", async () => {
            class MethodRequestScopedService
            {
                public readonly id = Math.random();
            }

            const container = createTestServiceContainer();
            container.registerFrameworkRequestScopedFactory(
                MethodRequestScopedService,
                () => new MethodRequestScopedService(),
                "MethodRequestScopedService"
            );

            const invocationParameterResolver = container.getInvocationParameterResolver();

            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                [
                    "handle",
                    [createTestParameterMetadata({ name: "service", declaredTypeName: "MethodRequestScopedService" })],
                ],
            ]);
            const ownerClassMetadata = createTestClassMetadata({
                className: "ScopedHandler",
                methodParameters: methodParameters,
            });

            const storeA = new RequestScopedInstanceStore();
            const storeB = new RequestScopedInstanceStore();

            const fromA1 = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "handle",
                frameworkParameterProvider: () => undefined,
                requestScopedInstanceStore: storeA,
            });
            const fromA2 = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "handle",
                frameworkParameterProvider: () => undefined,
                requestScopedInstanceStore: storeA,
            });
            const fromB = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "handle",
                frameworkParameterProvider: () => undefined,
                requestScopedInstanceStore: storeB,
            });

            // Same store → same instance
            expect(fromA1?.[0]).toBe(fromA2?.[0]);
            // Different store → different instance
            expect(fromA1?.[0]).not.toBe(fromB?.[0]);
        });

        test("resolves mixed framework-provided (context) and framework factory parameters in the correct order", async () => {
            class FrameworkAuditLogger
            {
                public readonly identity = "audit-logger";
            }

            const container = createTestServiceContainer();
            container.registerFrameworkSingletonFactory(
                FrameworkAuditLogger,
                () => new FrameworkAuditLogger(),
                "FrameworkAuditLogger"
            );

            const invocationParameterResolver = container.getInvocationParameterResolver();

            const contextParameter = createTestParameterMetadata({
                name: "context",
                declaredTypeName: "Context",
            });
            const serviceParameter = createTestParameterMetadata({
                name: "auditLogger",
                declaredTypeName: "FrameworkAuditLogger",
            });
            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                ["store", [contextParameter, serviceParameter]],
            ]);
            const ownerClassMetadata = createTestClassMetadata({
                className: "StoreController",
                methodParameters: methodParameters,
            });

            const fakeContext = { marker: "request-context" };

            const resolvedArguments = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "store",
                frameworkParameterProvider: (parameter) => {
                    if (parameter.declaredTypeName === "Context")
                    {
                        return fakeContext;
                    }

                    return undefined;
                },
            });

            expect(resolvedArguments).toHaveLength(2);
            expect(resolvedArguments?.[0]).toBe(fakeContext);
            expect(resolvedArguments?.[1]).toBeInstanceOf(FrameworkAuditLogger);
        });

        test("delegates unresolved parameters to the dependency resolver exactly once per parameter", async () => {
            const container = createTestServiceContainerWith();
            const invocationParameterResolver = container.getInvocationParameterResolver();
            const dependencyResolver = (container as unknown as {
                dependencyResolver: DependencyResolver;
            }).dependencyResolver;

            // Optional primitive so both delegations resolve cleanly — a required
            // primitive would throw on the first delegation and the spy would only
            // record one call, breaking the "exactly once per parameter" assertion.
            const primitiveParameter = createTestParameterMetadata({
                name: "value",
                declaredTypeName: "string",
                isPrimitive: true,
                isOptional: true,
            });
            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                ["exec", [primitiveParameter, primitiveParameter]],
            ]);
            const ownerClassMetadata = createTestClassMetadata({
                className: "Exec",
                methodParameters: methodParameters,
            });

            const resolverSpy = spyOn(dependencyResolver, "resolveInvocationParameter");

            await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "exec",
                frameworkParameterProvider: () => undefined,
            });

            expect(resolverSpy).toHaveBeenCalledTimes(2);
            resolverSpy.mockRestore();
        });
    });
});
