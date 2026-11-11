import { OptionalLibraryImporter } from "@voltis/modules/Console/Io/OptionalLibraryImporter";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";

/**
 * Renders the big-letter framework banner shown on bare `voltis` /
 * `voltis list` invocations.
 *
 * `figlet` is loaded lazily and is marked external in production
 * bundles — the banner only ever renders on unbundled console entries.
 * When the library is unavailable or rendering fails, `render()`
 * returns `null` and callers simply skip the banner: decoration must
 * never take an invocation down. A present-but-broken library is
 * surfaced through the warning writer before degrading.
 */
export class VoltisBanner
{
    public static readonly displayName: string = "VoltisBanner";

    private readonly writeWarning: (message: string) => void;
    private readonly importLibrary: () => Promise<typeof import("figlet")>;

    public constructor(
        writeWarning: (message: string) => void,
        // The literal specifier stays here so the bundler's static
        // analysis (and --external marking) sees it; tests inject a
        // failing importer through this seam.
        importLibrary: () => Promise<typeof import("figlet")> = () => import("figlet")
    )
    {
        this.writeWarning = writeWarning;
        this.importLibrary = importLibrary;
    }

    public async render(text: string = "Voltis"): Promise<string | null>
    {
        const figletModule = await OptionalLibraryImporter.import("figlet", this.importLibrary, this.writeWarning);

        if (figletModule === null)
        {
            return null;
        }

        try
        {
            return figletModule.default.textSync(text, { font: "Standard" });
        }
        catch (renderError)
        {
            // The library loaded but the render itself failed (e.g. the
            // font asset is missing) — surface why, then skip the banner.
            const reason = ThrownValueDescriber.messageOf(renderError);
            this.writeWarning(`The 'figlet' banner failed to render — skipping it. Reason: ${reason}`);

            return null;
        }
    }
}
