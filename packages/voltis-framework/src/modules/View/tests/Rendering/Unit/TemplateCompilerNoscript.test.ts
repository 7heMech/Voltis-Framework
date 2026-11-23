import { describe, expect, test } from "bun:test";

import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { TemplatePositionError } from "@voltis/modules/View/Errors/TemplatePositionError";
import { MarkupContexts } from "@voltis/modules/View/Rendering/MarkupContexts";
import { TemplateCompiler } from "@voltis/modules/View/Rendering/TemplateCompiler";
import type { TemplateOperation } from "@voltis/modules/View/Types/CompiledTemplate";
import type { MarkupContext } from "@voltis/modules/View/Types/MarkupContext";

/**
 * A `<noscript>` is read two ways. A browser with scripting off reads
 * its content as markup, as the compiler does, and one with scripting on
 * reads it as raw text up to the first `</noscript`. A value placed by
 * the markup reading is written with its "<" escaped, so it can never
 * end the element early in the other reading. What the compiler refuses
 * is template text that writes a `</noscript` anywhere the two readings
 * would part: inside a tag, an attribute, a comment or raw text.
 */

/** A tag that hands back a template's text, for the compiler, with its values ignored. */
function text(strings: TemplateStringsArray, ..._values: unknown[]): TemplateStringsArray
{
    return strings;
}

const INSIDE_NOSCRIPT: MarkupContext = { enclosingElement: null, insideNoscript: true };

function compile(strings: TemplateStringsArray, context: MarkupContext = MarkupContexts.PAGE): readonly TemplateOperation[]
{
    return TemplateCompiler.compile(strings, "NoscriptView.render", context).operations;
}

function reasonRefused(strings: TemplateStringsArray, context: MarkupContext = MarkupContexts.PAGE): TemplatePositionReason | "accepted"
{
    try
    {
        compile(strings, context);
    }
    catch (compileError)
    {
        if (compileError instanceof TemplatePositionError)
        {
            return compileError.reason;
        }

        throw compileError;
    }

    return "accepted";
}

/** Each slot's position, and whether it sits inside a noscript as a browser with scripting on reads it. */
function slotsOf(strings: TemplateStringsArray, context: MarkupContext = MarkupContexts.PAGE): readonly string[]
{
    return compile(strings, context).flatMap((operation) =>
    {
        if (operation.kind === "slot")
        {
            return [`${operation.position}${operation.context.insideNoscript ? " in noscript" : ""}`];
        }

        return operation.kind === "url-value" ? [`url:${operation.attributeName}`] : [];
    });
}

describe("TemplateCompiler and <noscript>", () =>
{
    describe("a value inside one is placed by the markup a browser with scripting off reads", () =>
    {
        test.each([
            ["between tags", text`<noscript><p>${0}</p></noscript>`, ["text in noscript"]],
            ["in an attribute", text`<noscript><p class="${0}">x</p></noscript>`, ["attribute-value in noscript"]],
            ["in an image's src, a tracking pixel", text`<noscript><img src="/pixel?id=${0}"></noscript>`, ["url:src"]],
            ["between a tag's attributes", text`<noscript><img ${0}></noscript>`, ["tag-attributes in noscript"]],
            ["in a stylesheet fallback's title", text`<noscript><link rel="stylesheet" href="/a.css" title="${0}"></noscript>`, ["attribute-value in noscript"]],
            ["after the noscript, which is outside it", text`<noscript>a</noscript><p>${0}</p>`, ["text"]],
            ["after an end tag written in capitals", text`<noscript>a</NoScript ><p>${0}</p>`, ["text"]],
            ["after a < that turned out to be text, before the end tag", text`<noscript><</noscript><p>${0}</p>`, ["text"]],
            ["inside, after a longer tag name that is not its end", text`<noscript></noscriptx>${0}</noscript>`, ["text in noscript"]],
            // The first </noscript ends the raw text for a browser with
            // scripting on, so what follows is outside it there; the markup
            // reading has it inside the outer element, which is HTML too.
            ["after a nested noscript's end tag", text`<noscript><noscript></noscript>${0}</noscript>`, ["text"]],
        ])("%s", (_label, strings, expected) =>
        {
            expect(slotsOf(strings)).toEqual(expected);
        });
    });

    describe("a </noscript the two readings would part at is refused", () =>
    {
        test.each([
            ["in a double-quoted attribute", text`<noscript><p title="</noscript>">x</p></noscript>`],
            ["in a single-quoted attribute", text`<noscript><p title='</noscript>'>x</p></noscript>`],
            ["in an unquoted attribute", text`<noscript><p title=</noscript>>x</p></noscript>`],
            ["in a comment", text`<noscript><!-- </noscript> --></noscript>`],
            ["in a style", text`<noscript><style></noscript></style></noscript>`],
            ["in a script", text`<noscript><script></noscript></script></noscript>`],
            ["in a textarea", text`<noscript><textarea></noscript></textarea></noscript>`],
            ["in a tag, between attributes", text`<noscript><p </noscript>>x</p></noscript>`],
            ["followed by a slash", text`<noscript><p title="</noscript/">x</p></noscript>`],
            ["at the end of a piece of text, where the value after it could begin with a space", text`<noscript><p title="</noscript${0}">x</p></noscript>`],
        ])("%s", (_label, strings) =>
        {
            expect(reasonRefused(strings)).toBe(TemplatePositionReason.NoscriptEndInMarkup);
        });

        test("one left open is refused, since the text after the template would be read inside it", () =>
        {
            expect(reasonRefused(text`<noscript><p>${0}</p>`)).toBe(TemplatePositionReason.UnclosedElement);
        });

        test("a value straight after </noscript is refused as part of the end tag's name", () =>
        {
            expect(reasonRefused(text`<noscript>a</noscript${0}>`)).toBe(TemplatePositionReason.TagName);
        });
    });

    describe("a noscript inside SVG or MathML", () =>
    {
        test("is an SVG element like any other, whose content is markup to every browser", () =>
        {
            expect(reasonRefused(text`<svg><noscript><g title="</noscript>"></g></noscript></svg>`)).toBe("accepted");
        });

        test("is HTML's inside a foreignObject, and read both ways there", () =>
        {
            expect(reasonRefused(text`<svg><foreignObject><noscript><p title="</noscript>"></p></noscript></foreignObject></svg>`))
                .toBe(TemplatePositionReason.NoscriptEndInMarkup);
        });
    });

    describe("a template compiled for a place inside a noscript", () =>
    {
        test("records its values as inside the noscript", () =>
        {
            expect(slotsOf(text`<p>${0}</p>`, INSIDE_NOSCRIPT)).toEqual(["text in noscript"]);
        });

        test("may end the noscript between tags, since both readings then agree that it has ended", () =>
        {
            expect(slotsOf(text`a</noscript><p>${0}</p>`, INSIDE_NOSCRIPT)).toEqual(["text"]);
        });

        test("is refused for a </noscript inside an attribute, as the template around it would be", () =>
        {
            expect(reasonRefused(text`<p title="</noscript>">x</p>`, INSIDE_NOSCRIPT)).toBe(TemplatePositionReason.NoscriptEndInMarkup);
        });

        test("needs no end tag of its own, since the noscript is the enclosing template's", () =>
        {
            expect(reasonRefused(text`<p>${0}</p>`, INSIDE_NOSCRIPT)).toBe("accepted");
        });
    });
});
