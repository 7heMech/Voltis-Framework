import { afterEach, describe, expect, test } from "bun:test";

import { StarterConfigFile } from "#voltis/modules/Config/StarterConfigFile";
import { Lifetime } from "#voltis/modules/Container/Types/Lifetime";
import { CursorProtection } from "#voltis/modules/Pagination/Enums/CursorProtection";
import { PaginationConfigInvalidError } from "#voltis/modules/Pagination/Errors/PaginationConfigInvalidError";
import { PaginationConfigMissingError } from "#voltis/modules/Pagination/Errors/PaginationConfigMissingError";
import { PaginationError } from "#voltis/modules/Pagination/Errors/PaginationError";
import { OffsetPage } from "#voltis/modules/Pagination/OffsetPage";
import { PaginationFrameworkModule } from "#voltis/modules/Pagination/PaginationFrameworkModule";
import { PaginationRequestReader } from "#voltis/modules/Pagination/Request/PaginationRequestReader";
import { PaginationSettings } from "#voltis/modules/Pagination/PaginationSettings";
import { clearGlobalConfigState, installTestConfigRepository } from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { testRequest } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { paginationConfig } from "#voltis/modules/Testing/Internal/Pagination/PaginationFixtureDefaults";

/**
 * `PaginationFrameworkModule.register()` against a real config
 * repository and container: the required-key check, the value
 * validation, and what the container holds afterwards. The tree is
 * judged and the services are built in the FIRST hook — validate,
 * construct, register — so the settings are a real value from the
 * moment the module has registered; `boot()` has nothing left to do.
 */

function installPaginationTree(tree: Record<string, unknown>): void
{
    const repository = installTestConfigRepository();
    repository.set("pagination", tree);
}

function captureRegisterError(): unknown
{
    try
    {
        new PaginationFrameworkModule().register(createTestServiceContainer());
    }
    catch (error)
    {
        return error;
    }

    throw new Error("expected register() to throw");
}

describe("PaginationFrameworkModule.register() — the pagination tree is judged and the services built at register time", () => {
    afterEach(() => {
        clearGlobalConfigState();
    });

    describe("a missing key fails the boot", () => {
        test.each([
            ["pagination.cursor", { defaultSize: 20, maxSize: 100, maxLinkWindow: 100 }],
            ["pagination.defaultSize", { cursor: "encrypted", maxSize: 100, maxLinkWindow: 100 }],
            ["pagination.maxSize", { cursor: "encrypted", defaultSize: 20, maxLinkWindow: 100 }],
            ["pagination.maxLinkWindow", { cursor: "encrypted", defaultSize: 20, maxSize: 100 }],
        ])("without %s → PaginationConfigMissingError naming it", (missingKey, tree) => {
            installPaginationTree(tree);

            const error = captureRegisterError();

            expect(error).toBeInstanceOf(PaginationConfigMissingError);
            expect((error as PaginationConfigMissingError).missingKey).toBe(missingKey);
            expect((error as Error).message).toContain(missingKey);
        });

        test("an empty repository — no config/pagination.ts at all — names the first required key, pagination.cursor", () => {
            installTestConfigRepository();

            const error = captureRegisterError();

            expect(error).toBeInstanceOf(PaginationConfigMissingError);
            expect((error as PaginationConfigMissingError).missingKey).toBe("pagination.cursor");
        });

        test("the message points at config/pagination.ts and where a complete one is, and the code is stable", () => {
            installTestConfigRepository();

            const error = captureRegisterError() as PaginationConfigMissingError;

            expect(error.message).toContain("config/pagination.ts");
            expect(error.message).toEndWith(StarterConfigFile.whereToFind("pagination.ts"));
            expect(error.code).toBe("pagination-config-missing");
        });

        test("is catchable as the module-level PaginationError base", () => {
            installTestConfigRepository();

            expect(captureRegisterError()).toBeInstanceOf(PaginationError);
        });
    });

    describe("a present value outside its domain fails the boot", () => {
        test("defaultSize above maxSize → PaginationConfigInvalidError on pagination.defaultSize, naming both numbers", () => {
            installPaginationTree({ cursor: "encrypted", defaultSize: 50, maxSize: 20, maxLinkWindow: 100 });

            const error = captureRegisterError();

            expect(error).toBeInstanceOf(PaginationConfigInvalidError);
            expect((error as PaginationConfigInvalidError).configKeyPath).toBe("pagination.defaultSize");
            expect((error as Error).message).toContain("received 50, which exceeds pagination.maxSize (20)");
        });

        test.each([
            ["an unknown cursor protection", { cursor: "sealed", defaultSize: 20, maxSize: 100, maxLinkWindow: 100 }, "pagination.cursor"],
            ["a zero defaultSize", { cursor: "encrypted", defaultSize: 0, maxSize: 100, maxLinkWindow: 100 }, "pagination.defaultSize"],
            ["a numeric-string maxSize", { cursor: "encrypted", defaultSize: 20, maxSize: "100", maxLinkWindow: 100 }, "pagination.maxSize"],
            ["a fractional maxLinkWindow", { cursor: "encrypted", defaultSize: 20, maxSize: 100, maxLinkWindow: 7.5 }, "pagination.maxLinkWindow"],
        ])("%s → PaginationConfigInvalidError naming the key", (_, tree, configKeyPath) => {
            installPaginationTree(tree);

            const error = captureRegisterError();

            expect(error).toBeInstanceOf(PaginationConfigInvalidError);
            expect((error as PaginationConfigInvalidError).configKeyPath).toBe(configKeyPath);
        });

        test("presence is judged before values — a missing key beside a bad value is reported as missing", () => {
            installPaginationTree({ cursor: "sealed", defaultSize: 20, maxLinkWindow: 100 });

            const error = captureRegisterError();

            expect(error).toBeInstanceOf(PaginationConfigMissingError);
            expect((error as PaginationConfigMissingError).missingKey).toBe("pagination.maxSize");
        });
    });

    describe("a valid tree registers the settings and the reader", () => {
        test("PaginationSettings is a framework singleton under its type name, carrying the configured values", async () => {
            installPaginationTree({ cursor: "signed", defaultSize: 10, maxSize: 50, maxLinkWindow: 7 });
            const container = createTestServiceContainer();

            new PaginationFrameworkModule().register(container);

            const settings = await container.resolve(PaginationSettings);

            expect(settings).toBeInstanceOf(PaginationSettings);
            expect(settings.cursor).toBe(CursorProtection.Signed);
            expect(settings.defaultSize).toBe(10);
            expect(settings.maxSize).toBe(50);
            expect(settings.maxLinkWindow).toBe(7);
            // The type name is what a userland constructor annotation
            // resolves through — the string must match the class name.
            expect(await container.resolve<PaginationSettings>("PaginationSettings")).toBe(settings);
            expect(container.findRegisteredLifetime("PaginationSettings")).toBe(Lifetime.SINGLETON);
        });

        test("PaginationRequestReader is a framework singleton under its type name, built over the registered settings", async () => {
            installPaginationTree({ cursor: "encrypted", defaultSize: 7, maxSize: 100, maxLinkWindow: 100 });
            const container = createTestServiceContainer();

            new PaginationFrameworkModule().register(container);

            const requestReader = await container.resolve<PaginationRequestReader>("PaginationRequestReader");

            expect(requestReader).toBeInstanceOf(PaginationRequestReader);
            expect(await container.resolve(PaginationRequestReader)).toBe(requestReader);
            expect(container.findRegisteredLifetime("PaginationRequestReader")).toBe(Lifetime.SINGLETON);

            // Built over the registered settings: a request naming no
            // size is given the configured default.
            const pageRequest = await requestReader.readKeyset(testRequest(new Request("https://voltis.test/users")));

            expect(pageRequest.size).toBe(7);
        });

        test("the registered reader carries pagination.maxLinkWindow into every numbered page it links — a window one page wider is refused", async () => {
            installPaginationTree({ cursor: "encrypted", defaultSize: 20, maxSize: 100, maxLinkWindow: 3 });
            const container = createTestServiceContainer();

            new PaginationFrameworkModule().register(container);

            const requestReader = await container.resolve<PaginationRequestReader>("PaginationRequestReader");
            const pageRequest = await requestReader.readOffset(testRequest(new Request("https://voltis.test/users")));
            const page = pageRequest.withLinks(new OffsetPage({ items: [], page: 1, size: 20, hasNext: true, total: 400 }));

            expect(page.urlRange(1, 3)).toHaveLength(3);
            expect(() => page.urlRange(1, 4)).toThrow("past the 3 that maxLinkWindow allows");
        });

        test.each(Object.values(CursorProtection))("the '%s' cursor protection is accepted", (cursor) => {
            installPaginationTree({ cursor, defaultSize: 20, maxSize: 100, maxLinkWindow: 100 });

            expect(() => new PaginationFrameworkModule().register(createTestServiceContainer())).not.toThrow();
        });

        test("the fixture defaults every full-boot fixture ships register cleanly", () => {
            installPaginationTree({ ...paginationConfig });

            expect(() => new PaginationFrameworkModule().register(createTestServiceContainer())).not.toThrow();
        });

        test("boot() and shutdown() are no-ops — nothing is held", () => {
            installPaginationTree({ ...paginationConfig });
            const container = createTestServiceContainer();
            const module = new PaginationFrameworkModule();

            module.register(container);

            expect(module.boot(container)).toBeUndefined();
            expect(module.shutdown(container)).toBeUndefined();
        });
    });
});
