import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { SeededRandom } from "@voltis/modules/Testing/Internal/ModelCheck/SeededRandom";
import { HtmlPlacementReader } from "@voltis/modules/Testing/Internal/View/HtmlPlacementReader";
import type { MarkerPlacement } from "@voltis/modules/Testing/Internal/View/Types/MarkerPlacement";
import { ViewRenderHarness } from "@voltis/modules/Testing/Internal/View/ViewRenderHarness";
import { AttributeSet } from "@voltis/modules/View/AttributeSet";
import { SlotPosition } from "@voltis/modules/View/Enums/SlotPosition";
import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { TemplatePositionError } from "@voltis/modules/View/Errors/TemplatePositionError";
import { html } from "@voltis/modules/View/Helpers/html";
import { TemplateCompiler } from "@voltis/modules/View/Rendering/TemplateCompiler";
import type { TemplateOperation } from "@voltis/modules/View/Types/CompiledTemplate";

/**
 * The compiler's promise, checked against a real HTML parser: a value it
 * places is one the browser reads in the same place, and a place it
 * refuses is one where a value could do more than show.
 *
 * Each template is rendered with a unique marker as each value, and the
 * output is read with Bun's built-in `HTMLRewriter`, through
 * `HtmlPlacementReader`. Every marker must land where the compiler said
 * it would, and nowhere unsafe. For a refused place, the marker is
 * written where the value would have gone, with no escaping, and the
 * parser must find it somewhere unsafe, so the refusal is shown to be
 * needed and not only strict. The places the compiler refuses though a
 * browser would read them safely are listed apart, so a change to one is
 * a decision and not an accident.
 *
 * `HTMLRewriter` tokenises as a browser does but builds no document, so
 * this is a second reading of the HTML standard, not proof of what every
 * browser does.
 *
 * Two kinds of template text are known to put the compiler and the
 * parser at odds: the elements a browser reads as raw text that the
 * compiler does not know (`<xmp>`, `<plaintext>`, `<iframe>`, `<noembed>`,
 * `<noframes>`, `<noscript>`), and SVG and MathML, where the compiler
 * reads a `<title>` as it reads one in HTML. Generation leaves them out,
 * and each is pinned by a case below that states the disagreement as it
 * stands, so the case fails, and is rewritten as an agreement, once the
 * compiler agrees with the parser there.
 */

const MARKER_PREFIX = "vmk";

function markerFor(slotIndex: number): string
{
    return `${MARKER_PREFIX}${slotIndex}q`;
}

/** A template's text, from its pieces, as JavaScript hands a tag function one. */
function templateStrings(pieces: readonly string[]): TemplateStringsArray
{
    return Object.freeze(Object.assign([...pieces], { raw: Object.freeze([...pieces]) })) as unknown as TemplateStringsArray;
}

function compileOrRefusal(strings: TemplateStringsArray): readonly TemplateOperation[] | TemplatePositionError
{
    try
    {
        return TemplateCompiler.compile(strings, "AgreementView.render").operations;
    }
    catch (compileError)
    {
        if (compileError instanceof TemplatePositionError)
        {
            return compileError;
        }

        throw compileError;
    }
}

/** The value written into a slot the compiler accepted: a set of attributes between attributes, and text elsewhere. */
function markerValueFor(position: SlotPosition | "url", slotIndex: number): unknown
{
    return position === SlotPosition.TagAttributes
        ? AttributeSet.fromMap({ [`data-${markerFor(slotIndex)}`]: "1" })
        : markerFor(slotIndex);
}

/**
 * Whether one slot's placements agree with what the compiler said the
 * slot is: exactly one placement, nowhere unsafe, and of the kind the
 * compiler's position means.
 */
function disagreement(operation: TemplateOperation, placements: readonly MarkerPlacement[]): string | null
{
    if (operation.kind === "static" || operation.kind === "nonce")
    {
        return null;
    }

    const unsafe = placements.filter((placement) => HtmlPlacementReader.isUnsafe(placement));
    const position = operation.kind === "url-value" ? "url" : operation.position;

    if (position === SlotPosition.TagAttributes)
    {
        const named = placements.length === 1
            && placements[0]?.kind === "attribute-name"
            && placements[0].attribute.startsWith("data-");

        return named ? null : `a set of attributes landed in ${JSON.stringify(placements)}`;
    }

    if (placements.length !== 1 || unsafe.length > 0)
    {
        return `the value landed in ${JSON.stringify(placements)}`;
    }

    const placement = placements[0]!;

    switch (position)
    {
        case SlotPosition.Text:
            return placement.kind === "text" ? null : `a text value landed in ${placement.kind}`;
        case SlotPosition.PlainText:
            return placement.kind === "text" && (placement.element === "title" || placement.element === "textarea")
                ? null
                : `a title or textarea value landed in ${JSON.stringify(placement)}`;
        case SlotPosition.AttributeValue:
            return placement.kind === "attribute-value" ? null : `an attribute value landed in ${placement.kind}`;
        case "url":
            return placement.kind === "attribute-value" && operation.kind === "url-value" && placement.attribute === operation.attributeName.toLowerCase()
                ? null
                : `a URL value landed in ${JSON.stringify(placement)}`;
    }
}

let harness: ViewRenderHarness;

/** Renders a compiled template with a marker in each slot, and lists every slot whose marker landed elsewhere. */
async function disagreementsOf(pieces: readonly string[]): Promise<readonly string[] | "refused">
{
    const strings = templateStrings(pieces);
    const compiled = compileOrRefusal(strings);

    if (compiled instanceof TemplatePositionError)
    {
        return "refused";
    }

    const slotOperations = compiled.filter((operation) => operation.kind === "slot" || operation.kind === "url-value");
    const values: unknown[] = pieces.slice(1).map((_piece, slotIndex) => markerFor(slotIndex));

    for (const operation of slotOperations)
    {
        if (operation.kind === "slot")
        {
            values[operation.slotIndex] = markerValueFor(operation.position, operation.slotIndex);
        }
    }

    const rendered = await harness.render(html(strings, ...values));
    const problems: string[] = [];

    for (let slotIndex = 0; slotIndex < pieces.length - 1; slotIndex += 1)
    {
        const operation = slotOperations.find((candidate) => candidate.kind === "slot"
            ? candidate.slotIndex === slotIndex
            : candidate.kind === "url-value" && candidate.parts.some((part) => part.kind === "slot" && part.slotIndex === slotIndex));

        if (operation === undefined)
        {
            problems.push(`slot ${slotIndex} has no step`);
            continue;
        }

        const problem = disagreement(operation, await HtmlPlacementReader.placementsOf(rendered.html, markerFor(slotIndex)));

        if (problem !== null)
        {
            problems.push(`slot ${slotIndex}: ${problem}, in ${JSON.stringify(rendered.html)}`);
        }
    }

    return problems;
}

describe("TemplateCompiler against an HTML parser", () =>
{
    beforeEach(() =>
    {
        harness = ViewRenderHarness.install();
    });

    afterEach(() =>
    {
        harness.restore();
    });

    describe("a value the compiler places lands where it said, and nowhere unsafe", () =>
    {
        test.each([
            ["between tags", ["<p>", "</p>"]],
            ["between nested tags, in mixed case", ["<DiV><Span>", "</Span></DiV>"]],
            ["at the start and the end of a template", ["", " and ", ""]],
            ["in a title", ["<title>", "</title>"]],
            ["in a textarea, after markup-looking text", ["<textarea>", "</textarea>"]],
            ["in a double-quoted attribute", ["<p class=\"a ", "\">x</p>"]],
            ["in a single-quoted attribute", ["<p title='", "'>x</p>"]],
            ["in an attribute that holds > and quotes of the other kind", ["<p title=\"a > 'b' ", "\">x</p>"]],
            ["in a link's href", ["<a href=\"/users/", "?tab=", "\">x</a>"]],
            ["in an image's src", ["<img src=\"/img/", ".png\">"]],
            ["in an icon link's href", ["<link rel=\"icon\" href=\"/", ".ico\">"]],
            ["in a meta's content with no http-equiv", ["<meta name=\"description\" content=\"", "\">"]],
            ["after a comment has ended", ["<!-- note --><p>", "</p>"]],
            ["after an empty comment written <!-->, before a script", ["<!--><script>1</script><p>", "</p>"]],
            ["after an empty comment written <!--->, where a script follows", ["<!---><script> --></script><p>", "</p>"]],
            ["after a comment closed with --!>", ["<!-- a --!><p title=\"", "\">x</p>"]],
            ["after a script holding <!-- and an inner script has ended", ["<script><!-- <script></script> --></script><p>", "</p>"]],
            ["after a style has ended", ["<style>p { color: red; }</style><p>", "</p>"]],
            ["inside SVG, between tags", ["<svg><text>", "</text></svg>"]],
            ["between a tag's attributes", ["<p ", ">x</p>"]],
            ["between attributes, after a quoted value", ["<p class=\"a\"", ">x</p>"]],
            ["in an attribute after a > written in an earlier attribute's value", ["<p data-a=\">\" title=\"", "\">x</p>"]],
        ])("%s", async (_label, pieces) =>
        {
            expect(await disagreementsOf(pieces)).toEqual([]);
        });
    });

    describe("templates built by generation, every scanner state crossed with the text that can come before a value", () =>
    {
        const OPENERS = [
            "<p>", "</p>", "<p class=\"", "<p title='", "\"", "'", ">", "<", "</", " ", "x", "=",
            "<title>", "</title>", "<textarea>", "</textarea>", "<TITLE>", "</TiTlE>",
            "<!-- ", " -->", "<!--", "-->", "<!-->", "<!--->", "--!>", "--!", "<![CDATA[", "]]>", "<?", "<!x",
            "<script>", "</script>", "<SCRIPT>", "</ScRiPt>", "<script><!--",
            "<style>", "</style>",
            "<a href=\"", "<img src=\"", "<link rel=\"stylesheet\" href=\"", "<meta http-equiv=\"refresh\" content=\"",
            "<p ", "<p class=\"a\" ", "<p data-x=", "<iframe srcdoc=\"", "<p onclick=\"",
        ] as const;
        const CLOSERS = ["", "</p>", "\">x</p>", "'>x</p>", "</title>", "</textarea>", "</script>", "</style>", " -->", ">", "\">"] as const;
        const SEED_COUNT = 1_500;

        test(`every one of ${SEED_COUNT} generated templates the compiler accepts places its value where the parser reads it`, async () =>
        {
            const problems: string[] = [];
            let acceptedCount = 0;
            let refusedCount = 0;

            for (let seed = 1; seed <= SEED_COUNT; seed += 1)
            {
                const random = new SeededRandom(seed);
                const prefix = Array.from({ length: 1 + random.nextInteger(5) }, () => random.pick(OPENERS)).join("");
                const pieces = [prefix, random.pick(CLOSERS)];
                const outcome = await disagreementsOf(pieces);

                if (outcome === "refused")
                {
                    refusedCount += 1;
                    continue;
                }

                acceptedCount += 1;

                for (const problem of outcome)
                {
                    problems.push(`seed ${seed}, template ${JSON.stringify(pieces.join("${…}"))}: ${problem}`);
                }
            }

            expect(problems).toEqual([]);
            // The generation is only worth something if it reaches both sides.
            expect(acceptedCount).toBeGreaterThan(SEED_COUNT / 10);
            expect(refusedCount).toBeGreaterThan(SEED_COUNT / 10);
        }, 30_000);
    });

    describe("a place the compiler refuses is one where the parser finds a value somewhere unsafe", () =>
    {
        // Each payload is what a visitor could send, written where the value
        // would have gone with no escaping at all, as a template engine that
        // allowed the place would write it.
        test.each([
            [TemplatePositionReason.UnquotedAttribute, ["<p class=", ">x</p>"], "a onmouseover=@"],
            [TemplatePositionReason.InsideScript, ["<script>var a = 1; ", "</script>"], "@"],
            [TemplatePositionReason.InsideScript, ["<script><!-- <script></script> ", "</script>"], "@"],
            [TemplatePositionReason.InsideStyle, ["<style>p { color: ", "; }</style>"], "@"],
            [TemplatePositionReason.InsideComment, ["<!-- ", " -->"], "@"],
            [TemplatePositionReason.TagName, ["<", ">"], "img src=x onerror=@"],
            [TemplatePositionReason.TagName, ["<p", ">x</p>"], " onclick=@"],
            [TemplatePositionReason.AttributeName, ["<p data-", "=\"1\">x</p>"], "x onclick=@ z"],
            [TemplatePositionReason.EventHandlerAttribute, ["<p onclick=\"", "\">x</p>"], "@"],
            [TemplatePositionReason.StyleAttribute, ["<p style=\"", "\">x</p>"], "@"],
            [TemplatePositionReason.SrcsetAttribute, ["<img srcset=\"", "\">"], "@"],
            [TemplatePositionReason.SrcdocAttribute, ["<iframe srcdoc=\"", "\"></iframe>"], "@"],
            [TemplatePositionReason.AnimationAttribute, ["<svg><set attributeName=\"href\" to=\"", "\"></set></svg>"], "@"],
            [TemplatePositionReason.ScriptAddress, ["<script src=\"", "\"></script>"], "@"],
            [TemplatePositionReason.ScriptAddress, ["<svg><script href=\"", "\"></script></svg>"], "@"],
            [TemplatePositionReason.LinkAddress, ["<link rel=\"stylesheet\" href=\"", "\">"], "@"],
            [TemplatePositionReason.LinkAddress, ["<link href=\"", "\" rel=\"stylesheet\">"], "@"],
            [TemplatePositionReason.BaseAddress, ["<base href=\"", "\">"], "@"],
            [TemplatePositionReason.MetaDirective, ["<meta http-equiv=\"refresh\" content=\"", "\">"], "@"],
            [TemplatePositionReason.MetaDirective, ["<meta http-equiv=\"", "\">"], "@"],
            [TemplatePositionReason.AttributeSetOnRestrictedTag, ["<script ", "></script>"], "src=@"],
            [TemplatePositionReason.AttributeSetOnRestrictedTag, ["<meta ", ">"], "http-equiv=refresh content=@"],
            [TemplatePositionReason.AfterLessThanInTextElement, ["<svg><title><", "</title></svg>"], "img src=x onerror=@ "],
            [TemplatePositionReason.TagSlotNotSeparated, ["<p ", "=\"1\">x</p>"], "onclick"],
            // The page around a template goes on after it, here with ">".
            [TemplatePositionReason.UnterminatedTemplate, ["<p ", ""], "onclick=@"],
        ] as const)("%s, in %j, with %j", async (reason, pieces, payload) =>
        {
            const marker = markerFor(0);
            const compiled = compileOrRefusal(templateStrings(pieces));
            const written = `${pieces.join(payload.replace("@", marker))}${reason === TemplatePositionReason.UnterminatedTemplate ? ">" : ""}`;
            // A payload that is only an attribute's name carries no marker
            // of its own: the template's own value is what it takes over.
            const placements = await HtmlPlacementReader.placementsOf(written, payload.includes("@") ? marker : "1");

            expect(compiled instanceof TemplatePositionError ? compiled.reason : "accepted").toBe(reason);
            expect(placements.some((placement) => HtmlPlacementReader.isUnsafe(placement)) || payload === "onclick").toBe(true);

            if (payload === "onclick")
            {
                const reading = await HtmlPlacementReader.read(written);

                expect(reading.attributes.map((attribute) => attribute.name)).toContain("onclick");
            }
        });
    });

    describe("the places the compiler refuses though a browser reads the value safely", () =>
    {
        // Each is refused because the compiler cannot tell it apart from a
        // place that is unsafe. Kept here so that loosening one is a
        // decision someone makes, not a side effect.
        test.each([
            [TemplatePositionReason.AfterLessThanInTextElement, ["<title>a <", "</title>"], "a title in HTML is text to its end tag, but in SVG a < there opens a tag"],
            [TemplatePositionReason.AfterLessThanInTextElement, ["<textarea><", "</textarea>"], "a textarea is text to its end tag, but the compiler reads it with the same rule as a title"],
        ] as const)("%s, in %j: %s", async (reason, pieces) =>
        {
            const marker = markerFor(0);
            const compiled = compileOrRefusal(templateStrings(pieces));
            const placements = await HtmlPlacementReader.placementsOf(pieces.join(marker), marker);

            expect(compiled instanceof TemplatePositionError ? compiled.reason : "accepted").toBe(reason);
            expect(placements.some((placement) => HtmlPlacementReader.isUnsafe(placement))).toBe(false);
        });
    });

    describe("the known disagreements, stated as they stand", () =>
    {
        // A browser reads these elements' content as text up to the end
        // tag; the compiler reads markup in it.
        test.each([
            ["xmp", ["<xmp><a href=\"", "\">x</a></xmp>"]],
            ["plaintext", ["<plaintext><p class=\"", "\">"]],
            ["iframe", ["<iframe><img src=\"", "\"></iframe>"]],
            ["noembed", ["<noembed><p title=\"", "\">x</p></noembed>"]],
            ["noframes", ["<noframes><p title=\"", "\">x</p></noframes>"]],
            ["noscript", ["<noscript><img src=\"", "\"></noscript>"]],
        ] as const)("markup inside a %s element: the compiler places the value in an attribute, and the parser reads it as the element's text", async (element, pieces) =>
        {
            const outcome = await disagreementsOf(pieces);
            const placements = await HtmlPlacementReader.placementsOf(pieces.join(markerFor(0)), markerFor(0));

            expect(outcome).not.toBe("refused");
            expect(outcome.length).toBe(1);
            expect(placements).toEqual([{ kind: "text", element: element, ancestors: [element] }]);
        });

        test.each([
            ["xmp", ["<xmp><p title=\"</xmp><script>\">", "</script>"]],
            ["noscript", ["<noscript><p title=\"</noscript><script>\">", "</script>"]],
            ["iframe", ["<iframe><p title=\"</iframe><script>\">", "</script>"]],
        ] as const)("template text inside a %s element can lead the compiler to place a value as text where the parser reads a script", async (_element, pieces) =>
        {
            const compiled = compileOrRefusal(templateStrings(pieces));
            const placements = await HtmlPlacementReader.placementsOf(pieces.join(markerFor(0)), markerFor(0));

            expect(compiled instanceof TemplatePositionError).toBe(false);
            expect(placements).toEqual([{ kind: "text", element: "script", ancestors: ["script"] }]);
        });

        // Inside SVG a title holds markup; the compiler reads it as an HTML
        // title's text, so it loses its place in the markup.
        test("a link's attribute inside an SVG title: the compiler places the value as text after the title, and the parser reads it in the link's href", async () =>
        {
            const pieces = ["<svg><title><a href=\"</title>", "\">t</a></title></svg>"];
            const outcome = await disagreementsOf(pieces);
            const placements = await HtmlPlacementReader.placementsOf(pieces.join(markerFor(0)), markerFor(0));

            expect(outcome).not.toBe("refused");
            expect(outcome.length).toBe(1);
            expect(placements.map((placement) => placement.kind === "attribute-value" ? `${placement.element}.${placement.attribute}` : placement.kind)).toEqual(["a.href"]);
        });
    });
});
