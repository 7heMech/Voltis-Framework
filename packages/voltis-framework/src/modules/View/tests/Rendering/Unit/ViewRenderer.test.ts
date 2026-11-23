import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FrontEndBuildFiles } from "@voltis/modules/Testing/Internal/View/FrontEndBuildFiles";
import { ScriptedViewRenderContext } from "@voltis/modules/Testing/Internal/View/ScriptedViewRenderContext";
import { AssetTagRenderer } from "@voltis/modules/View/Assets/AssetTagRenderer";
import { InvalidRenderableError } from "@voltis/modules/View/Errors/InvalidRenderableError";
import { html } from "@voltis/modules/View/Helpers/html";
import { raw } from "@voltis/modules/View/Helpers/raw";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "@voltis/modules/View/Template";
import { View } from "@voltis/modules/View/View";

/**
 * The renderer renders a view or a template, and nothing else: anything
 * else it is handed is refused before a render begins, by what it is,
 * with nothing of it in the message. A refusal leaves the renderer
 * usable, since one renderer serves every request.
 */
class HelloView extends View<{ readonly name: string }>
{
    public render(): Template
    {
        return html`<p>Hello, ${ this.props.name }</p>`;
    }
}

class NotAView
{
    public render(): Template
    {
        return html`<p>forged</p>`;
    }
}

const renderer = new ViewRenderer(new HtmlSanitiser());

/** Every kind of input the renderer refuses, with a phrase only its message has. */
const REFUSED_INPUTS: readonly (readonly [label: string, input: unknown, phrase: string])[] = [
    ["null", null, "was given null to render."],
    ["undefined", undefined, "was given undefined to render."],
    ["text", "<p>secret-text</p>", "Write the HTML as a template"],
    ["a view's class", HelloView, "give the renderer an instance of it"],
    ["a Promise", Promise.resolve(html`<p>x</p>`), "Await it first"],
    ["an array", [html`<p>x</p>`], "Put the array inside a template"],
    ["a plain object", { strings: ["<p>"], values: [] }, "A class given to response.view() must extend View."],
    ["an instance of a class that is not a view", new NotAView(), "A class given to response.view() must extend View."],
    ["trusted HTML", raw("<p>x</p>"), "was given an object to render."],
    ["an object forging a view's shape", { props: {}, render: () => html`<p>x</p>` }, "was given an object to render."],
    ["a number", 7, "was given a number to render."],
    ["a boolean", true, "was given a boolean to render."],
    ["a symbol", Symbol("s"), "was given a symbol to render."],
    ["a bigint", 9n, "was given a bigint to render."],
];

describe("ViewRenderer", () =>
{
    test("it renders a view, and a template, with no request behind the render", () =>
    {
        expect(renderer.render(new HelloView({ name: "<Ada>" }))).toBe("<p>Hello, &lt;Ada&gt;</p>");
        expect(renderer.render(html`<i>${ 1 }</i>`)).toBe("<i>1</i>");
    });

    test("renderWithContext() renders with the context given, whose nonce reaches the page's tags", () =>
    {
        expect(renderer.renderWithContext(html`<script>1</script>`, new ScriptedViewRenderContext({ nonce: "n-1" })))
            .toBe("<script nonce=\"n-1\">1</script>");
        expect(renderer.render(html`<script>1</script>`)).toBe("<script>1</script>");
    });

    describe.each([
        ["render()", (input: unknown) => renderer.render(input as Template)],
        ["renderWithContext()", (input: unknown) => renderer.renderWithContext(input as Template, new ScriptedViewRenderContext())],
    ] as const)("what %s refuses", (_entryPoint, renderInput) =>
    {
        test.each(REFUSED_INPUTS)("%s, by what it is", (_label, input, phrase) =>
        {
            const refusal = FailureCapture.thrown(() => renderInput(input));

            expect(refusal).toBeInstanceOf(InvalidRenderableError);
            expect((refusal as InvalidRenderableError).code).toBe("view-invalid-renderable");
            expect((refusal as InvalidRenderableError).message).toContain(phrase);
        });

        test("text it is given is never repeated in the message", () =>
        {
            const refusal = FailureCapture.thrown(() => renderInput("<p>secret-text</p>")) as InvalidRenderableError;

            expect(refusal.message).not.toContain("secret-text");
        });

        test("the renderer still renders after a refusal", () =>
        {
            FailureCapture.thrown(() => renderInput(null));

            expect(renderInput(new HelloView({ name: "again" }))).toBe("<p>Hello, again</p>");
        });
    });
});

/**
 * The server asks the renderer, as it starts, whether pages have a
 * front end to load: a build, or in development a running Vite
 * development server. A renderer built with no front end has none, and
 * its manifest reading does nothing.
 */
describe("ViewRenderer and the application's front end", () =>
{
    let applicationRoot: string;
    let files: FrontEndBuildFiles;

    beforeEach(() =>
    {
        applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-renderer-front-end-"));
        files = new FrontEndBuildFiles(applicationRoot);
    });

    afterEach(() =>
    {
        rmSync(applicationRoot, { recursive: true, force: true });
    });

    function rendererFor(isDevelopment: boolean): ViewRenderer
    {
        return new ViewRenderer(new HtmlSanitiser(), AssetTagRenderer.forApplication({ applicationBasePath: applicationRoot, isDevelopment: isDevelopment }));
    }

    test("a renderer built with no tag renderer has no front end, no development server, and reads no manifest", () =>
    {
        const renderer = new ViewRenderer(new HtmlSanitiser());

        expect(renderer.hasFrontEnd()).toBe(false);
        expect(renderer.frontEndDevelopmentServerOrigin()).toBeNull();
        expect(() => renderer.loadAssetManifest()).not.toThrow();
    });

    test("with no build and no development server there is no front end", () =>
    {
        expect(rendererFor(true).hasFrontEnd()).toBe(false);
    });

    test("a build is a front end, in either environment", () =>
    {
        files.writeManifest({ "shared/resources/main.ts": { file: "assets/main.js", isEntry: true } });

        expect([rendererFor(false).hasFrontEnd(), rendererFor(true).hasFrontEnd()]).toEqual([true, true]);
    });

    test("a running development server is a front end in development only", () =>
    {
        files.writeHotFile("http://localhost:5173");

        expect(rendererFor(true).hasFrontEnd()).toBe(true);
        expect(rendererFor(true).frontEndDevelopmentServerOrigin()).toBe("http://localhost:5173");
        expect(rendererFor(false).hasFrontEnd()).toBe(false);
    });
});
