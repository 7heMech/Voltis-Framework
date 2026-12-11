import { describe, expect, test } from "bun:test";
import { ClassRegistryEmitter } from "#voltis/modules/Container/MapCompilation/ClassRegistryEmitter";
import { ClassExportKind } from "#voltis/modules/Container/Types/ClassMetadata";
import {
    createTestClassMetadata,
    createTestDependencyMap,
} from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

describe("ClassRegistryEmitter", () => {
    describe("buildRegistryFileText", () => {
        test("emits a default import when class metadata marks a default export", () => {
            const defaultExportMetadata = createTestClassMetadata({
                className: "DefaultExportService",
                filePath: "modules/DefaultExportService/DefaultExportService.ts",
                exportKind: ClassExportKind.DEFAULT,
            });
            const { dependencyMap } = createTestDependencyMap([defaultExportMetadata]);
            const exportedClassKeys = new Set([defaultExportMetadata.classKey]);

            const emitter = new ClassRegistryEmitter();
            const registryText = emitter.buildRegistryFileText(
                {
                    basePath: "/tmp",
                    dependencyMap: dependencyMap,
                    exportedClassKeys: exportedClassKeys,
                },
                "storage/framework/cache/class-registry.generated.ts"
            );

            expect(registryText).toMatch(
                /import cls0 from "[^"]*modules\/DefaultExportService\/DefaultExportService";/
            );
            expect(registryText).not.toContain("{ DefaultExportService as cls0 }");
        });

        test("emits a named import when class metadata marks a named export", () => {
            const namedMetadata = createTestClassMetadata({
                className: "InvoiceService",
                filePath: "modules/Billing/Application/Services/InvoiceService.ts",
                exportKind: ClassExportKind.NAMED,
            });
            const { dependencyMap } = createTestDependencyMap([namedMetadata]);
            const exportedClassKeys = new Set([namedMetadata.classKey]);

            const emitter = new ClassRegistryEmitter();
            const registryText = emitter.buildRegistryFileText(
                {
                    basePath: "/tmp",
                    dependencyMap: dependencyMap,
                    exportedClassKeys: exportedClassKeys,
                },
                "storage/framework/cache/class-registry.generated.ts"
            );

            expect(registryText).toMatch(
                /import \{ InvoiceService as cls0 \} from "[^"]*modules\/Billing\/Application\/Services\/InvoiceService";/
            );
        });

        test("emits the registry named export binding when it differs from the class name", () => {
            const renamedMetadata = createTestClassMetadata({
                className: "Foo",
                filePath: "modules/Thing/Foo.ts",
                exportKind: ClassExportKind.NAMED,
                registryNamedExportIdentifier: "PublicFoo",
            });
            const { dependencyMap } = createTestDependencyMap([renamedMetadata]);
            const exportedClassKeys = new Set([renamedMetadata.classKey]);

            const emitter = new ClassRegistryEmitter();
            const registryText = emitter.buildRegistryFileText(
                {
                    basePath: "/tmp",
                    dependencyMap: dependencyMap,
                    exportedClassKeys: exportedClassKeys,
                },
                "storage/framework/cache/class-registry.generated.ts"
            );

            expect(registryText).toMatch(
                /import \{ PublicFoo as cls0 \} from "[^"]*modules\/Thing\/Foo";/
            );
            expect(registryText).not.toContain("{ Foo as cls0 }");
        });
    });
});
