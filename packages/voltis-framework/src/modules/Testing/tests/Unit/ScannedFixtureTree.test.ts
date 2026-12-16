import { beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScannedFixtureTree } from "#voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { Catalogue } from "../fixtures/scanned-fixture-tree/modules/Library/Application/Services/Catalogue";
import { Shelf } from "../fixtures/scanned-fixture-tree/modules/Library/Application/Services/Shelf";

/**
 * `ScannedFixtureTree` is how a suite gets containers over a committed
 * userland tree: scanned once by the real compiler, then one fresh
 * container per case. What a suite relies on is that the container
 * builds the very classes the suite imports from the tree, that each
 * container shares nothing with the last, and that a class key is asked
 * for by a name exactly one scanned class has.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/scanned-fixture-tree", import.meta.url));

let fixtureTree: ScannedFixtureTree;

beforeAll(async () =>
{
    fixtureTree = await ScannedFixtureTree.scan(FIXTURE_ROOT);
});

describe("ScannedFixtureTree.classKeyOf()", () =>
{
    test("gives the key the scan recorded for a class, its file's path beside its name", () =>
    {
        expect(fixtureTree.classKeyOf("Catalogue")).toBe("modules/Library/Application/Services/Catalogue.ts#Catalogue");
    });

    test("fails loud for a name no scanned class has, naming the count", () =>
    {
        const refusal = FailureCapture.thrown(() => fixtureTree.classKeyOf("Ledger"), Error);

        expect(refusal.message).toContain("holds 0 classes named 'Ledger'");
    });

    test("fails loud for a name two scanned classes share, since the key asked for would be a guess", () =>
    {
        const refusal = FailureCapture.thrown(() => fixtureTree.classKeyOf("Label"), Error);

        expect(refusal.message).toContain("holds 2 classes named 'Label'");
    });
});

describe("ScannedFixtureTree.createContainer()", () =>
{
    test("builds a container that resolves a tree's class with its constructor dependency, as the very class the suite imported", async () =>
    {
        const catalogue = await fixtureTree.createContainer().resolve(Catalogue);

        expect(catalogue).toBeInstanceOf(Catalogue);
        expect(catalogue.shelf).toBeInstanceOf(Shelf);
    });

    test("builds a fresh container each time, so a binding made on one is not on the next", async () =>
    {
        const first = fixtureTree.createContainer();
        const second = fixtureTree.createContainer();

        first.singleton(Shelf, Shelf);

        expect(first).not.toBe(second);
        expect(first.findRegisteredLifetime(Shelf)).toBe("singleton");
        expect(second.findRegisteredLifetime(Shelf)).toBeNull();
        expect(await second.resolve(Shelf)).not.toBe(await second.resolve(Shelf));
    });

    test("loads a class by the key the scan recorded, from its file, as a worker loads one a row names", async () =>
    {
        const loaded = await fixtureTree.createContainer().loadConstructorByClassKey(fixtureTree.classKeyOf("Catalogue"));

        expect(loaded).toBe(Catalogue);
    });
});

describe("ScannedFixtureTree.compiledClassRegistryFor()", () =>
{
    test("maps each listed class to the key the scan recorded for its listed name, both ways", () =>
    {
        const registry = fixtureTree.compiledClassRegistryFor(new Map<string, ServiceConstructor>([
            ["Catalogue", Catalogue],
            ["Shelf", Shelf],
        ]));

        expect([...registry.byClassKey.entries()]).toEqual([
            ["modules/Library/Application/Services/Catalogue.ts#Catalogue", Catalogue],
            ["modules/Library/Application/Services/Shelf.ts#Shelf", Shelf],
        ]);
        expect(registry.byConstructor.get(Catalogue)).toBe("modules/Library/Application/Services/Catalogue.ts#Catalogue");
        expect(registry.moduleEntries).toEqual([]);
    });

    test("a container over the registry finds the classes by identity, so it resolves them with their own names mangled", async () =>
    {
        const container = fixtureTree.createContainer({
            compiledClassRegistry: fixtureTree.compiledClassRegistryFor(new Map<string, ServiceConstructor>([
                ["Catalogue", Catalogue],
                ["Shelf", Shelf],
            ])),
        });
        const originalNames = [Object.getOwnPropertyDescriptor(Catalogue, "name"), Object.getOwnPropertyDescriptor(Shelf, "name")];

        Object.defineProperty(Catalogue, "name", { value: "a", configurable: true });
        Object.defineProperty(Shelf, "name", { value: "a", configurable: true });

        try
        {
            const catalogue = await container.resolve(Catalogue);

            expect(catalogue.shelf).toBeInstanceOf(Shelf);
        }
        finally
        {
            Object.defineProperty(Catalogue, "name", originalNames[0] as PropertyDescriptor);
            Object.defineProperty(Shelf, "name", originalNames[1] as PropertyDescriptor);
        }

        expect([Catalogue.name, Shelf.name]).toEqual(["Catalogue", "Shelf"]);
    });

    test("refuses a listed name the scan does not hold, through classKeyOf()", () =>
    {
        const refusal = FailureCapture.thrown(
            () => fixtureTree.compiledClassRegistryFor(new Map<string, ServiceConstructor>([["Ledger", Shelf]])),
            Error
        );

        expect(refusal.message).toContain("holds 0 classes named 'Ledger'");
    });
});
