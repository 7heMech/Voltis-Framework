import { StubRenderingError } from "#voltis/modules/Console/Errors/StubRenderingError";

const stubTokenPattern = /\{\{\s*(\w+)\s*\}\}/g;

/**
 * Renders a stub template by replacing `{{ token }}` placeholders from
 * a token map — a plain replacer, deliberately not a template engine.
 * Stubs live as TypeScript string constants (never files read at
 * runtime), so generation is bundle- and minification-safe by
 * construction.
 *
 * A token in the template with no entry in the map throws listing the
 * missing keys: a silently half-rendered stub is worse than a loud
 * failure.
 */
export class StubRenderer
{
    public static readonly displayName: string = "StubRenderer";

    public render(stubTemplate: string, tokens: Readonly<Record<string, string>>): string
    {
        const missingTokens = new Set<string>();

        const rendered = stubTemplate.replace(stubTokenPattern, (placeholder, tokenName: string) => {
            // Own entries only — inherited `Object.prototype` properties
            // (`constructor`, `toString`, ...) are not token values.
            const tokenValue = Object.hasOwn(tokens, tokenName) ? tokens[tokenName] : undefined;

            if (tokenValue === undefined)
            {
                missingTokens.add(tokenName);

                return placeholder;
            }

            return tokenValue;
        });

        if (missingTokens.size > 0)
        {
            throw new StubRenderingError([...missingTokens]);
        }

        return rendered;
    }
}
