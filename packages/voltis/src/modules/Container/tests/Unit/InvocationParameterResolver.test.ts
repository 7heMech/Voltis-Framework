import { describe, expect, spyOn, test } from "bun:test";
import { DependencyResolver } from "@voltis/modules/Container/DependencyResolver";
import { InvocationParameterResolver } from "@voltis/modules/Container/InvocationParameterResolver";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";
import {
    createTestClassMetadata,
    createTestParameterMetadata,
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

            const arguments_ = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "index",
                frameworkParameterProvider: () => undefined,
            });

            expect(arguments_).toBeNull();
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

            const arguments_ = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "index",
                frameworkParameterProvider: () => undefined,
            });

            expect(arguments_).toEqual([]);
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

            const arguments_ = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "index",
                frameworkParameterProvider: () => providedValue,
            });

            expect(arguments_).toEqual([providedValue]);
        });

        test("falls back to the dependency resolver when the framework provider returns undefined", async () => {
            const container = createTestServiceContainerWith();
            const invocationParameterResolver = container.getInvocationParameterResolver();

            const primitiveParameter = createTestParameterMetadata({
                name: "label",
                declaredTypeName: "string",
                isPrimitive: true,
            });
            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                ["run", [primitiveParameter]],
            ]);
            const ownerClassMetadata = createTestClassMetadata({
                className: "Runner",
                methodParameters: methodParameters,
            });

            const arguments_ = await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: ownerClassMetadata,
                methodName: "run",
                frameworkParameterProvider: () => undefined,
            });

            expect(arguments_).toEqual([undefined]);
        });

        test("preserves parameter order across mixed framework-provided and DI-resolved sources", async () => {
            const container = createTestServiceContainerWith();
            const invocationParameterResolver = container.getInvocationParameterResolver();

            const parameterOne = createTestParameterMetadata({
                name: "first",
                declaredTypeName: "Context",
            });
            const parameterTwo = createTestParameterMetadata({
                name: "second",
                declaredTypeName: "number",
                isPrimitive: true,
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

            const arguments_ = await invocationParameterResolver.resolveMethodParameters({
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

            expect(arguments_).toEqual([
                { marker: "first" },
                undefined,
                { marker: "third" },
            ]);
        });

        test("delegates unresolved parameters to the dependency resolver exactly once per parameter", async () => {
            const container = createTestServiceContainerWith();
            const invocationParameterResolver = container.getInvocationParameterResolver();
            const dependencyResolver = (container as unknown as {
                dependencyResolver: DependencyResolver;
            }).dependencyResolver;

            const primitiveParameter = createTestParameterMetadata({
                name: "value",
                declaredTypeName: "string",
                isPrimitive: true,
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
