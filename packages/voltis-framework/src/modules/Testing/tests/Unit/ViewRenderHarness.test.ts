import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { getGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { ScriptedViewRenderContext } from "#voltis/modules/Testing/Internal/View/ScriptedViewRenderContext";
import { ViewRenderHarness } from "#voltis/modules/Testing/Internal/View/ViewRenderHarness";
import { html } from "#voltis/modules/View/Helpers/html";
import type { Template } from "#voltis/modules/View/Template";
import { View } from "#voltis/modules/View/View";

/**
 * The View suites read a render's HTML and what the `View` channel
 * logged through this harness. A harness that left its capturing logger
 * in place, or handed one render's records to the next, would make a
 * case pass on a log line another case wrote.
 */
class GreetingView extends View<{ readonly name: string }>
{
    public render(): Template
    {
        return html`<p>Hello, ${ this.props.name }</p>`;
    }
}

class NonceView extends View
{
    public render(): Template
    {
        return html`<style>p { margin: 0; }</style>`;
    }
}

describe("ViewRenderHarness", () =>
{
    let harness: ViewRenderHarness;

    beforeEach(() =>
    {
        harness = ViewRenderHarness.install();
    });

    afterEach(() =>
    {
        harness.restore();
    });

    test("it renders a view with no request behind it and hands back the escaped HTML", async () =>
    {
        const rendered = await harness.render(new GreetingView({ name: "<Ada>" }));

        expect(rendered.html).toBe("<p>Hello, &lt;Ada&gt;</p>");
        expect(rendered.viewRecords).toEqual([]);
    });

    test("it renders with the context a case gives, so the context's nonce reaches the page", async () =>
    {
        const rendered = await harness.render(new NonceView(), new ScriptedViewRenderContext({ nonce: "n0nce" }));

        expect(rendered.html).toBe("<style nonce=\"n0nce\">p { margin: 0; }</style>");
    });

    test("the records it hands back are the View channel's, from this render only", async () =>
    {
        const blocked = await harness.render(html`<a href="${ "javascript:alert(1)" }">x</a>`);
        const clean = await harness.render(html`<a href="${ "/home" }">x</a>`);

        expect(blocked.html).toBe("<a href=\"about:invalid\">x</a>");
        expect(blocked.viewRecords).toHaveLength(1);
        expect(blocked.viewRecords[0]?.level).toBe("WARN");
        expect(clean.viewRecords).toEqual([]);
    });

    test("a render that throws rejects with what it threw", async () =>
    {
        await expect(harness.render(html`<p ${ "x" }></p>`)).rejects.toThrow();
    });

    test("restore() puts the global logger back as it was before install()", () =>
    {
        harness.restore();
        const loggerBefore = ensureTestLoggerBootstrapped();
        const second = ViewRenderHarness.install();

        expect(getGlobalLogger()).not.toBe(loggerBefore);
        second.restore();
        expect(getGlobalLogger()).toBe(loggerBefore);
        harness = ViewRenderHarness.install();
    });
});
