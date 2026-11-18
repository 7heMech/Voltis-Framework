import { JsonDataBlockError } from "@voltis/modules/View/Errors/JsonDataBlockError";

/**
 * Writes data as JSON that is safe inside a `<script>` block.
 *
 * Plain JSON is not: a string in the data holding `</script>` would end
 * the block, and one holding `<!--` would start a comment the browser
 * reads to the end of the page. So every `<`, `>` and `&` is written as
 * its JSON escape, which `JSON.parse()` reads back as the same
 * character, and nothing the browser treats as markup is left. The line
 * and paragraph separators are escaped the same way, since older script
 * engines read them as line breaks.
 */
export class JsonDataBlockEncoder
{
    private static readonly LINE_SEPARATOR: string = String.fromCharCode(0x2028);

    private static readonly PARAGRAPH_SEPARATOR: string = String.fromCharCode(0x2029);

    public static encode(data: unknown): string
    {
        let json: string | undefined;

        try
        {
            json = JSON.stringify(data);
        }
        catch (stringifyError)
        {
            throw new JsonDataBlockError(
                "the data has no JSON form. A bigint, or an object that holds itself, cannot be written as JSON.",
                { cause: stringifyError }
            );
        }

        if (json === undefined)
        {
            throw new JsonDataBlockError(
                "the data has no JSON form. undefined, a function and a symbol are written as nothing; pass null for an empty value."
            );
        }

        return json
            .replaceAll("<", "\\u003c")
            .replaceAll(">", "\\u003e")
            .replaceAll("&", "\\u0026")
            .replaceAll(JsonDataBlockEncoder.LINE_SEPARATOR, "\\u2028")
            .replaceAll(JsonDataBlockEncoder.PARAGRAPH_SEPARATOR, "\\u2029");
    }
}
