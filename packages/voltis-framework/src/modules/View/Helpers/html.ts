import { Template } from "@voltis/modules/View/Template";

/**
 * The tag a view's templates are written with:
 *
 *   ```ts
 *   return html`<h1>${ this.props.title }</h1>`;
 *   ```
 *
 * It builds no string. It returns a `Template` holding the text as
 * written and the values, and the renderer writes each value by where it
 * sits in the HTML: escaped in text and in a quoted attribute, checked as
 * a URL in a link, and refused where no value can be written safely.
 */
export function html(strings: TemplateStringsArray, ...values: unknown[]): Template
{
    return new Template(strings, values);
}
