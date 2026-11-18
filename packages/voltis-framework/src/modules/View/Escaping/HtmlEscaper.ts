/**
 * Escapes text for HTML: `&`, `<`, `>`, `"` and `'` become entities, so
 * the text can be written between tags or inside a quoted attribute
 * value, in either kind of quote, and be read back as the same text and
 * never as markup.
 *
 * It is safe for those two places only. Text escaped this way is not
 * safe in an unquoted attribute, inside a `<script>` or `<style>` block,
 * or as a URL, which is why the template compiler refuses a value there
 * or checks it another way.
 */
export class HtmlEscaper
{
    public static escape(text: string): string
    {
        return Bun.escapeHTML(text);
    }
}
