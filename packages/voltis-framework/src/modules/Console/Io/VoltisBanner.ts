/**
 * Renders the big-letter framework banner shown on bare `voltis` /
 * `voltis list` invocations.
 *
 * `figlet` is loaded lazily and is marked external in production
 * bundles — the banner only ever renders on unbundled console entries.
 * When the import fails (or the font cannot load), `render()` returns
 * `null` and callers simply skip the banner: decoration must never
 * take an invocation down.
 */
export class VoltisBanner
{
    public static readonly displayName: string = "VoltisBanner";

    public async render(text: string = "Voltis"): Promise<string | null>
    {
        try
        {
            const figletModule = await import("figlet");

            return figletModule.default.textSync(text, { font: "Standard" });
        }
        catch
        {
            return null;
        }
    }
}
