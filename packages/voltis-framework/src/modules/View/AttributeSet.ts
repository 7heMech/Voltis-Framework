import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { InvalidAttributeNameError } from "@voltis/modules/View/Errors/InvalidAttributeNameError";
import { UnsafeAttributeNames } from "@voltis/modules/View/Escaping/UnsafeAttributeNames";
import type { AttributeEntry } from "@voltis/modules/View/Types/AttributeEntry";
import type { AttributeMap } from "@voltis/modules/View/Types/AttributeMap";

/**
 * What a view's `attributes()` returns: a set of attributes to write
 * into a tag, between its other attributes.
 *
 *   ```ts
 *   html`<button ${ this.attributes({ type: "submit", disabled: this.props.isLocked }) }>Save</button>`
 *   ```
 *
 * The names are checked when the set is made; each value is checked and
 * escaped by the renderer when it is written. Application code is given
 * this as a type and never as a class, so the only way to make one is
 * `attributes()`.
 */
export class AttributeSet
{
    public static readonly displayName: string = "AttributeSet";

    // A registry symbol for the reason `Template` gives: recognised across
    // copies of this module, and never carried by request data.
    private static readonly BRAND: symbol = Symbol.for("voltis.view.attributeSet");

    // A letter or an underscore, then letters, digits, "_", ".", ":" and
    // "-": every name HTML, SVG, ARIA and data attributes use, and nothing
    // that could end the name early or start a second attribute.
    private static readonly NAME_PATTERN: RegExp = /^[a-zA-Z_][a-zA-Z0-9_.:-]*$/;

    public readonly entries: readonly AttributeEntry[];

    private constructor(entries: readonly AttributeEntry[])
    {
        this.entries = entries;

        Object.defineProperty(this, AttributeSet.BRAND, { value: true });
        Object.freeze(this);
    }

    /**
     * Make a set from a map of names to values, refusing a name that is
     * not a plain attribute name or that no value is ever written into.
     */
    public static fromMap(attributeMap: AttributeMap): AttributeSet
    {
        if (typeof attributeMap !== "object" || attributeMap === null || Array.isArray(attributeMap))
        {
            throw new InvalidAttributeNameError(
                "",
                "It takes an object of attribute names and their values, as in attributes({ disabled: true })."
            );
        }

        const entries: AttributeEntry[] = [];

        for (const [name, value] of Object.entries(attributeMap))
        {
            AttributeSet.requireWritableName(name);
            entries.push(Object.freeze({ name: name, value: value }));
        }

        return new AttributeSet(Object.freeze(entries));
    }

    public static isAttributeSet(candidate: unknown): candidate is AttributeSet
    {
        return typeof candidate === "object"
            && candidate !== null
            && (candidate as Record<symbol, unknown>)[AttributeSet.BRAND] === true
            && Array.isArray((candidate as { entries?: unknown }).entries);
    }

    private static requireWritableName(name: string): void
    {
        if (AttributeSet.NAME_PATTERN.test(name) === false)
        {
            throw new InvalidAttributeNameError(
                name,
                "A name starts with a letter and holds only letters, digits, \"-\", \"_\", \".\" and \":\"."
            );
        }

        const reason = UnsafeAttributeNames.reasonFor(name.toLowerCase());

        if (reason === null)
        {
            return;
        }

        throw new InvalidAttributeNameError(name, AttributeSet.explain(reason));
    }

    private static explain(reason: TemplatePositionReason): string
    {
        if (reason === TemplatePositionReason.EventHandlerAttribute)
        {
            return "The browser runs an event-handler attribute as script. Attach the handler from a script instead.";
        }
        else if (reason === TemplatePositionReason.StyleAttribute)
        {
            return "The browser reads a style attribute as CSS, which escaping does not make safe. Set a class instead.";
        }
        else if (reason === TemplatePositionReason.SrcsetAttribute)
        {
            return "It holds several URLs, which cannot be checked as one. Write it out in the template.";
        }

        return "The browser reads its value as a page of HTML, so escaping the value does not make it safe.";
    }
}
