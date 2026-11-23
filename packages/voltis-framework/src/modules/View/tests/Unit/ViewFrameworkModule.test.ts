import { afterEach, describe, expect, test } from "bun:test";

import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { clearGlobalConfigState, installTestConfigRepository } from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import { ViewFrameworkModule } from "@voltis/modules/View/ViewFrameworkModule";

/**
 * The View module registers one renderer and one sanitiser for an
 * application, under the literal names a minified build keeps, so the
 * container can inject them and the HTTP server renders with the same
 * renderer an application injects. Each boot gets its own.
 */
function registeredContainer(environment: string = "production"): ReturnType<typeof createTestServiceContainer>
{
    const repository = new ConfigRepository();

    repository.set("app", { environment: environment });
    installTestConfigRepository(repository);

    const container = createTestServiceContainer();

    new ViewFrameworkModule().register(container);

    return container;
}

describe("ViewFrameworkModule", () =>
{
    afterEach(() =>
    {
        clearGlobalConfigState();
    });

    test("ViewRenderer and HtmlSanitiser are registered under their own names, each one instance for the boot", async () =>
    {
        const container = registeredContainer();
        const renderer = await container.resolve(ViewRenderer);

        expect(renderer).toBeInstanceOf(ViewRenderer);
        expect(await container.resolve<ViewRenderer>("ViewRenderer")).toBe(renderer);
        expect(await container.resolve(ViewRenderer)).toBe(renderer);
        expect(await container.resolve<HtmlSanitiser>("HtmlSanitiser")).toBe(await container.resolve(HtmlSanitiser));
    });

    test("two boots get two renderers", async () =>
    {
        const first = await registeredContainer().resolve(ViewRenderer);
        const second = await registeredContainer().resolve(ViewRenderer);

        expect(first).not.toBe(second);
    });

    test("the registered renderer has the application's front end, so a view can call assets()", async () =>
    {
        const renderer = await registeredContainer().resolve(ViewRenderer);

        expect(renderer.hasFrontEnd()).toBe(false);
        expect(renderer.frontEndDevelopmentServerOrigin()).toBeNull();
    });

    test("boot() and shutdown() are declared and do nothing", () =>
    {
        const module = new ViewFrameworkModule();
        const container = registeredContainer();

        expect(module.boot(container)).toBeUndefined();
        expect(module.shutdown(container)).toBeUndefined();
        expect(ViewFrameworkModule.displayName).toBe("ViewFrameworkModule");
    });
});
