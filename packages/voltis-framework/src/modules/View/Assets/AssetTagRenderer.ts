import { existsSync } from "node:fs";
import { join as joinPath } from "node:path";

import { AssetManifest } from "@voltis/modules/View/Assets/AssetManifest";
import { AssetPaths } from "@voltis/modules/View/Assets/AssetPaths";
import type { PageAssetLinks } from "@voltis/modules/View/Assets/PageAssetLinks";
import { RelativeAssetPath } from "@voltis/modules/View/Assets/RelativeAssetPath";
import { ViteHotFile } from "@voltis/modules/View/Assets/ViteHotFile";
import { AssetEntryNotFoundError } from "@voltis/modules/View/Errors/AssetEntryNotFoundError";
import { ValueKind } from "@voltis/modules/View/Errors/ValueKind";
import { HtmlEscaper } from "@voltis/modules/View/Escaping/HtmlEscaper";
import { TrustedHtml } from "@voltis/modules/View/TrustedHtml";

/**
 * Writes the tags that load a front-end entry in a page, which is what
 * a view's `assets()` returns.
 *
 * Where the tags point depends on what is running:
 *
 * - **A Vite development server**, in development only: the tags load
 *   Vite's client and the entry's source file from that server, which
 *   compiles the file as the browser asks for it and replaces changed
 *   modules in the open page.
 * - **Otherwise, the build:** the tags name the built files the
 *   manifest lists for the entry. The entry's stylesheets come first,
 *   then those of the chunks it imports, then the entry itself, then a
 *   module preload for each imported chunk, so the browser fetches
 *   them while the entry is still being read and not one after another
 *   as each import is reached.
 *
 * Every tag carries the render's nonce when it has one. The page also
 * gets a `csp-nonce` meta tag then: Vite's own code reads the nonce
 * from it, for the styles it adds in development and for the links it
 * adds in a build when a lazily loaded chunk needs its stylesheet.
 *
 * Every URL written here is made of a fixed prefix and a path that was
 * checked where it was read, and is escaped as it is written.
 */
export class AssetTagRenderer
{
    public static readonly displayName: string = "AssetTagRenderer";

    /** The path Vite's development server serves its client from. */
    private static readonly VITE_CLIENT_PATH: string = "@vite/client";

    // The file endings Vite reads as a stylesheet. An entry with one is
    // loaded by a stylesheet link, and any other entry as a module.
    private static readonly STYLESHEET_ENDING: RegExp = /\.(?:css|less|sass|scss|styl|stylus|pcss|postcss|sss)$/i;

    /** The most characters of an entry's name an error shows. */
    private static readonly MOST_ENTRY_CHARACTERS_SHOWN: number = 200;

    private readonly paths: AssetPaths;
    private readonly manifest: AssetManifest;
    private readonly hotFile: ViteHotFile | null;

    /**
     * `hotFile` is the reader of the development server's address, and
     * `null` in every environment but development, where no page is
     * ever pointed at a development server.
     */
    public constructor(options: {
        readonly paths: AssetPaths;
        readonly manifest: AssetManifest;
        readonly hotFile: ViteHotFile | null;
    })
    {
        this.paths = options.paths;
        this.manifest = options.manifest;
        this.hotFile = options.hotFile;
    }

    /**
     * The renderer for the application at `applicationBasePath`. Only
     * a development application is given a reader of the hot file, so
     * in any other environment a hot file left on the host is never
     * opened; and only there is the manifest read again when a new
     * build replaces it.
     */
    public static forApplication(options: {
        readonly applicationBasePath: string;
        readonly isDevelopment: boolean;
    }): AssetTagRenderer
    {
        const paths = new AssetPaths(options.applicationBasePath);

        return new AssetTagRenderer({
            paths: paths,
            manifest: new AssetManifest({
                manifestPath: paths.manifestFile,
                readsAgainWhenChanged: options.isDevelopment,
            }),
            hotFile: options.isDevelopment ? new ViteHotFile(paths.hotFile) : null,
        });
    }

    /**
     * Read the build's manifest now, when there is one, so a manifest
     * that cannot be used is reported by whoever calls this and not by
     * the first page that needs it.
     */
    public loadManifest(): void
    {
        this.manifest.load();
    }

    /** Whether the front end has been built: its manifest is there to read. */
    public hasBuiltFrontEnd(): boolean
    {
        return this.manifest.isPresent();
    }

    /**
     * The origin of the Vite development server pages are loading the
     * front end from, or `null` when they load the build: no server is
     * running, or the environment is not development.
     */
    public frontEndDevelopmentServerOrigin(): string | null
    {
        return this.hotFile === null ? null : this.hotFile.frontEndDevelopmentServerOrigin();
    }

    /**
     * The tags for one entry. `nonce` is the render's nonce, or `null`
     * when it has none. `pageLinks` is what the page links already: a
     * file it holds is not linked again, so this returns only the tags
     * the page still lacks.
     */
    public tagsFor(entry: unknown, nonce: string | null, pageLinks: PageAssetLinks): TrustedHtml
    {
        const describedEntry = AssetTagRenderer.describeEntry(entry);

        if (RelativeAssetPath.isValid(entry) === false)
        {
            throw new AssetEntryNotFoundError(
                describedEntry,
                "An entry is named by its path from the application's root, as text, such as " +
                "\"shared/resources/main.ts\": no leading \"/\", and no \"..\"."
            );
        }

        const nonceAttribute = nonce === null ? "" : ` nonce="${HtmlEscaper.escape(nonce)}"`;
        const tags: string[] = [];

        if (nonce !== null && pageLinks.claimNonceMetaTag())
        {
            tags.push(`<meta property="csp-nonce"${nonceAttribute}>`);
        }

        const frontEndDevelopmentServerOrigin = this.frontEndDevelopmentServerOrigin();

        if (frontEndDevelopmentServerOrigin === null)
        {
            tags.push(...this.buildTags(entry, describedEntry, nonceAttribute, pageLinks));
        }
        else
        {
            tags.push(...this.developmentTags(
                entry,
                describedEntry,
                frontEndDevelopmentServerOrigin,
                nonceAttribute,
                pageLinks
            ));
        }

        return new TrustedHtml(tags.join("\n"));
    }

    /**
     * The tags that load an entry from the development server. The
     * server compiles any file it is asked for, so an entry that is
     * not there would be a failed request in the browser and nothing
     * more; the file is looked for here, so a misspelt entry fails the
     * render as it does against a build.
     */
    private developmentTags(
        entry: string,
        describedEntry: string,
        frontEndDevelopmentServerOrigin: string,
        nonceAttribute: string,
        pageLinks: PageAssetLinks
    ): string[]
    {
        if (existsSync(joinPath(this.paths.applicationRoot, entry)) === false)
        {
            throw new AssetEntryNotFoundError(
                describedEntry,
                "There is no file at that path under the application's root. An entry is named by its path " +
                "from the application's root, such as \"shared/resources/main.ts\"."
            );
        }

        const tags: string[] = [];
        const clientUrl = `${frontEndDevelopmentServerOrigin}/${AssetTagRenderer.VITE_CLIENT_PATH}`;
        const entryUrl = `${frontEndDevelopmentServerOrigin}/${entry}`;

        if (pageLinks.claim(clientUrl))
        {
            tags.push(AssetTagRenderer.moduleScriptTag(clientUrl, nonceAttribute));
        }

        if (pageLinks.claim(entryUrl))
        {
            tags.push(AssetTagRenderer.entryTag(entryUrl, nonceAttribute));
        }

        return tags;
    }

    /** The tags that load an entry from the build, in the order the browser should meet them. */
    private buildTags(
        entry: string,
        describedEntry: string,
        nonceAttribute: string,
        pageLinks: PageAssetLinks
    ): string[]
    {
        const resolvedEntry = this.manifest.resolveEntry(entry, describedEntry);
        const tags: string[] = [];

        const stylesheetFiles = [
            ...resolvedEntry.entryChunk.stylesheets,
            ...resolvedEntry.importedChunks.flatMap((importedChunk) => importedChunk.stylesheets),
        ];

        for (const stylesheetFile of stylesheetFiles)
        {
            const stylesheetUrl = AssetTagRenderer.buildUrlOf(stylesheetFile);

            if (pageLinks.claim(stylesheetUrl))
            {
                tags.push(AssetTagRenderer.stylesheetTag(stylesheetUrl, nonceAttribute));
            }
        }

        const entryUrl = AssetTagRenderer.buildUrlOf(resolvedEntry.entryChunk.file);

        if (pageLinks.claim(entryUrl))
        {
            tags.push(AssetTagRenderer.entryTag(entryUrl, nonceAttribute));
        }

        for (const importedChunk of resolvedEntry.importedChunks)
        {
            const chunkUrl = AssetTagRenderer.buildUrlOf(importedChunk.file);

            if (pageLinks.claim(chunkUrl))
            {
                tags.push(AssetTagRenderer.modulePreloadTag(chunkUrl, nonceAttribute));
            }
        }

        return tags;
    }

    private static buildUrlOf(buildFile: string): string
    {
        return `${AssetPaths.BUILD_URL_PATH}${buildFile}`;
    }

    /** A stylesheet link for a stylesheet, and a module script for anything else. */
    private static entryTag(entryUrl: string, nonceAttribute: string): string
    {
        return AssetTagRenderer.STYLESHEET_ENDING.test(entryUrl)
            ? AssetTagRenderer.stylesheetTag(entryUrl, nonceAttribute)
            : AssetTagRenderer.moduleScriptTag(entryUrl, nonceAttribute);
    }

    private static moduleScriptTag(scriptUrl: string, nonceAttribute: string): string
    {
        return `<script type="module" src="${HtmlEscaper.escape(scriptUrl)}"${nonceAttribute}></script>`;
    }

    private static stylesheetTag(stylesheetUrl: string, nonceAttribute: string): string
    {
        return `<link rel="stylesheet" href="${HtmlEscaper.escape(stylesheetUrl)}"${nonceAttribute}>`;
    }

    /**
     * Written with no `crossorigin` attribute, as the module script is,
     * so the browser uses the preloaded file for the script's own
     * request and does not fetch it a second time.
     */
    private static modulePreloadTag(chunkUrl: string, nonceAttribute: string): string
    {
        return `<link rel="modulepreload" href="${HtmlEscaper.escape(chunkUrl)}"${nonceAttribute}>`;
    }

    /** The entry as it was given, for an error: text quoted and cut short, anything else named by its kind. */
    private static describeEntry(entry: unknown): string
    {
        return typeof entry === "string"
            ? JSON.stringify(entry.slice(0, AssetTagRenderer.MOST_ENTRY_CHARACTERS_SHOWN))
            : ValueKind.of(entry);
    }
}
