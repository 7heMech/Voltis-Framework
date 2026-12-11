import { PlainTextTemplate } from "#voltis/modules/Mail/Composition/PlainTextTemplate";

/**
 * Writes the plain-text body of a mail as a template, as `html` writes an
 * HTML one:
 *
 *   ```ts
 *   public text(): string
 *   {
 *       return text`
 *           Welcome, ${ this.props.name }.
 *
 *           Confirm your email address: ${ this.verifyUrl }
 *       `;
 *   }
 *   ```
 *
 * The indentation the template shares with the method it is written in is
 * removed, with its first and last blank lines. A value is text or a
 * number: anything else is refused, so `undefined` or `[object Object]`
 * is never sent. Control characters are removed from a value, apart from
 * a tab and a line feed. Plain text has no markup, so nothing is escaped.
 */
export function text(templateStrings: TemplateStringsArray, ...values: readonly unknown[]): string
{
    return PlainTextTemplate.compose(templateStrings, values);
}
