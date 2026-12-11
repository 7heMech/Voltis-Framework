import { flushTestLogger, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { RenderedPage } from "#voltis/modules/Testing/Internal/View/Types/RenderedPage";
import type { AssetTagRenderer } from "#voltis/modules/View/Assets/AssetTagRenderer";
import type { ViewRenderContext } from "#voltis/modules/View/Contracts/ViewRenderContext";
import { ViewRenderer } from "#voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "#voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "#voltis/modules/View/Template";
import type { View } from "#voltis/modules/View/View";

/**
 * A real `ViewRenderer`, over a real `HtmlSanitiser`, for a View test:
 * it renders a template or a view on its own or with the render context
 * a case gives (usually a `ScriptedViewRenderContext`), and hands back
 * the HTML with the records the `View` channel wrote while it rendered.
 *
 * Installing it puts a capturing logger in place of the global one, so
 * a case must call `restore()` when it ends, in an `afterEach`:
 *
 * ```ts
 * let harness: ViewRenderHarness;
 *
 * beforeEach(() => { harness = ViewRenderHarness.install(); });
 * afterEach(() => { harness.restore(); });
 * ```
 */
export class ViewRenderHarness
{
    public static readonly displayName: string = "ViewRenderHarness";

    private static readonly VIEW_CHANNEL: string = "View";

    public readonly renderer: ViewRenderer;

    private readonly transport: CapturingTransport;
    private readonly restoreLogger: () => void;

    private constructor(renderer: ViewRenderer, transport: CapturingTransport, restoreLogger: () => void)
    {
        this.renderer = renderer;
        this.transport = transport;
        this.restoreLogger = restoreLogger;
    }

    /**
     * A harness with a fresh renderer. Given an asset tag renderer, the
     * views it renders can call `assets()`; without one they cannot.
     */
    public static install(options: { readonly assetTagRenderer?: AssetTagRenderer } = {}): ViewRenderHarness
    {
        const capture = installCapturingLogger();
        const renderer = new ViewRenderer(new HtmlSanitiser(), options.assetTagRenderer ?? null);

        return new ViewRenderHarness(renderer, capture.transport, capture.restore);
    }

    /**
     * Render `renderable`, with `context` when one is given and with no
     * request behind it otherwise, and read back what the `View` channel
     * logged during the render. A render that throws rejects with what
     * it threw.
     */
    public async render(renderable: View<object> | Template, context?: ViewRenderContext): Promise<RenderedPage>
    {
        this.transport.clear();

        const html = context === undefined
            ? this.renderer.render(renderable)
            : this.renderer.renderWithContext(renderable, context);

        await flushTestLogger();

        const viewRecords = this.transport.records()
            .filter((record) => record.channel === ViewRenderHarness.VIEW_CHANNEL)
            .map((record) => ({ level: record.levelName, message: record.message, context: record.context }));

        return { html: html, viewRecords: viewRecords };
    }

    /** Puts the global logger back as it was before the harness was installed. */
    public restore(): void
    {
        this.restoreLogger();
    }
}
