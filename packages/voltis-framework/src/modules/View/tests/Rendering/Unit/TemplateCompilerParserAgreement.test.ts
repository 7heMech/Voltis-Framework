import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { SeededRandom } from "@voltis/modules/Testing/Internal/ModelCheck/SeededRandom";
import { HtmlPlacementReader } from "@voltis/modules/Testing/Internal/View/HtmlPlacementReader";
import type { MarkerPlacement } from "@voltis/modules/Testing/Internal/View/Types/MarkerPlacement";
import { ViewRenderHarness } from "@voltis/modules/Testing/Internal/View/ViewRenderHarness";
import { AttributeSet } from "@voltis/modules/View/AttributeSet";
import { SlotPosition } from "@voltis/modules/View/Enums/SlotPosition";
import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { TemplatePositionError } from "@voltis/modules/View/Errors/TemplatePositionError";
import { ElementNamespace } from "@voltis/modules/View/Enums/ElementNamespace";
import { IntegrationPoint } from "@voltis/modules/View/Enums/IntegrationPoint";
import { html } from "@voltis/modules/View/Helpers/html";
import { MarkupContexts } from "@voltis/modules/View/Rendering/MarkupContexts";
import { TemplateCompiler } from "@voltis/modules/View/Rendering/TemplateCompiler";
import { StyleDeclarations } from "@voltis/modules/View/StyleDeclarations";
import type { TemplateOperation } from "@voltis/modules/View/Types/CompiledTemplate";
import type { MarkupContext } from "@voltis/modules/View/Types/MarkupContext";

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
 * browser does. It follows SVG and MathML, their integration points and
 * the HTML tags that leave them, and it reads a `<noscript>` as a browser
 * with scripting on does: as raw text. The compiler places a value inside
 * a `<noscript>` by the markup a browser with scripting off reads, so a
 * value the parser finds as the noscript's text, and nowhere else, is
 * where it belongs; the markup reading is pinned by the compiler's own
 * tests. The one rule the parser does not follow is an HTML end tag
 * closing the SVG around it, which the compiler refuses.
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

function compileOrRefusal(
    strings: TemplateStringsArray,
    context: MarkupContext = MarkupContexts.PAGE
): readonly TemplateOperation[] | TemplatePositionError
{
    try
    {
        return TemplateCompiler.compile(strings, "AgreementView.render", context).operations;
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

/**
 * The value written into a slot the compiler accepted: a set of attributes
 * between attributes, checked declarations in a style attribute, and text
 * elsewhere.
 */
function markerValueFor(position: SlotPosition | "url", slotIndex: number): unknown
{
    if (position === SlotPosition.TagAttributes)
    {
        return AttributeSet.fromMap({ [`data-${markerFor(slotIndex)}`]: "1" });
    }
    else if (position === SlotPosition.StyleAttributeValue)
    {
        return StyleDeclarations.fromMap({ color: markerFor(slotIndex) });
    }

    return markerFor(slotIndex);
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
    const onlyPlacement = placements.length === 1 ? placements[0] : undefined;

    // A browser with scripting on reads a noscript's content as raw text,
    // which shows nothing and runs nothing.
    if (onlyPlacement?.kind === "text" && onlyPlacement.ancestors.includes("noscript") && unsafe.length === 0)
    {
        return null;
    }

    if (position === SlotPosition.TagAttributes)
    {
        const named = placements.length === 1
            && placements[0]?.kind === "attribute-name"
            && placements[0].attribute.startsWith("data-");

        return named ? null : `a set of attributes landed in ${JSON.stringify(placements)}`;
    }

    // A style attribute is unsafe for any value but the declarations
    // styles() checked, which is what this slot was given: it must land
    // there, once, and nowhere else.
    if (position === SlotPosition.StyleAttributeValue)
    {
        return onlyPlacement?.kind === "attribute-value" && onlyPlacement.attribute === "style"
            ? null
            : `a style value landed in ${JSON.stringify(placements)}`;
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
            ["inside an SVG title, whose content is markup", ["<svg><title>", "</title></svg>"]],
            ["in an attribute inside an SVG title", ["<svg><title><a title=\"", "\">t</a></title></svg>"]],
            ["in a link's href inside an SVG title, past text that looks like its end tag", ["<svg><title><a href=\"</title>", "\">t</a></title></svg>"]],
            ["inside a paragraph inside a foreignObject", ["<svg><foreignObject><p>", "</p></foreignObject></svg>"]],
            ["inside an HTML title inside a foreignObject", ["<svg><foreignObject><title>", "</title></foreignObject></svg>"]],
            ["in an attribute inside an SVG style, whose content is markup", ["<svg><style><g title=\"", "\"></g></style></svg>"]],
            ["after an SVG style has closed", ["<svg><style>g{}</style><text>", "</text></svg>"]],
            ["after a paragraph leaves SVG", ["<svg><p>", "</p>"]],
            ["after a font with a colour leaves SVG", ["<svg><font color=\"red\"><b>", "</b></font>"]],
            ["inside a font with no attributes, which stays SVG", ["<svg><font><text>", "</text></font></svg>"]],
            ["inside a MathML mi", ["<math><mi>", "</mi></math>"]],
            ["inside an HTML title inside a MathML mi", ["<math><mi><title>", "</title></mi></math>"]],
            ["inside an annotation-xml whose encoding is HTML", ["<math><annotation-xml encoding=\"text/html\"><p>", "</p></annotation-xml></math>"]],
            ["after a CDATA section inside SVG", ["<svg><![CDATA[ <p title=\" ]]><text>", "</text></svg>"]],
            ["after a CDATA-looking comment in HTML", ["<p><![CDATA[ > ", " ]]></p>"]],
            ["in a title after the svg has closed", ["<svg><g></g></svg><title>", "</title>"]],
            ["after an xmp has ended", ["<xmp><b title=\"</xmp><p>", "</p>"]],
            ["inside a noscript, between tags", ["<noscript><p>", "</p></noscript>"]],
            ["inside a noscript, in a tracking pixel's src", ["<noscript><img src=\"/pixel?id=", "\"></noscript>"]],
            ["after a noscript has ended", ["<noscript><p>a</p></noscript><p>", "</p>"]],
            ["after an end tag whose quoted attribute holds >", ["<p>x</p title=\">\"><p>", "</p>"]],
            ["in an attribute after two slashes in a tag", ["<a //title=\"", "\">x</a>"]],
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
            "<xmp>", "</xmp>", "<iframe>", "</iframe>", "<noembed>", "</noembed>", "<noframes>", "</noframes>",
            "<noscript>", "</noscript>", "<NOSCRIPT>",
            "<svg>", "</svg>", "<math>", "</math>", "<g>", "</g>", "<title>", "<desc>", "</desc>",
            "<foreignObject>", "</foreignObject>", "<mi>", "</mi>", "<annotation-xml encoding=\"text/html\">", "</annotation-xml>",
            "<b>", "</b>", "<font color=\"red\">", "<font>", "</font>", "<path/>", "</br>",
            "</p x=\">\">", "</p title='", "<a //", "<a /", "/",
        ] as const;
        const CLOSERS = [
            "", "</p>", "\">x</p>", "'>x</p>", "</title>", "</textarea>", "</script>", "</style>", " -->", ">", "\">",
            "</xmp>", "</noscript>", "</g>", "</svg>", "</math>", "]]>",
        ] as const;
        // A template's outermost text, so generation reaches the inside of
        // SVG, MathML and a noscript with the elements closed after it.
        const WRAPPERS = [
            ["", ""],
            ["<svg>", "</svg>"],
            ["<svg><g>", "</g></svg>"],
            ["<math>", "</math>"],
            ["<svg><foreignObject>", "</foreignObject></svg>"],
            ["<svg><title>", "</title></svg>"],
            ["<math><mi>", "</mi></math>"],
            ["<noscript>", "</noscript>"],
        ] as const;
        const SEED_COUNT = 3_000;

        // A </p> or a </br> inside SVG or MathML leaves them as a <p> does,
        // but opens no element, so the parser's reader still reports the
        // text after one inside the SVG script or style it left. A template
        // whose only problem is a value reported in a script's or a style's
        // text, and that holds such an end tag after an <svg> or a <math>,
        // is set apart; the compiler's own tests pin how it reads them.
        const END_TAG_LEAVING_FOREIGN_CONTENT = /<(?:svg|math)[\t\n\f\r />][\s\S]*<\/(?:p|br)[\t\n\f\r />]/iu;

        const isTheReadersBlindSpot = function (pieces: readonly string[], outcome: readonly string[]): boolean
        {
            return outcome.length > 0
                && END_TAG_LEAVING_FOREIGN_CONTENT.test(pieces.join(""))
                && outcome.every((problem) => /the value landed in \[\{"kind":"text","element":"[^"]+","ancestors":\[[^\]]*"(?:script|style)"/u.test(problem));
        };

        test(`every one of ${SEED_COUNT} generated templates the compiler accepts places its value where the parser reads it`, async () =>
        {
            const problems: string[] = [];
            let acceptedCount = 0;
            let refusedCount = 0;
            let setApartCount = 0;

            for (let seed = 1; seed <= SEED_COUNT; seed += 1)
            {
                const random = new SeededRandom(seed);
                const [wrapperOpening, wrapperClosing] = random.pick(WRAPPERS);
                const prefix = Array.from({ length: 1 + random.nextInteger(5) }, () => random.pick(OPENERS)).join("");
                const pieces = [`${wrapperOpening}${prefix}`, `${random.pick(CLOSERS)}${wrapperClosing}`];
                const outcome = await disagreementsOf(pieces);

                if (outcome === "refused")
                {
                    refusedCount += 1;
                    continue;
                }

                if (isTheReadersBlindSpot(pieces, outcome))
                {
                    setApartCount += 1;
                    continue;
                }

                acceptedCount += 1;

                for (const problem of outcome)
                {
                    problems.push(`seed ${seed}, template ${JSON.stringify(pieces.join("${…}"))}: ${problem}`);
                }
            }

            expect(problems).toEqual([]);
            // The generation is only worth something if it reaches both sides,
            // and if what it sets apart stays a small share.
            expect(acceptedCount).toBeGreaterThan(SEED_COUNT / 10);
            expect(refusedCount).toBeGreaterThan(SEED_COUNT / 10);
            expect(setApartCount).toBeLessThan(SEED_COUNT / 100);
        }, 60_000);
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
            [TemplatePositionReason.AfterLessThanInTextElement, ["<title><", "</title>"], "/title><img src=x onerror=@ "],
            [TemplatePositionReason.InsideScript, ["<svg><script>", "</script></svg>"], "@"],
            [TemplatePositionReason.InsideStyle, ["<svg><style>", "</style></svg>"], "@"],
            [TemplatePositionReason.InsideRawTextElement, ["<xmp>", "</xmp>"], "</xmp><img src=x onerror=@>"],
            [TemplatePositionReason.InsideRawTextElement, ["<noembed>", "</noembed>"], "</noembed><img src=x onerror=@>"],
            [TemplatePositionReason.InsideCdata, ["<svg><![CDATA[", "]]></svg>"], "]]><script>@</script>"],
            [TemplatePositionReason.InsideEndTag, ["<p>x</p ", ">"], "x><img src=x onerror=@"],
            [TemplatePositionReason.AttributeDecidesHowContentIsRead, ["<math><annotation-xml encoding=\"", "\"><style>p{}</style><xmp><a title=\"</xmp><img src=x onerror=1>\"></a></xmp></annotation-xml></math>"], "text/html"],
            [TemplatePositionReason.TagSlotNotSeparated, ["<p ", "=\"1\">x</p>"], "onclick"],
            // The page around a template goes on after it, here with ">".
            [TemplatePositionReason.UnterminatedTemplate, ["<p ", ""], "onclick=@"],
        ] as const)("%s, in %j, with %j", async (reason, pieces, payload) =>
        {
            const marker = markerFor(0);
            const compiled = compileOrRefusal(templateStrings(pieces));
            const written = `${pieces.join(payload.replace("@", marker))}${reason === TemplatePositionReason.UnterminatedTemplate ? ">" : ""}`;
            // A payload that is only an attribute's name, or an encoding,
            // carries no marker of its own: what it takes over is the
            // template's own "1".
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

    describe("template text the compiler refuses, shown to change how the text after it is read", () =>
    {
        // Each template is refused for its own text. Written as it is, with
        // the enclosing template's text after it, the parser finds that
        // later text's value somewhere unsafe, where the enclosing
        // template's compiler, reading it apart, placed it safely.
        test.each([
            [
                TemplatePositionReason.NoscriptEndInMarkup,
                MarkupContexts.PAGE,
                ["<noscript><p title=\"</noscript><script>\">", "</script>"],
                "",
            ],
            [
                TemplatePositionReason.UnclosedElement,
                MarkupContexts.PAGE,
                ["<noscript>"],
                "<p title=\"</noscript><img src=x onerror=@>\">x</p>",
            ],
            [
                TemplatePositionReason.UnclosedElement,
                MarkupContexts.PAGE,
                ["<svg>"],
                "<![CDATA[ > <a href=\"]]><script>@</script>\">x</a>",
            ],
            [
                TemplatePositionReason.LeavesEnclosingForeignContent,
                { enclosingElement: { name: "g", namespace: ElementNamespace.Svg, integrationPoint: IntegrationPoint.None }, insideNoscript: false },
                ["<p></p>"],
                "</g><xmp><a title=\"</xmp><img src=x onerror=@>\"></a></xmp></svg>",
            ],
        ] as const)("%s", async (reason, context, pieces, textAfter) =>
        {
            const marker = markerFor(0);
            const compiled = compileOrRefusal(templateStrings(pieces), context);
            const enclosingOpening = context.enclosingElement === null ? "" : "<svg><g>";
            const written = `${enclosingOpening}${pieces.join(marker)}${textAfter.replace("@", marker)}`;
            const placements = await HtmlPlacementReader.placementsOf(written, marker);

            expect(compiled instanceof TemplatePositionError ? compiled.reason : "accepted").toBe(reason);
            expect(placements.some((placement) => HtmlPlacementReader.isUnsafe(placement))).toBe(true);
        });
    });

    describe("the places the compiler refuses though a browser reads the value safely", () =>
    {
        // Each is refused because the compiler cannot tell it apart from a
        // place that is unsafe. Kept here so that loosening one is a
        // decision someone makes, not a side effect.
        test.each([
            [TemplatePositionReason.AfterLessThanInTextElement, ["<title>a <", "</title>"], "a title is text to its end tag, but a value after a < could finish an end tag the template began"],
            [TemplatePositionReason.AfterLessThanInTextElement, ["<textarea><", "</textarea>"], "a textarea is text to its end tag, and the compiler reads it with the same rule as a title"],
            [TemplatePositionReason.PlaintextElement, ["<plaintext>", ""], "everything after a plaintext is text, the rest of the page included, which breaks the page though it runs nothing"],
            [TemplatePositionReason.UnfollowableEndTag, ["<svg><g></x><text>", "</text></g></svg>"], "a browser ignores an end tag inside SVG that closes no element, but one that does may close the SVG itself"],
            [TemplatePositionReason.MisnestedSvgOrMath, ["<svg><math><mi>", "</mi></math></svg>"], "a math inside SVG is an SVG element to a browser, and HTML parsers differ in how they read what is inside it"],
        ] as const)("%s, in %j: %s", async (reason, pieces) =>
        {
            const marker = markerFor(0);
            const compiled = compileOrRefusal(templateStrings(pieces));
            const placements = await HtmlPlacementReader.placementsOf(pieces.join(marker), marker);

            expect(compiled instanceof TemplatePositionError ? compiled.reason : "accepted").toBe(reason);
            expect(placements.some((placement) => HtmlPlacementReader.isUnsafe(placement))).toBe(false);
        });
    });

    describe("the elements a browser reads as raw text, and SVG and MathML, read as the parser reads them", () =>
    {
        test.each([
            ["xmp", ["<xmp><a href=\"", "\">x</a></xmp>"], TemplatePositionReason.InsideRawTextElement],
            ["iframe", ["<iframe><img src=\"", "\"></iframe>"], TemplatePositionReason.InsideRawTextElement],
            ["noembed", ["<noembed><p title=\"", "\">x</p></noembed>"], TemplatePositionReason.InsideRawTextElement],
            ["noframes", ["<noframes><p title=\"", "\">x</p></noframes>"], TemplatePositionReason.InsideRawTextElement],
            ["plaintext", ["<plaintext><p class=\"", "\">"], TemplatePositionReason.PlaintextElement],
        ] as const)("markup inside a %s element is its text, so a value there is refused", async (element, pieces, reason) =>
        {
            const compiled = compileOrRefusal(templateStrings(pieces));
            const placements = await HtmlPlacementReader.placementsOf(pieces.join(markerFor(0)), markerFor(0));

            expect(compiled instanceof TemplatePositionError ? compiled.reason : "accepted").toBe(reason);
            expect(placements).toEqual([{ kind: "text", element: element, ancestors: [element] }]);
        });

        test("markup inside a noscript is placed as markup, and a browser with scripting on reads it as the noscript's text", async () =>
        {
            const pieces = ["<noscript><img src=\"", "\"></noscript>"];
            const placements = await HtmlPlacementReader.placementsOf(pieces.join(markerFor(0)), markerFor(0));

            expect(await disagreementsOf(pieces)).toEqual([]);
            expect(placements).toEqual([{ kind: "text", element: "noscript", ancestors: ["noscript"] }]);
        });

        test.each([
            ["xmp", ["<xmp><p title=\"</xmp><script>\">", "</script>"], TemplatePositionReason.InsideScript],
            ["iframe", ["<iframe><p title=\"</iframe><script>\">", "</script>"], TemplatePositionReason.InsideScript],
            ["noscript", ["<noscript><p title=\"</noscript><script>\">", "</script>"], TemplatePositionReason.NoscriptEndInMarkup],
        ] as const)("template text inside a %s element that ends it early, before a script, is refused, where the parser reads the value as script", async (_element, pieces, reason) =>
        {
            const compiled = compileOrRefusal(templateStrings(pieces));
            const placements = await HtmlPlacementReader.placementsOf(pieces.join(markerFor(0)), markerFor(0));

            expect(compiled instanceof TemplatePositionError ? compiled.reason : "accepted").toBe(reason);
            expect(placements).toEqual([{ kind: "text", element: "script", ancestors: ["script"] }]);
        });

        test("a link's href inside an SVG title is placed as a URL, where the parser reads it", async () =>
        {
            const pieces = ["<svg><title><a href=\"</title>", "\">t</a></title></svg>"];
            const placements = await HtmlPlacementReader.placementsOf(pieces.join(markerFor(0)), markerFor(0));

            expect(await disagreementsOf(pieces)).toEqual([]);
            expect(placements.map((placement) => placement.kind === "attribute-value" ? `${placement.element}.${placement.attribute}` : placement.kind)).toEqual(["a.href"]);
        });

        test("an onclick inside an SVG title, past text that looks like its end tag, is refused, where the parser reads it", async () =>
        {
            const pieces = ["<svg><title><a onclick=\"//</title>", "\">t</a></title></svg>"];
            const compiled = compileOrRefusal(templateStrings(pieces));
            const placements = await HtmlPlacementReader.placementsOf(pieces.join(markerFor(0)), markerFor(0));

            expect(compiled instanceof TemplatePositionError ? compiled.reason : "accepted").toBe(TemplatePositionReason.EventHandlerAttribute);
            expect(placements.some((placement) => HtmlPlacementReader.isUnsafe(placement))).toBe(true);
        });

        test("an attribute written after two slashes in a tag is read by its own name, as the parser reads it", async () =>
        {
            const pieces = ["<a //onclick=\"", "\">x</a>"];
            const compiled = compileOrRefusal(templateStrings(pieces));
            const placements = await HtmlPlacementReader.placementsOf(pieces.join(markerFor(0)), markerFor(0));

            expect(compiled instanceof TemplatePositionError ? compiled.reason : "accepted").toBe(TemplatePositionReason.EventHandlerAttribute);
            expect(placements.map((placement) => placement.kind === "attribute-value" ? placement.attribute : placement.kind)).toEqual(["onclick"]);
        });

        test("an end tag's quoted attribute that holds > does not end the tag, as the parser reads it", async () =>
        {
            const pieces = ["<p>x</p x=\"><a title='\">  <script>", "</script>"];
            const compiled = compileOrRefusal(templateStrings(pieces));
            const placements = await HtmlPlacementReader.placementsOf(pieces.join(markerFor(0)), markerFor(0));

            expect(compiled instanceof TemplatePositionError ? compiled.reason : "accepted").toBe(TemplatePositionReason.InsideScript);
            expect(placements).toEqual([{ kind: "text", element: "script", ancestors: ["script"] }]);
        });
    });
});
