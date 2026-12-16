import { describe, expect, test } from "bun:test";
import { CompiledDependencyMapHydrator } from "#voltis/modules/System/CompiledDependencyMapHydrator";
import { dependencyMapCacheSchemaVersion } from "#voltis/modules/Container/Cache/DependencyMapCacheEntry";
import type {
    DependencyMapCacheFile,
    SerialisedClassMetadata,
} from "#voltis/modules/Container/Cache/DependencyMapCacheEntry";
import { ClassExportKind } from "#voltis/modules/Container/Types/ClassMetadata";

function makeSerialisedClass(overrides: Partial<SerialisedClassMetadata> = {}): SerialisedClassMetadata
{
    const className = overrides.className ?? "TestService";
    const filePath = overrides.filePath ?? `modules/Test/${className}.ts`;

    return {
        className: className,
        classKey: overrides.classKey ?? `${filePath}#${className}`,
        filePath: filePath,
        exportKind: overrides.exportKind ?? ClassExportKind.NAMED,
        registryNamedExportIdentifier: overrides.registryNamedExportIdentifier ?? className,
        constructorParameters: overrides.constructorParameters ?? [],
        methodParameters: overrides.methodParameters ?? [],
    };
}

function makePayload(
    classes: readonly SerialisedClassMetadata[],
    basePath = "/app"
): DependencyMapCacheFile
{
    return {
        schemaVersion: dependencyMapCacheSchemaVersion,
        basePath: basePath,
        entries: [
            {
                fileRelativePath: "modules/Test/TestService.ts",
                sha256Hash: "a".repeat(64),
                classMetadata: classes,
            },
        ],
    };
}

describe("CompiledDependencyMapHydrator", () => {
    describe("hydrate", () => {
        test("produces an empty dependency map when the payload has no entries", () => {
            const hydrator = new CompiledDependencyMapHydrator();
            const result = hydrator.hydrate({
                classRegistry: { byClassKey: new Map(), byConstructor: new Map(), moduleEntries: [] },
                dependencyMapPayload: {
                    schemaVersion: dependencyMapCacheSchemaVersion,
                    basePath: "/app",
                    entries: [],
                },
                applicationBasePath: "/app",
            });

            expect(result.dependencyMap.size).toBe(0);
            expect(result.classNameIndex.size).toBe(0);
        });

        test("hydrates a single class from the payload and exposes it in the dependency map", () => {
            const serialisedClass = makeSerialisedClass({ className: "OrderService" });
            const hydrator = new CompiledDependencyMapHydrator();

            const result = hydrator.hydrate({
                classRegistry: { byClassKey: new Map(), byConstructor: new Map(), moduleEntries: [] },
                dependencyMapPayload: makePayload([serialisedClass]),
                applicationBasePath: "/app",
            });

            const classKey = "modules/Test/OrderService.ts#OrderService";
            const metadata = result.dependencyMap.get(classKey);

            expect(metadata).not.toBeUndefined();
            expect(metadata?.className).toBe("OrderService");
            expect(metadata?.exportKind).toBe(ClassExportKind.NAMED);
        });

        test("preserves registryNamedExportIdentifier when it differs from className", () => {
            // Simulates `class Foo {}; export const fooHandle = Foo;`
            const serialisedClass = makeSerialisedClass({
                className: "Foo",
                registryNamedExportIdentifier: "fooHandle",
            });

            const hydrator = new CompiledDependencyMapHydrator();
            const result = hydrator.hydrate({
                classRegistry: { byClassKey: new Map(), byConstructor: new Map(), moduleEntries: [] },
                dependencyMapPayload: makePayload([serialisedClass]),
                applicationBasePath: "/app",
            });

            const metadata = result.dependencyMap.get("modules/Test/Foo.ts#Foo");
            expect(metadata?.registryNamedExportIdentifier).toBe("fooHandle");
        });

        test("hydrates constructor parameter metadata including dependencyKey and isPrimitive", () => {
            const serialisedClass = makeSerialisedClass({
                className: "InvoiceService",
                constructorParameters: [
                    {
                        name: "repository",
                        declaredTypeName: "InvoiceRepositoryInterface",
                        dependencyKey: "modules/Billing/Contracts/InvoiceRepositoryInterface.ts#InvoiceRepositoryInterface",
                        isOptional: false,
                        isPrimitive: false,
                    },
                    {
                        name: "retries",
                        declaredTypeName: "number",
                        dependencyKey: null,
                        isOptional: true,
                        isPrimitive: true,
                    },
                ],
            });

            const hydrator = new CompiledDependencyMapHydrator();
            const result = hydrator.hydrate({
                classRegistry: { byClassKey: new Map(), byConstructor: new Map(), moduleEntries: [] },
                dependencyMapPayload: makePayload([serialisedClass]),
                applicationBasePath: "/app",
            });

            const metadata = result.dependencyMap.get("modules/Test/InvoiceService.ts#InvoiceService");
            expect(metadata?.constructorParameters).toHaveLength(2);
            expect(metadata?.constructorParameters[0]?.declaredTypeName).toBe("InvoiceRepositoryInterface");
            expect(metadata?.constructorParameters[0]?.dependencyKey).toBe(
                "modules/Billing/Contracts/InvoiceRepositoryInterface.ts#InvoiceRepositoryInterface"
            );
            expect(metadata?.constructorParameters[1]?.isPrimitive).toBe(true);
            expect(metadata?.constructorParameters[1]?.isOptional).toBe(true);
        });

        test("hydrates method parameter metadata keyed by method name", () => {
            const serialisedClass = makeSerialisedClass({
                className: "CalendarController",
                methodParameters: [
                    {
                        methodName: "index",
                        parameters: [
                            {
                                name: "context",
                                declaredTypeName: "Context",
                                dependencyKey: null,
                                isOptional: false,
                                isPrimitive: false,
                            },
                        ],
                    },
                ],
            });

            const hydrator = new CompiledDependencyMapHydrator();
            const result = hydrator.hydrate({
                classRegistry: { byClassKey: new Map(), byConstructor: new Map(), moduleEntries: [] },
                dependencyMapPayload: makePayload([serialisedClass]),
                applicationBasePath: "/app",
            });

            const metadata = result.dependencyMap.get("modules/Test/CalendarController.ts#CalendarController");
            expect(metadata?.methodParameters.size).toBe(1);
            expect(metadata?.methodParameters.get("index")).toHaveLength(1);
            expect(metadata?.methodParameters.get("index")?.[0]?.name).toBe("context");
        });

        test("builds a classNameIndex mapping each class name to its canonical class key", () => {
            const classes = [
                makeSerialisedClass({ className: "Alpha", filePath: "modules/A/Alpha.ts" }),
                makeSerialisedClass({ className: "Beta", filePath: "modules/B/Beta.ts" }),
            ];

            const hydrator = new CompiledDependencyMapHydrator();
            const result = hydrator.hydrate({
                classRegistry: { byClassKey: new Map(), byConstructor: new Map(), moduleEntries: [] },
                dependencyMapPayload: {
                    schemaVersion: dependencyMapCacheSchemaVersion,
                    basePath: "/app",
                    entries: [
                        { fileRelativePath: "modules/A/Alpha.ts", sha256Hash: "a".repeat(64), classMetadata: [classes[0]!] },
                        { fileRelativePath: "modules/B/Beta.ts", sha256Hash: "b".repeat(64), classMetadata: [classes[1]!] },
                    ],
                },
                applicationBasePath: "/app",
            });

            expect(result.classNameIndex.get("Alpha")).toEqual(["modules/A/Alpha.ts#Alpha"]);
            expect(result.classNameIndex.get("Beta")).toEqual(["modules/B/Beta.ts#Beta"]);
        });

        test("handles multiple classes across multiple file entries in the payload", () => {
            const serviceA = makeSerialisedClass({ className: "ServiceA", filePath: "modules/A/ServiceA.ts" });
            const serviceB = makeSerialisedClass({ className: "ServiceB", filePath: "modules/B/ServiceB.ts" });

            const hydrator = new CompiledDependencyMapHydrator();
            const result = hydrator.hydrate({
                classRegistry: { byClassKey: new Map(), byConstructor: new Map(), moduleEntries: [] },
                dependencyMapPayload: {
                    schemaVersion: dependencyMapCacheSchemaVersion,
                    basePath: "/app",
                    entries: [
                        { fileRelativePath: "modules/A/ServiceA.ts", sha256Hash: "a".repeat(64), classMetadata: [serviceA] },
                        { fileRelativePath: "modules/B/ServiceB.ts", sha256Hash: "b".repeat(64), classMetadata: [serviceB] },
                    ],
                },
                applicationBasePath: "/app",
            });

            expect(result.dependencyMap.size).toBe(2);
            expect(result.dependencyMap.has("modules/A/ServiceA.ts#ServiceA")).toBe(true);
            expect(result.dependencyMap.has("modules/B/ServiceB.ts#ServiceB")).toBe(true);
        });

        test("preserves a DEFAULT export kind through the hydration round-trip", () => {
            const defaultExportClass = makeSerialisedClass({
                className: "DefaultService",
                exportKind: ClassExportKind.DEFAULT,
                registryNamedExportIdentifier: "DefaultService",
            });

            const hydrator = new CompiledDependencyMapHydrator();
            const result = hydrator.hydrate({
                classRegistry: { byClassKey: new Map(), byConstructor: new Map(), moduleEntries: [] },
                dependencyMapPayload: makePayload([defaultExportClass]),
                applicationBasePath: "/app",
            });

            const metadata = result.dependencyMap.get("modules/Test/DefaultService.ts#DefaultService");
            expect(metadata?.exportKind).toBe(ClassExportKind.DEFAULT);
        });
    });
});
