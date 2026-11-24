/**
 * What the `html` tag returns: the text of one template as it was
 * written, and the values of its `${…}` in order. It holds no HTML of
 * its own; the renderer writes it, escaping each value by where it sits.
 *
 * `strings` is the array JavaScript builds once for each place a template
 * is written in the source, so two renders of the same template share
 * it, and the renderer compiles that text once.
 */
export class Template
{
    public static readonly displayName: string = "Template";

    // A registry symbol, so a template made by one copy of this module is
    // recognised by another: a bundle and a workspace copy of the framework
    // hold different classes, which `instanceof` would tell apart. Nothing
    // read from JSON or a form can carry a symbol key, so no request data
    // can pass for a template.
    private static readonly BRAND: symbol = Symbol.for("voltis.view.template");

    public readonly strings: TemplateStringsArray;

    public readonly values: readonly unknown[];

    public constructor(strings: TemplateStringsArray, values: readonly unknown[])
    {
        this.strings = strings;
        this.values = values;

        Object.defineProperty(this, Template.BRAND, { value: true });
        Object.freeze(this);
    }

    public static isTemplate(candidate: unknown): candidate is Template
    {
        return typeof candidate === "object"
            && candidate !== null
            && (candidate as Record<symbol, unknown>)[Template.BRAND] === true;
    }
}
