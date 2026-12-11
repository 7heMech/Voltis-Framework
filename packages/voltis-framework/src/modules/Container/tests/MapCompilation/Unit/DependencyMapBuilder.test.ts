import { describe, expect, test } from "bun:test";
import { DependencyMapBuilder } from "#voltis/modules/Container/MapCompilation/DependencyMapBuilder";
import { createTestClassMetadata } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

describe("DependencyMapBuilder", () => {
    describe("addClassMetadata and build", () => {
        test("build returns a map containing each added class keyed by its classKey", () => {
            const builder = new DependencyMapBuilder();
            const alpha = createTestClassMetadata({ className: "Alpha" });
            const beta = createTestClassMetadata({ className: "Beta" });

            builder.addClassMetadata(alpha);
            builder.addClassMetadata(beta);

            const dependencyMap = builder.build();

            expect(dependencyMap.size).toBe(2);
            expect(dependencyMap.get(alpha.classKey)).toBe(alpha);
            expect(dependencyMap.get(beta.classKey)).toBe(beta);
        });

        test("throws with a clear error when two classes share the same canonical key", () => {
            const builder = new DependencyMapBuilder();
            const sharedKey = "modules/Foo/Service.ts#Service";

            builder.addClassMetadata(
                createTestClassMetadata({
                    className: "Service",
                    classKey: sharedKey,
                    filePath: "modules/Foo/Service.ts",
                })
            );

            expect(() => {
                builder.addClassMetadata(
                    createTestClassMetadata({
                        className: "Service",
                        classKey: sharedKey,
                        filePath: "modules/Foo/Service.ts",
                    })
                );
            }).toThrow(`Duplicate class key detected during dependency map compilation: '${sharedKey}'`);
        });

        test("build returns an empty map when no entries have been added", () => {
            const builder = new DependencyMapBuilder();

            expect(builder.build().size).toBe(0);
        });
    });
});
