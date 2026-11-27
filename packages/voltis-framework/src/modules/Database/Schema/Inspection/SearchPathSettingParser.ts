/**
 * Reads the schema names out of a session's `search_path` setting, as
 * `current_setting('search_path')` returns it: a comma-separated list in
 * which a name is written in double quotes when it needs them (`"$user",
 * public`, `"My Schema", app`), a doubled quote inside the quotes standing
 * for one quote. A name written without quotes is lowercased, as Postgres
 * lowercases it, so `App` reads as `app`.
 *
 * The list holds every name the setting names, whether a schema of that
 * name exists or not: Postgres passes over a name with no schema behind
 * it when it looks a table up, and this reader does not.
 */
export class SearchPathSettingParser
{
    public static readonly displayName: string = "SearchPathSettingParser";

    /** The names `setting` lists, in its order: `"$user", public` reads as `["$user", "public"]`. */
    public static schemaNamesOf(setting: string): readonly string[]
    {
        const schemaNames: string[] = [];
        let position = 0;

        while (position < setting.length)
        {
            position = SearchPathSettingParser.skipSpaces(setting, position);

            if (position >= setting.length)
            {
                break;
            }

            const entry = setting[position] === "\""
                ? SearchPathSettingParser.readQuotedName(setting, position)
                : SearchPathSettingParser.readUnquotedName(setting, position);

            if (entry.name.length > 0)
            {
                schemaNames.push(entry.name);
            }

            position = SearchPathSettingParser.skipSpaces(setting, entry.end);

            // Past the name, only the comma before the next name can follow.
            if (setting[position] === ",")
            {
                position += 1;
            }
        }

        return schemaNames;
    }

    private static readQuotedName(setting: string, openingQuote: number): { readonly name: string; readonly end: number }
    {
        let name = "";
        let position = openingQuote + 1;

        while (position < setting.length)
        {
            if (setting[position] !== "\"")
            {
                name += setting[position];
                position += 1;
            }
            else if (setting[position + 1] === "\"")
            {
                name += "\"";
                position += 2;
            }
            else
            {
                return { name: name, end: position + 1 };
            }
        }

        return { name: name, end: position };
    }

    private static readUnquotedName(setting: string, start: number): { readonly name: string; readonly end: number }
    {
        let end = start;

        while (end < setting.length && setting[end] !== "," && SearchPathSettingParser.isSpace(setting[end]) === false)
        {
            end += 1;
        }

        return { name: SearchPathSettingParser.lowercaseAscii(setting.slice(start, end)), end: end };
    }

    private static skipSpaces(setting: string, start: number): number
    {
        let position = start;

        while (position < setting.length && SearchPathSettingParser.isSpace(setting[position]))
        {
            position += 1;
        }

        return position;
    }

    private static isSpace(character: string | undefined): boolean
    {
        return character === " " || character === "\t" || character === "\n" || character === "\r" || character === "\f" || character === "\v";
    }

    /** Postgres lowercases the letters A to Z of a name written without quotes, and no others, in a UTF-8 database. */
    private static lowercaseAscii(name: string): string
    {
        return name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
    }
}
