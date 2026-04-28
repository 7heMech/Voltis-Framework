import { describe, expect, test } from "bun:test";
import { ClassMetadataSerialiser } from "@voltis/modules/Container/Cache/ClassMetadataSerialiser";
import {
    createTestClassMetadata,
    createTestParameterMetadata,
} from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ClassExportKind } from "@voltis/modules/Container/Types/ClassMetadata";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";

describe("ClassMetadataSerialiser", () => {
    describe("serialise then deserialise roundtrip", () => {
        test("preserves top-level class fields", () => {
            const serialiser = new ClassMetadataSerialiser();
            const original = createTestClassMetadata({
                className: "OrderService",
                filePath: "modules/Orders/Application/OrderService.ts",
            });

            const roundTripped = serialiser.deserialise(serialiser.serialise(original));

            expect(roundTripped.className).toBe(original.className);
            expect(roundTripped.classKey).toBe(original.classKey);
            expect(roundTripped.filePath).toBe(original.filePath);
            expect(roundTripped.exportKind).toBe(original.exportKind);
            expect(roundTripped.registryNamedExportIdentifier).toBe(
                original.registryNamedExportIdentifier
            );
        });

        test("preserves registryNamedExportIdentifier when it differs from className", () => {
            const serialiser = new ClassMetadataSerialiser();
            const original = createTestClassMetadata({
                className: "Foo",
                registryNamedExportIdentifier: "PublicFoo",
            });

            const roundTripped = serialiser.deserialise(serialiser.serialise(original));

            expect(roundTripped.registryNamedExportIdentifier).toBe("PublicFoo");
        });

        test("preserves exportKind including default export", () => {
            const serialiser = new ClassMetadataSerialiser();
            const original = createTestClassMetadata({
                className: "DefaultThing",
                exportKind: ClassExportKind.DEFAULT,
            });

            const roundTripped = serialiser.deserialise(serialiser.serialise(original));

            expect(roundTripped.exportKind).toBe(ClassExportKind.DEFAULT);
        });

        test("preserves constructor parameters including every flag", () => {
            const serialiser = new ClassMetadataSerialiser();
            const constructorParameters: readonly ParameterMetadata[] = [
                createTestParameterMetadata({
                    name: "repository",
                    declaredTypeName: "OrderRepositoryInterface",
                    dependencyKey: "modules/Orders/Infrastructure/Persistence/Contracts/OrderRepositoryInterface.ts#OrderRepositoryInterface",
                }),
                createTestParameterMetadata({
                    name: "retries",
                    declaredTypeName: "number",
                    isPrimitive: true,
                    isOptional: true,
                }),
                createTestParameterMetadata({
                    name: "customExtra",
                    declaredTypeName: null,
                    isOptional: true,
                }),
            ];
            const original = createTestClassMetadata({
                className: "OrderProcessor",
                constructorParameters: constructorParameters,
            });

            const roundTripped = serialiser.deserialise(serialiser.serialise(original));

            expect(roundTripped.constructorParameters).toEqual(constructorParameters);
        });

        test("preserves method parameters keyed by method name", () => {
            const serialiser = new ClassMetadataSerialiser();
            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                [
                    "index",
                    [
                        createTestParameterMetadata({ name: "context", declaredTypeName: "Context" }),
                    ],
                ],
                [
                    "show",
                    [
                        createTestParameterMetadata({ name: "context", declaredTypeName: "Context" }),
                        createTestParameterMetadata({
                            name: "id",
                            declaredTypeName: "string",
                            isPrimitive: true,
                        }),
                    ],
                ],
            ]);
            const original = createTestClassMetadata({
                className: "CalendarController",
                methodParameters: methodParameters,
            });

            const roundTripped = serialiser.deserialise(serialiser.serialise(original));

            expect([...roundTripped.methodParameters.keys()].sort()).toEqual(["index", "show"]);
            expect(roundTripped.methodParameters.get("index")).toEqual(methodParameters.get("index"));
            expect(roundTripped.methodParameters.get("show")).toEqual(methodParameters.get("show"));
        });
    });

    describe("edge cases", () => {
        test("handles a class with an empty constructor and no method parameters", () => {
            const serialiser = new ClassMetadataSerialiser();
            const original = createTestClassMetadata({ className: "Empty" });

            const serialised = serialiser.serialise(original);
            const roundTripped = serialiser.deserialise(serialised);

            expect(serialised.constructorParameters).toEqual([]);
            expect(serialised.methodParameters).toEqual([]);
            expect(roundTripped.constructorParameters).toEqual([]);
            expect(roundTripped.methodParameters.size).toBe(0);
        });

        test("preserves null declaredTypeName and null dependencyKey", () => {
            const serialiser = new ClassMetadataSerialiser();
            const destructuredParameter = createTestParameterMetadata({
                name: "<destructured>",
                declaredTypeName: null,
                dependencyKey: null,
            });
            const original = createTestClassMetadata({
                className: "DestructuredCtorClass",
                constructorParameters: [destructuredParameter],
            });

            const roundTripped = serialiser.deserialise(serialiser.serialise(original));

            expect(roundTripped.constructorParameters[0]).toEqual(destructuredParameter);
        });
    });
});
