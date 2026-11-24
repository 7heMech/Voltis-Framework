import type { HtmlReading } from "@voltis/modules/Testing/Internal/View/Types/HtmlReading";
import type { MarkerPlacement } from "@voltis/modules/Testing/Internal/View/Types/MarkerPlacement";

/**
 * Reads HTML the way an HTML parser does, with Bun's built-in
 * `HTMLRewriter`, and reports where a piece of text landed: in a text
 * node and inside which elements, in an attribute's value or its name,
 * or in a comment. Text inside `<script>` and `<style>` is reported as
 * text inside those elements, since a parser reads it as theirs.
 *
 * It is a second reading of the HTML standard, not a browser: it
 * tokenises as a browser does, but builds no document, so a tag a
 * browser would move or close of its own accord is reported where it
 * was written.
 *
 * How it reads, from what `HTMLRewriter` reports:
 *
 * - each element as it opens, with its attributes by name, the names
 *   lower-cased as the parser lower-cases them;
 * - text with no element attached, so the reader keeps the stack of
 *   open elements itself, from each element's end tag, and joins the
 *   chunks a run of text arrives in before it reads them;
 * - comments apart from text.
 *
 * An HTML tag that a browser takes as leaving SVG or MathML, such as a
 * `<p>`, closes the SVG and MathML elements around it, with no end tags.
 * `HTMLRewriter` reports no end for them, but reports the `<p>`'s
 * namespace as HTML. It reports an integration point's namespace as HTML
 * too (an SVG `<title>`, `<desc>` or `<foreignObject>`, a MathML `<mi>`,
 * `<mo>`, `<mn>`, `<ms>`, `<mtext>` or `<annotation-xml>`), so an
 * HTML element opening directly inside an SVG or MathML one has left
 * them unless it is one of those: the reader then closes the SVG and
 * MathML elements at the top of its stack. An end tag that leaves them,
 * a `</p>` or a `</br>`, opens no element, so text straight after one is
 * still reported inside them.
 */
export class HtmlPlacementReader
{
    public static readonly displayName: string = "HtmlPlacementReader";

    private static readonly HTML_NAMESPACE: string = "http://www.w3.org/1999/xhtml";

    private static readonly INTEGRATION_POINT_NAMES: ReadonlySet<string> = new Set<string>([
        "title", "desc", "foreignobject", "mi", "mo", "mn", "ms", "mtext", "annotation-xml",
    ]);

    /** Everything the parser read: each text node, attribute and comment, in document order. */
    public static async read(html: string): Promise<HtmlReading>
    {
        const textNodes: { text: string; ancestors: readonly string[] }[] = [];
        const attributes: {
            element: string;
            ancestors: readonly string[];
            name: string;
            value: string;
            elementAttributes: readonly (readonly [string, string])[];
            attributeIndex: number;
        }[] = [];
        const comments: string[] = [];
        const openElements: { readonly name: string; readonly isForeign: boolean }[] = [];
        let pendingText = "";

        const ancestorNames = function (): readonly string[]
        {
            return openElements.map((openElement) => openElement.name);
        };

        const flushPendingText = function (): void
        {
            if (pendingText !== "")
            {
                textNodes.push({ text: pendingText, ancestors: ancestorNames() });
                pendingText = "";
            }
        };

        const closeForeignElementsLeftBy = function (tagName: string, isForeign: boolean): void
        {
            if (isForeign || HtmlPlacementReader.INTEGRATION_POINT_NAMES.has(tagName))
            {
                return;
            }

            while (openElements.at(-1)?.isForeign === true)
            {
                openElements.pop();
            }
        };

        const rewriter = new HTMLRewriter()
            .on("*", {
                element: function (element): void
                {
                    flushPendingText();

                    const isForeign = element.namespaceURI !== HtmlPlacementReader.HTML_NAMESPACE;
                    const tagName = element.tagName.toLowerCase();

                    closeForeignElementsLeftBy(tagName, isForeign);

                    const elementAttributes = [...element.attributes].map(
                        ([attributeName, attributeValue]) => [attributeName.toLowerCase(), attributeValue] as const
                    );

                    for (const [attributeIndex, [attributeName, attributeValue]] of elementAttributes.entries())
                    {
                        attributes.push({
                            element: tagName,
                            ancestors: ancestorNames(),
                            name: attributeName,
                            value: attributeValue,
                            elementAttributes: elementAttributes,
                            attributeIndex: attributeIndex,
                        });
                    }

                    if (element.canHaveContent && element.selfClosing === false)
                    {
                        const openElement = { name: tagName, isForeign: isForeign };

                        openElements.push(openElement);
                        element.onEndTag(function (): void
                        {
                            flushPendingText();

                            // An element closed already, by a tag that left
                            // SVG or MathML, is no longer on the stack.
                            const index = openElements.lastIndexOf(openElement);

                            if (index !== -1)
                            {
                                openElements.length = index;
                            }
                        });
                    }
                },
            })
            .onDocument({
                text: function (chunk): void
                {
                    pendingText += chunk.text;

                    if (chunk.lastInTextNode)
                    {
                        flushPendingText();
                    }
                },
                comments: function (comment): void
                {
                    flushPendingText();
                    comments.push(comment.text);
                },
            });

        await rewriter.transform(new Response(html)).text();
        flushPendingText();

        return { textNodes: textNodes, attributes: attributes, comments: comments };
    }

    /**
     * Every place `marker` landed in `html`. A marker in an attribute's
     * name is found in any case, since the parser lower-cases names.
     */
    public static async placementsOf(html: string, marker: string): Promise<readonly MarkerPlacement[]>
    {
        const reading = await HtmlPlacementReader.read(html);
        const placements: MarkerPlacement[] = [];

        for (const textNode of reading.textNodes)
        {
            if (textNode.text.includes(marker))
            {
                placements.push({
                    kind: "text",
                    element: textNode.ancestors.at(-1) ?? null,
                    ancestors: textNode.ancestors,
                });
            }
        }

        for (const attribute of reading.attributes)
        {
            if (attribute.value.includes(marker))
            {
                placements.push({
                    kind: "attribute-value",
                    element: attribute.element,
                    attribute: attribute.name,
                    elementAttributes: attribute.elementAttributes,
                    attributeIndex: attribute.attributeIndex,
                });
            }

            if (attribute.name.includes(marker.toLowerCase()))
            {
                placements.push({ kind: "attribute-name", element: attribute.element, attribute: attribute.name });
            }
        }

        for (const comment of reading.comments)
        {
            if (comment.includes(marker))
            {
                placements.push({ kind: "comment" });
            }
        }

        return placements;
    }

    /**
     * Whether a placement is one where a value can do more than show as
     * text or an ordinary attribute's value, by the rules of the HTML
     * standard, written out here apart from the compiler's own:
     *
     * - inside a comment, a tag's attribute names, or the text of a
     *   `<script>` or `<style>`;
     * - in an attribute the browser runs as script or reads as markup or
     *   style: an event handler, `style`, `srcset`, `imagesrcset`,
     *   `srcdoc`;
     * - in any attribute of an SVG animation element, which sets an
     *   attribute of another element, a link's address among them;
     * - in the address a `<script>` loads (`src`, `href`, `xlink:href`),
     *   a `<base>`'s `href`, or a `<link>`'s `href` when the link's first
     *   `rel` names a stylesheet or a module preload;
     * - in a `<meta>`'s `http-equiv`, or its `content` when it has one.
     *
     * An attribute written again on the same element is dropped by the
     * parser, so a value in one that is not the first of its name is
     * never unsafe.
     */
    public static isUnsafe(placement: MarkerPlacement): boolean
    {
        switch (placement.kind)
        {
            case "comment":
            case "attribute-name":
                return true;
            case "text":
                return placement.ancestors.some((element) => element === "script" || element === "style");
            case "attribute-value":
            {
                const isFirstOfItsName = placement.elementAttributes
                    .findIndex(([attributeName]) => attributeName === placement.attribute) === placement.attributeIndex;

                return isFirstOfItsName
                    && HtmlPlacementReader.isUnsafeAttribute(placement.element, placement.attribute, placement.elementAttributes);
            }
        }
    }

    private static isUnsafeAttribute(
        element: string,
        attribute: string,
        elementAttributes: readonly (readonly [string, string])[]
    ): boolean
    {
        if (
            attribute.startsWith("on")
            || attribute === "style"
            || attribute === "srcset"
            || attribute === "imagesrcset"
            || attribute === "srcdoc"
        )
        {
            return true;
        }

        const firstValueOf = function (name: string): string | null
        {
            const found = elementAttributes.find(([attributeName]) => attributeName === name);

            return found === undefined ? null : found[1];
        };

        switch (element)
        {
            case "set":
            case "animate":
            case "animatetransform":
            case "animatemotion":
                return true;
            case "script":
                return attribute === "src" || attribute === "href" || attribute === "xlink:href";
            case "base":
                return attribute === "href";
            case "link":
            {
                const relations = (firstValueOf("rel") ?? "").toLowerCase().split(/[\t\n\f\r ]+/u);

                return attribute === "href" && (relations.includes("stylesheet") || relations.includes("modulepreload"));
            }
            case "meta":
                return attribute === "http-equiv" || (attribute === "content" && firstValueOf("http-equiv") !== null);
            default:
                return false;
        }
    }
}
