import { afterEach, describe, expect, test } from "bun:test";
import {
    getCompiledArtefacts,
    resetCompiledArtefactsForTesting,
    setCompiledArtefacts,
} from "@voltis/modules/System/CompiledArtefacts";
import type { CompiledArtefacts } from "@voltis/modules/System/CompiledArtefacts";

function makeStubArtefacts(overrides: Partial<CompiledArtefacts> = {}): CompiledArtefacts
{
    return {
        classRegistry: {
            byClassKey: new Map(),
            byConstructor: new Map(),
            moduleEntries: [],
            ...overrides.classRegistry,
        },
        dependencyMapPayload: {
            schemaVersion: 2,
            basePath: "/app",
            entries: [],
            ...(overrides.dependencyMapPayload ?? {}),
        },
        applicationBasePath: overrides.applicationBasePath ?? "/app",
    };
}

describe("CompiledArtefacts module-level state", () => {
    afterEach(() => {
        resetCompiledArtefactsForTesting();
    });

    describe("getCompiledArtefacts", () => {
        test("returns null before any artefacts have been installed", () => {
            expect(getCompiledArtefacts()).toBeNull();
        });

        test("returns the installed artefacts after setCompiledArtefacts is called", () => {
            const artefacts = makeStubArtefacts();

            setCompiledArtefacts(artefacts);

            expect(getCompiledArtefacts()).toBe(artefacts);
        });
    });

    describe("setCompiledArtefacts", () => {
        test("installs artefacts that are immediately readable via getCompiledArtefacts", () => {
            const artefacts = makeStubArtefacts();

            setCompiledArtefacts(artefacts);

            const retrieved = getCompiledArtefacts();
            expect(retrieved).not.toBeNull();
            expect(retrieved?.classRegistry.byClassKey).toBe(artefacts.classRegistry.byClassKey);
        });

        test("throws when called a second time — double-installation is a wiring bug", () => {
            setCompiledArtefacts(makeStubArtefacts());

            expect(() => setCompiledArtefacts(makeStubArtefacts())).toThrow(
                "Compiled artefacts have already been installed for this process."
            );
        });

        test("error message from second call mentions setCompiledArtefacts and the build wrapper", () => {
            setCompiledArtefacts(makeStubArtefacts());

            expect(() => setCompiledArtefacts(makeStubArtefacts())).toThrow(
                /setCompiledArtefacts\(\) must only be called once/
            );
        });

        test("first call always succeeds regardless of artefact contents", () => {
            const artefacts = makeStubArtefacts({
                classRegistry: {
                    byClassKey: new Map([["some/Path.ts#SomeClass", class SomeClass {} as never]]),
                    byConstructor: new Map(),
                    moduleEntries: [{ sourceFilePath: "modules/Foo/FooModule.ts", candidateModuleConstructors: [] }],
                },
            });

            expect(() => setCompiledArtefacts(artefacts)).not.toThrow();
            expect(getCompiledArtefacts()).toBe(artefacts);
        });
    });

    describe("resetCompiledArtefactsForTesting", () => {
        test("clears previously installed artefacts so getCompiledArtefacts returns null again", () => {
            setCompiledArtefacts(makeStubArtefacts());
            expect(getCompiledArtefacts()).not.toBeNull();

            resetCompiledArtefactsForTesting();

            expect(getCompiledArtefacts()).toBeNull();
        });

        test("allows setCompiledArtefacts to be called again after a reset", () => {
            setCompiledArtefacts(makeStubArtefacts());
            resetCompiledArtefactsForTesting();

            const secondArtefacts = makeStubArtefacts();
            expect(() => setCompiledArtefacts(secondArtefacts)).not.toThrow();
            expect(getCompiledArtefacts()).toBe(secondArtefacts);
        });

        test("is safe to call when nothing has been installed yet", () => {
            expect(() => resetCompiledArtefactsForTesting()).not.toThrow();
            expect(getCompiledArtefacts()).toBeNull();
        });

        test("can be called multiple times in a row without throwing", () => {
            resetCompiledArtefactsForTesting();
            resetCompiledArtefactsForTesting();

            expect(getCompiledArtefacts()).toBeNull();
        });
    });
});
