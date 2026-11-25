import { InvalidStyleDeclarationError } from "@voltis/modules/View/Errors/InvalidStyleDeclarationError";
import type { StyleMap } from "@voltis/modules/View/Types/StyleMap";

/**
 * What `styles()` returns: CSS declarations that are safe to write into a
 * `style` attribute, and the one kind of value the renderer writes there.
 *
 *   ```ts
 *   html`<a style="padding: 12px 20px; ${ this.styles({ backgroundColor: this.props.colour }) }">…</a>`
 *   ```
 *
 * Escaping does not make a value safe in a `style` attribute, because the
 * browser or mail client reads it as CSS: a value could end its
 * declaration and start others, or name an address to load. So each
 * declaration is checked when the set is made, and the renderer writes
 * nothing else into that attribute.
 *
 * Application code is given this as a type and never as a class, so the
 * only way to make one is `styles()`.
 */
export class StyleDeclarations
{
    public static readonly displayName: string = "StyleDeclarations";

    // A registry symbol, so a set is recognised across copies of this
    // module, and never carried by request data.
    private static readonly BRAND: symbol = Symbol.for("voltis.view.styleDeclarations");

    // A CSS property written in camelCase, as `backgroundColor` is. A
    // custom property (`--name`) and a vendor prefix are not accepted.
    private static readonly PROPERTY_NAME_PATTERN: RegExp = /^[a-z][a-zA-Z]*$/;

    private static readonly UPPER_CASE_LETTER: RegExp = /[A-Z]/g;

    // Each of these could end the declaration, start a block or a tag,
    // or escape the next character.
    private static readonly STRUCTURAL_CHARACTERS: RegExp = /[;{}<>\\]/;

    private static readonly CONTROL_CHARACTERS: RegExp = /[\p{Cc}\u2028\u2029]/u;

    // A comment could hide what follows it, and these two functions load
    // an address or run script in the clients that still read them.
    private static readonly REFUSED_SEQUENCES: readonly string[] = ["/*", "*/", "url(", "expression("];

    /** The declarations as CSS text, such as `background-color: #fff; padding: 12px;`. Not yet escaped. */
    public readonly cssText: string;

    private constructor(cssText: string)
    {
        this.cssText = cssText;

        Object.defineProperty(this, StyleDeclarations.BRAND, { value: true });
        Object.freeze(this);
    }

    /**
     * Make a set from a map of camelCase property names to values,
     * refusing any declaration that cannot be written safely.
     */
    public static fromMap(styleMap: StyleMap): StyleDeclarations
    {
        if (typeof styleMap !== "object" || styleMap === null || Array.isArray(styleMap))
        {
            throw new InvalidStyleDeclarationError(
                "",
                "it takes an object of CSS property names and their values, as in styles({ backgroundColor: \"#ffffff\" })."
            );
        }

        const declarations: string[] = [];

        for (const [propertyName, value] of Object.entries(styleMap))
        {
            if (value === null || value === undefined || value === false)
            {
                continue;
            }

            declarations.push(
                `${StyleDeclarations.cssNameOf(propertyName)}: ${StyleDeclarations.cssValueOf(propertyName, value)};`
            );
        }

        return new StyleDeclarations(declarations.join(" "));
    }

    public static isStyleDeclarations(candidate: unknown): candidate is StyleDeclarations
    {
        return typeof candidate === "object"
            && candidate !== null
            && (candidate as Record<symbol, unknown>)[StyleDeclarations.BRAND] === true
            && typeof (candidate as { cssText?: unknown }).cssText === "string";
    }

    private static cssNameOf(propertyName: string): string
    {
        if (StyleDeclarations.PROPERTY_NAME_PATTERN.test(propertyName) === false)
        {
            throw new InvalidStyleDeclarationError(
                propertyName.slice(0, 64),
                "a property is named in camelCase, with letters only, as backgroundColor is."
            );
        }

        return propertyName.replace(
            StyleDeclarations.UPPER_CASE_LETTER,
            (upperCaseLetter) => `-${upperCaseLetter.toLowerCase()}`
        );
    }

    private static cssValueOf(propertyName: string, value: unknown): string
    {
        if (typeof value === "number")
        {
            if (Number.isFinite(value) === false)
            {
                throw new InvalidStyleDeclarationError(propertyName, "a number must be finite.");
            }

            return String(value);
        }

        if (typeof value !== "string")
        {
            throw new InvalidStyleDeclarationError(propertyName, "a value is text or a number, or null to leave it out.");
        }

        // White space at a value's ends means nothing in CSS, so it is
        // removed before the value is judged and written.
        const trimmedValue = value.trim();

        if (trimmedValue === "")
        {
            throw new InvalidStyleDeclarationError(propertyName, "its value is empty. Pass null to leave a declaration out.");
        }

        if (trimmedValue.isWellFormed() === false || StyleDeclarations.CONTROL_CHARACTERS.test(trimmedValue))
        {
            throw new InvalidStyleDeclarationError(propertyName, "its value holds a control character, a line break or broken text.");
        }

        if (StyleDeclarations.STRUCTURAL_CHARACTERS.test(trimmedValue))
        {
            throw new InvalidStyleDeclarationError(
                propertyName,
                "its value holds one of ; { } < > or a backslash, which could end the declaration or start another."
            );
        }

        const lowerCaseValue = trimmedValue.toLowerCase();

        for (const refusedSequence of StyleDeclarations.REFUSED_SEQUENCES)
        {
            if (lowerCaseValue.includes(refusedSequence))
            {
                throw new InvalidStyleDeclarationError(
                    propertyName,
                    `its value holds '${refusedSequence}', which a style written from a value may not: a comment could ` +
                    "hide what follows it, and url() and expression() load an address or run script."
                );
            }
        }

        if (StyleDeclarations.hasUnpairedQuote(trimmedValue))
        {
            throw new InvalidStyleDeclarationError(
                propertyName,
                "its value holds a quote with no partner, which would take in the declarations after it."
            );
        }

        return trimmedValue;
    }

    private static hasUnpairedQuote(value: string): boolean
    {
        let openQuote: string | null = null;

        for (const character of value)
        {
            if (openQuote === null && (character === "\"" || character === "'"))
            {
                openQuote = character;
            }
            else if (character === openQuote)
            {
                openQuote = null;
            }
        }

        return openQuote !== null;
    }
}
