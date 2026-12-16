import { config } from "#voltis/modules/Config/Helpers/config";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { FrameworkModule } from "#voltis/modules/System/FrameworkModule";
import { AssetTagRenderer } from "#voltis/modules/View/Assets/AssetTagRenderer";
import { ViewRenderer } from "#voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "#voltis/modules/View/Sanitisation/HtmlSanitiser";

/**
 * Wires the View module into the framework:
 *
 *   - `register()`  builds the `HtmlSanitiser` and the one `ViewRenderer`
 *                   that cleans through it, and registers each as a
 *                   framework singleton, so a service can inject the
 *                   sanitiser to clean HTML when it is stored. The
 *                   kernel resolves the renderer once
 *                   and hands it to the HTTP server, which gives every
 *                   response the means to render a view, and application
 *                   code can constructor-inject it to render a view
 *                   where there is no response.
 *
 *                   The renderer is given what writes a view's
 *                   `assets()` tags: the reader of the front-end
 *                   build's manifest under the application's root and,
 *                   in development only, the reader of the Vite
 *                   development server's address. Neither is registered
 *                   on the container, and no file is read here: the
 *                   manifest is read as the HTTP server starts, or at
 *                   the first `assets()` call.
 *
 *   - `boot()`      nothing: the one setting the module reads,
 *                   `app.environment`, comes from a config file and is
 *                   read in `register()`.
 *
 *   - `shutdown()`  nothing: no resource is held.
 */
export class ViewFrameworkModule extends FrameworkModule
{
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "ViewFrameworkModule";

    public override register(container: ServiceContainer): void
    {
        const sanitiser = new HtmlSanitiser();

        // The same test the public file index uses for the environment:
        // an application that names none is in development.
        const assetTagRenderer = AssetTagRenderer.forApplication({
            applicationBasePath: container.applicationBasePath,
            isDevelopment: config<string>("app.environment", "development") === "development",
        });

        container.registerFrameworkSingleton(HtmlSanitiser, sanitiser, "HtmlSanitiser");
        container.registerFrameworkSingleton(ViewRenderer, new ViewRenderer(sanitiser, assetTagRenderer), "ViewRenderer");
    }

    public override boot(_container: ServiceContainer): void
    {
        // Nothing waits on the fully merged config.
    }

    public override shutdown(_container: ServiceContainer): void
    {
        // No teardown required — nothing held to release.
    }
}
