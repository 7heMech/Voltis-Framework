import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { FrontEndBuildFiles } from "#voltis/modules/Testing/Internal/View/FrontEndBuildFiles";
import { ScriptedViewRenderContext } from "#voltis/modules/Testing/Internal/View/ScriptedViewRenderContext";
import { ViewRenderHarness } from "#voltis/modules/Testing/Internal/View/ViewRenderHarness";
import { AssetTagRenderer } from "#voltis/modules/View/Assets/AssetTagRenderer";
import { html } from "#voltis/modules/View/Helpers/html";
import type { Template } from "#voltis/modules/View/Template";
import { View } from "#voltis/modules/View/View";

/**
 * A page calls `assets()` from many places: its layout for the entry
 * every page shares, a view for an entry of its own, a component used
 * many times that pushes its entry to the head's stack. Entries share
 * chunks and stylesheets, and the page links each file once, where the
 * first call that reached it was written, with one `csp-nonce` meta
 * tag, and every tag carrying the request's nonce. A view renders before
 * the layout it returns, so a page's own call comes before its
 * layout's.
 */

const MAIN_ENTRY = "shared/resources/main.ts";
const WIDGET_ENTRY = "shared/resources/widget.ts";
const NONCE = "page-n0nce";

const MANIFEST = {
    [MAIN_ENTRY]: { file: "assets/main.js", isEntry: true, css: ["assets/main.css"], imports: ["_shared.js"] },
    [WIDGET_ENTRY]: { file: "assets/widget.js", isEntry: true, css: ["assets/widget.css"], imports: ["_shared.js"] },
    "_shared.js": { file: "assets/shared.js", css: ["assets/shared.css"] },
};

const EVERY_FILE = [
    "/build/assets/main.css",
    "/build/assets/shared.css",
    "/build/assets/main.js",
    "/build/assets/shared.js",
    "/build/assets/widget.css",
    "/build/assets/widget.js",
];

/** The layout: the shared entry in the head, then the head's stack, then the body. */
class PageLayout extends View<{ readonly body: unknown }>
{
    public static readonly displayName: string = "PageLayout";

    public render(): Template
    {
        return html`<html><head>${ this.assets(MAIN_ENTRY) }${ this.stack("head") }</head><body>${ this.props.body }</body></html>`;
    }
}

/** A component that brings its own entry, pushed to the head, wherever it is placed. */
class WidgetComponent extends View<object>
{
    public static readonly displayName: string = "WidgetComponent";

    public render(): Template
    {
        this.pushTo("head", this.assets(WIDGET_ENTRY));

        return html`<div class="widget"></div>`;
    }
}

/** A page that also asks for the shared entry in its body, as a view that does not know its layout already has it. */
class DashboardPage extends View<{ readonly widgetCount: number }>
{
    public static readonly displayName: string = "DashboardPage";

    public render(): PageLayout
    {
        const widgets = Array.from({ length: this.props.widgetCount }, () => new WidgetComponent({}));

        return new PageLayout({ body: html`<main>${ this.assets(MAIN_ENTRY) }${ widgets }</main>` });
    }
}

/** A page that leaves every entry to its layout and its components. */
class WidgetsPage extends View<{ readonly widgetCount: number }>
{
    public static readonly displayName: string = "WidgetsPage";

    public render(): PageLayout
    {
        const widgets = Array.from({ length: this.props.widgetCount }, () => new WidgetComponent({}));

        return new PageLayout({ body: html`<main>${ widgets }</main>` });
    }
}

function occurrencesOf(page: string, text: string): number
{
    return page.split(text).length - 1;
}

describe("assets() in a page", () =>
{
    let applicationRoot: string;
    let harness: ViewRenderHarness;

    beforeEach(() =>
    {
        applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-assets-in-a-page-"));
        new FrontEndBuildFiles(applicationRoot).writeManifest(MANIFEST);
        harness = ViewRenderHarness.install({
            assetTagRenderer: AssetTagRenderer.forApplication({ applicationBasePath: applicationRoot, isDevelopment: false }),
        });
    });

    afterEach(() =>
    {
        harness.restore();
        rmSync(applicationRoot, { recursive: true, force: true });
    });

    test("each file is linked once, across the layout, the page's own call, a stack push and a component used twenty times", async () =>
    {
        const page = (await harness.render(new DashboardPage({ widgetCount: 20 }), new ScriptedViewRenderContext({ nonce: NONCE }))).html;

        for (const file of EVERY_FILE)
        {
            expect(occurrencesOf(page, `"${file}"`)).toBe(1);
        }

        expect(occurrencesOf(page, "class=\"widget\"")).toBe(20);
    });

    test("in a page that leaves its entries to the layout, the layout's files come first in the head and the component's after, through the stack", async () =>
    {
        const page = (await harness.render(new WidgetsPage({ widgetCount: 2 }), new ScriptedViewRenderContext({ nonce: NONCE }))).html;
        const head = page.slice(page.indexOf("<head>"), page.indexOf("</head>"));
        const positions = EVERY_FILE.map((file) => head.indexOf(`"${file}"`));

        expect(positions.every((position) => position !== -1)).toBe(true);
        expect(positions).toEqual([...positions].sort((left, right) => left - right));
        expect(page.slice(page.indexOf("<body>"))).not.toContain("/build/");
    });

    test("a page's own render runs before its layout's, so the files its own call reaches are written where that call is, and the layout's call writes none of them again", async () =>
    {
        const page = (await harness.render(new DashboardPage({ widgetCount: 2 }), new ScriptedViewRenderContext({ nonce: NONCE }))).html;
        const head = page.slice(page.indexOf("<head>"), page.indexOf("</head>"));
        const main = page.slice(page.indexOf("<main>"), page.indexOf("</main>"));

        expect(main).toContain("<meta property=\"csp-nonce\"");
        expect(main).toContain("\"/build/assets/main.js\"");
        expect(head).not.toContain("\"/build/assets/main.js\"");
        expect(head).toContain("\"/build/assets/widget.js\"");
    });

    test("the page has one csp-nonce meta tag, and every tag carries the request's nonce", async () =>
    {
        const page = (await harness.render(new DashboardPage({ widgetCount: 3 }), new ScriptedViewRenderContext({ nonce: NONCE }))).html;
        const tags = page.match(/<(?:script|link|meta)\b[^>]*>/g) ?? [];

        expect(occurrencesOf(page, "<meta property=\"csp-nonce\"")).toBe(1);
        expect(tags.length).toBe(EVERY_FILE.length + 1);

        for (const tag of tags)
        {
            expect(tag).toContain(`nonce="${NONCE}"`);
        }
    });

    test("a render with no nonce writes no meta tag and no nonce attribute, and still links each file once", async () =>
    {
        const page = (await harness.render(new DashboardPage({ widgetCount: 3 }), new ScriptedViewRenderContext({ nonce: null }))).html;

        expect(page).not.toContain("nonce");

        for (const file of EVERY_FILE)
        {
            expect(occurrencesOf(page, `"${file}"`)).toBe(1);
        }
    });

    test("each page starts with nothing linked, so a second page links every file again", async () =>
    {
        const context = new ScriptedViewRenderContext({ nonce: NONCE });

        await harness.render(new DashboardPage({ widgetCount: 1 }), context);

        const secondPage = (await harness.render(new DashboardPage({ widgetCount: 1 }), context)).html;

        for (const file of EVERY_FILE)
        {
            expect(occurrencesOf(secondPage, `"${file}"`)).toBe(1);
        }

        expect(occurrencesOf(secondPage, "csp-nonce")).toBe(1);
    });
});
