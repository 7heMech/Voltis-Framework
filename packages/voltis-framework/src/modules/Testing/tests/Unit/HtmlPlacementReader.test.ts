import { describe, expect, test } from "bun:test";

import { HtmlPlacementReader } from "#voltis/modules/Testing/Internal/View/HtmlPlacementReader";

/**
 * The template compiler's cross-check reads rendered HTML through this
 * reader: a marker the reader put in the wrong place would make a safe
 * placement look unsafe, or, worse, an unsafe one look safe. Each case
 * pins what a parser reads, as the HTML standard has it.
 */
describe("HtmlPlacementReader", () =>
{
    test("text is reported with the elements open around it, outermost first", async () =>
    {
        expect(await HtmlPlacementReader.placementsOf("<div><p>a vmk1 b</p></div>", "vmk1")).toEqual([
            { kind: "text", element: "p", ancestors: ["div", "p"] },
        ]);
    });

    test("an attribute's value and an attribute's name are told apart, and names are matched in any case", async () =>
    {
        expect(await HtmlPlacementReader.placementsOf("<a HREF=\"/x vmk2\" class=\"c\">t</a>", "vmk2")).toEqual([
            { kind: "attribute-value", element: "a", attribute: "href", elementAttributes: [["href", "/x vmk2"], ["class", "c"]], attributeIndex: 0 },
        ]);
        expect(await HtmlPlacementReader.placementsOf("<img src=x VMK3>", "VMK3")).toEqual([
            { kind: "attribute-name", element: "img", attribute: "vmk3" },
        ]);
    });

    test("a comment is reported apart from text", async () =>
    {
        expect(await HtmlPlacementReader.placementsOf("<p>a</p><!-- vmk4 -->", "vmk4")).toEqual([{ kind: "comment" }]);
    });

    test("text inside a title or a textarea is text, a < in it included, as a parser reads it", async () =>
    {
        expect(await HtmlPlacementReader.placementsOf("<title>a <b> vmk5</title>", "vmk5")).toEqual([
            { kind: "text", element: "title", ancestors: ["title"] },
        ]);
        expect(await HtmlPlacementReader.placementsOf("<textarea><i>vmk6</textarea>", "vmk6")).toEqual([
            { kind: "text", element: "textarea", ancestors: ["textarea"] },
        ]);
    });

    test("a script's text after <!-- <script> </script> is still that script's, so the marker is in the script", async () =>
    {
        const placements = await HtmlPlacementReader.placementsOf(
            "<script>var x = \"<!-- <script> </script> vmk7\"; </script><p>after</p>",
            "vmk7"
        );

        expect(placements).toEqual([{ kind: "text", element: "script", ancestors: ["script"] }]);
        expect(HtmlPlacementReader.isUnsafe(placements[0]!)).toBe(true);
    });

    test("a run of text the parser hands over in several chunks is joined before it is read", async () =>
    {
        const reading = await HtmlPlacementReader.read("<title>a <b> c</title>");

        expect(reading.textNodes).toEqual([{ text: "a <b> c", ancestors: ["title"] }]);
    });

    test("an element closed by its end tag leaves the stack, and a void element never joins it", async () =>
    {
        const reading = await HtmlPlacementReader.read("<p>one</p><br><span>two</span>");

        expect(reading.textNodes).toEqual([
            { text: "one", ancestors: ["p"] },
            { text: "two", ancestors: ["span"] },
        ]);
    });

    test("a link inside an SVG title is a real element", async () =>
    {
        expect(await HtmlPlacementReader.placementsOf("<svg><title><a href=\"u\">vmk8</a></title></svg>", "vmk8")).toEqual([
            { kind: "text", element: "a", ancestors: ["svg", "title", "a"] },
        ]);
    });

    test("a tag that leaves SVG closes the SVG elements around it, a script among them, so text inside it is not the script's", async () =>
    {
        expect(await HtmlPlacementReader.placementsOf("<svg><g><script>--!<p>vmk9</p></script></g></svg>", "vmk9")).toEqual([
            { kind: "text", element: "p", ancestors: ["p"] },
        ]);
    });

    test("an HTML element inside a MathML text integration point stays inside it", async () =>
    {
        expect(await HtmlPlacementReader.placementsOf("<math><mi><b>vmk10</b></mi></math>", "vmk10")).toEqual([
            { kind: "text", element: "b", ancestors: ["math", "mi", "b"] },
        ]);
    });

    test("text straight after a </br> that leaves SVG is still reported inside the SVG, which HTMLRewriter gives no sign of having left", async () =>
    {
        expect(await HtmlPlacementReader.placementsOf("<svg><script></br>vmk11</script></svg>", "vmk11")).toEqual([
            { kind: "text", element: "script", ancestors: ["svg", "script"] },
        ]);
    });

    test("isUnsafe() names a comment, an attribute name, and script and style text, and not ordinary text", () =>
    {
        expect(HtmlPlacementReader.isUnsafe({ kind: "comment" })).toBe(true);
        expect(HtmlPlacementReader.isUnsafe({ kind: "attribute-name", element: "p", attribute: "x" })).toBe(true);
        expect(HtmlPlacementReader.isUnsafe({ kind: "text", element: "style", ancestors: ["style"] })).toBe(true);
        expect(HtmlPlacementReader.isUnsafe({ kind: "text", element: "b", ancestors: ["script", "b"] })).toBe(true);
        expect(HtmlPlacementReader.isUnsafe({ kind: "text", element: "p", ancestors: ["p"] })).toBe(false);
        expect(HtmlPlacementReader.isUnsafe({ kind: "text", element: null, ancestors: [] })).toBe(false);
    });

    test.each([
        ["an event handler", "a", "onclick", [], true],
        ["a style attribute", "p", "style", [], true],
        ["srcset", "img", "srcset", [], true],
        ["imagesrcset", "link", "imagesrcset", [], true],
        ["srcdoc", "iframe", "srcdoc", [], true],
        ["any attribute of an SVG set element", "set", "to", [], true],
        ["any attribute of an SVG animateMotion element", "animatemotion", "path", [], true],
        ["a script's src", "script", "src", [], true],
        ["an SVG script's xlink:href", "script", "xlink:href", [], true],
        ["a base's href", "base", "href", [], true],
        ["a stylesheet link's href", "link", "href", [["rel", "Alternate StyleSheet"], ["href", "x"]], true],
        ["a module preload's href", "link", "href", [["rel", "modulepreload"], ["href", "x"]], true],
        ["a link's href when its first rel is icon, though a second says stylesheet", "link", "href", [["rel", "icon"], ["rel", "stylesheet"], ["href", "x"]], false],
        ["a meta's http-equiv", "meta", "http-equiv", [["http-equiv", "x"]], true],
        ["a meta's content when it has an http-equiv", "meta", "content", [["http-equiv", "refresh"], ["content", "x"]], true],
        ["a meta's content when it has only a name", "meta", "content", [["name", "description"], ["content", "x"]], false],
        ["a link's href", "a", "href", [["href", "x"]], false],
        ["an image's src", "img", "src", [["src", "x"]], false],
        ["a title attribute", "p", "title", [["title", "x"]], false],
    ] as const)("an attribute value in %s", (_label, element, attribute, otherAttributes, isUnsafe) =>
    {
        const elementAttributes: readonly (readonly [string, string])[] = otherAttributes.length === 0 ? [[attribute, "x"]] : otherAttributes;

        expect(HtmlPlacementReader.isUnsafe({
            kind: "attribute-value",
            element: element,
            attribute: attribute,
            elementAttributes: elementAttributes,
            attributeIndex: elementAttributes.findIndex(([attributeName]) => attributeName === attribute),
        })).toBe(isUnsafe);
    });

    test("a value in an attribute written a second time on the element is never unsafe, as the parser drops it", async () =>
    {
        const placements = await HtmlPlacementReader.placementsOf("<link rel=\"stylesheet\" href=\"/a.css\" href=\"vmk10\">", "vmk10");

        expect(placements).toHaveLength(1);
        expect(placements[0]?.kind === "attribute-value" ? placements[0].attributeIndex : null).toBe(2);
        expect(HtmlPlacementReader.isUnsafe(placements[0]!)).toBe(false);
    });

    test("a marker that appears nowhere gives no placement", async () =>
    {
        expect(await HtmlPlacementReader.placementsOf("<p>nothing</p>", "vmk9")).toEqual([]);
    });
});
