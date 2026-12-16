import { InvalidStyleDeclarationError } from "#voltis/modules/View/Errors/InvalidStyleDeclarationError";
import type { StyleMap } from "#voltis/modules/View/Types/StyleMap";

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
 * A value may call only the CSS functions on a fixed list: colours,
 * maths, gradients, transforms, filters, shapes, grid tracks, timing
 * functions, counters and custom properties. A function that loads an
 * address, reads an attribute or runs script, such as `url()`,
 * `image-set()`, `cross-fade()`, `attr()` or `expression()`, is not on
 * it, and neither is any function the list does not name, so a function
 * a future version of CSS adds is refused until it is added here.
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

    /** How much of a refused function's name an error repeats. */
    private static readonly MAXIMUM_QUOTED_NAME_LENGTH: number = 64;

    // Each of these could end the declaration, start a block or a tag,
    // or escape the next character.
    private static readonly STRUCTURAL_CHARACTERS: RegExp = /[;{}<>\\]/;

    private static readonly CONTROL_CHARACTERS: RegExp = /[\p{Cc}\u2028\u2029]/u;

    // A comment could hide what follows it.
    private static readonly COMMENT_MARKS: readonly string[] = ["/*", "*/"];

    // A quoted string, which CSS reads as text and never as a call, so a
    // function's name inside one is not looked for.
    private static readonly QUOTED_STRING: RegExp = /"[^"]*"|'[^']*'/g;

    /**
     * The name written right before an opening parenthesis: a function
     * call. An empty name is a plain parenthesis, as inside calc().
     *
     * A match starts only where a name can start: at the start of the
     * value, or after a character that cannot be part of a name. So a
     * long run of name characters with no parenthesis after it is read
     * once, and the time taken grows only with the value's length.
     * Without that check, the pattern would read the run again from each
     * of its characters, and a value of twenty thousand characters would
     * take about a third of a second.
     */
    private static readonly FUNCTION_CALL: RegExp = /(?<![^\s(),"'+*/])([^\s(),"'+*/]*)\(/g;

    // The prefix a browser once required on some functions, which names
    // the same function.
    private static readonly VENDOR_PREFIX: RegExp = /^-(?:webkit|moz|ms|o)-/;

    /**
     * The functions a value may call, in lower case, since CSS reads a
     * function's name without regard to case. None loads an address,
     * reads from the document or runs script.
     */
    private static readonly ALLOWED_FUNCTIONS: ReadonlySet<string> = new Set<string>([
        // Colours.
        "rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color", "color-mix", "light-dark",
        // Maths.
        "calc", "min", "max", "clamp", "round", "mod", "rem", "abs", "sign", "sin", "cos", "tan", "asin", "acos",
        "atan", "atan2", "pow", "sqrt", "hypot", "log", "exp",
        // Custom properties and the environment's own values, such as a device's safe area.
        "var", "env",
        // Gradients.
        "linear-gradient", "radial-gradient", "conic-gradient",
        "repeating-linear-gradient", "repeating-radial-gradient", "repeating-conic-gradient",
        // Transforms.
        "translate", "translatex", "translatey", "translatez", "translate3d",
        "scale", "scalex", "scaley", "scalez", "scale3d",
        "rotate", "rotatex", "rotatey", "rotatez", "rotate3d",
        "skew", "skewx", "skewy", "matrix", "matrix3d", "perspective",
        // Filters.
        "blur", "brightness", "contrast", "drop-shadow", "grayscale", "hue-rotate", "invert", "opacity", "saturate", "sepia",
        // Shapes, for clip-path and shape-outside.
        "inset", "circle", "ellipse", "polygon", "path", "rect", "xywh",
        // Grid tracks.
        "repeat", "minmax", "fit-content",
        // Timing functions.
        "cubic-bezier", "steps", "linear",
        // Counters, for generated content.
        "counter", "counters",
    ]);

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

        for (const commentMark of StyleDeclarations.COMMENT_MARKS)
        {
            if (trimmedValue.includes(commentMark))
            {
                throw new InvalidStyleDeclarationError(
                    propertyName,
                    `its value holds '${commentMark}', which a style written from a value may not: a comment could ` +
                    "hide what follows it."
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

        const refusedFunction = StyleDeclarations.firstFunctionNotAllowed(trimmedValue);

        if (refusedFunction !== null)
        {
            throw new InvalidStyleDeclarationError(
                propertyName,
                `its value calls ${refusedFunction}(), which is not one of the CSS functions a style written from a ` +
                "value may call. A function that loads an address, reads from the document or runs script, such as " +
                "url(), image-set() or attr(), is never allowed. Write a style that needs one in the template's own text."
            );
        }

        return trimmedValue;
    }

    /**
     * The name of the first function `value` calls that is not on the
     * allowed list, as it was written, or `null` when every call is
     * allowed. Quoted strings are left out first: a quote is always
     * paired by then, and a name inside one is text.
     */
    private static firstFunctionNotAllowed(value: string): string | null
    {
        const valueOutsideStrings = value.replace(StyleDeclarations.QUOTED_STRING, "\"\"");

        for (const functionCall of valueOutsideStrings.matchAll(StyleDeclarations.FUNCTION_CALL))
        {
            const writtenName = functionCall[1] ?? "";

            if (writtenName === "")
            {
                continue;
            }

            const functionName = writtenName.toLowerCase().replace(StyleDeclarations.VENDOR_PREFIX, "");

            if (StyleDeclarations.ALLOWED_FUNCTIONS.has(functionName) === false)
            {
                return writtenName.slice(0, StyleDeclarations.MAXIMUM_QUOTED_NAME_LENGTH);
            }
        }

        return null;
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
