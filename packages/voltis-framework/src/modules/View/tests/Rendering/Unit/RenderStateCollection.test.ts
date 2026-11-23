import { describe, expect, test } from "bun:test";

import { GarbageCollectionProbe } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import type { LabelledReference } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import { ScriptedViewRenderContext } from "@voltis/modules/Testing/Internal/View/ScriptedViewRenderContext";
import { html } from "@voltis/modules/View/Helpers/html";
import { raw } from "@voltis/modules/View/Helpers/raw";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "@voltis/modules/View/Template";
import { View } from "@voltis/modules/View/View";

/**
 * One renderer serves every request for the life of the process, and it
 * keeps each template's compiled steps. Those steps hold the template's
 * own text and nothing of a render, so a render's props, the values it
 * wrote, what it pushed to a stack and its context are all free to be
 * collected once the render returns. A render state kept by the renderer
 * would keep every visitor's data alive, and could leak it into a later
 * page.
 *
 * Each case renders several times and asks about every render but the
 * last, with the renderer held to the end, so an object can go only if
 * the renderer let go of it.
 */
class ProfileView extends View<{ readonly profile: { readonly name: string; readonly notes: readonly string[] } }>
{
    public render(): Template
    {
        this.pushTo("head", html`<meta name="profile" content="${ this.props.profile.name }">`);

        return html`<head>${ this.stack("head") }</head><h1>${ this.props.profile.name }</h1>${ this.props.profile.notes.map((note) => html`<p>${ note }</p>`) }`;
    }
}

describe("what a render leaves behind", () =>
{
    test("a render's props, its values and its context are collectable once it returns, with the renderer still held", async () =>
    {
        const renderer = new ViewRenderer(new HtmlSanitiser());
        const runs: LabelledReference[][] = [];

        for (let run = 0; run < 5; run += 1)
        {
            runs.push((() =>
            {
                const profile = { name: `visitor-${run}`, notes: Array.from({ length: 50 }, (_unused, index) => `note ${index}`) };
                const value = { text: `value-${run}` };
                const context = new ScriptedViewRenderContext({ nonce: `nonce-${run}` });

                renderer.renderWithContext(new ProfileView({ profile: profile }), context);
                renderer.render(html`<p>${ value.text }</p>${ raw(`<i>${run}</i>`) }`);

                return [
                    GarbageCollectionProbe.labelled(`run ${run}'s props`, profile),
                    GarbageCollectionProbe.labelled(`run ${run}'s value`, value),
                    GarbageCollectionProbe.labelled(`run ${run}'s context`, context),
                ];
            })());
        }

        expect(await GarbageCollectionProbe.earlierRunsObjectsStillHeld(runs)).toEqual([]);
        // Held to the end, so what went cannot have gone with the renderer.
        expect(renderer.render(html`<p>${ "still here" }</p>`)).toBe("<p>still here</p>");
    }, 20_000);
});
