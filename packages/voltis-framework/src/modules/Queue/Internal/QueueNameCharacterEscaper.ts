/** A character a queue name cannot hold, where it stands, and what kind of character it is. */
export type RefusedQueueNameCharacter = {
    readonly codePoint: number;
    /** Counted in characters from 1, so an emoji is one position. */
    readonly position: number;
    readonly kind: string;
};

/**
 * Finds the characters a queue name cannot hold — whitespace, control
 * characters, invisible formatting characters (`\p{Cf}`) and lone
 * surrogates — and writes each as an escape (`\u{200B}`), so a name
 * echoed in a refusal shows every one of them: a terminal shows an
 * invisible formatting character as nothing at all, strips a control
 * character from the echo, and turns a line break into a new line.
 *
 * The `--queue` and `--connection` refusals use it, and so does
 * `UnknownQueueConnectionError`, so a connection name shown in any of
 * them is written the same way.
 */
export class QueueNameCharacterEscaper
{
    public static readonly displayName: string = "QueueNameCharacterEscaper";

    /** `name` with every character a queue name cannot hold written as `\u{XXXX}`, and every other character as it is. */
    public static escape(name: string): string
    {
        let shown = "";

        for (const character of name)
        {
            shown += QueueNameCharacterEscaper.kindOf(character) === null
                ? character
                : `\\u{${QueueNameCharacterEscaper.hexOf(character.codePointAt(0) ?? 0)}}`;
        }

        return shown;
    }

    /** The characters of `name` a queue name cannot hold, in the order they stand. */
    public static refusedCharactersOf(name: string): readonly RefusedQueueNameCharacter[]
    {
        const refusedCharacters: RefusedQueueNameCharacter[] = [];
        let position = 0;

        for (const character of name)
        {
            position += 1;

            const kind = QueueNameCharacterEscaper.kindOf(character);

            if (kind !== null)
            {
                refusedCharacters.push({ codePoint: character.codePointAt(0) ?? 0, position: position, kind: kind });
            }
        }

        return refusedCharacters;
    }

    /** A code point as upper-case hexadecimal, at least four digits long, as `U+` and `\u{}` write it. */
    public static hexOf(codePoint: number): string
    {
        return codePoint.toString(16).toUpperCase().padStart(4, "0");
    }

    /** What kind of character a queue name cannot hold `character` is, or `null` for one it can hold. */
    private static kindOf(character: string): string | null
    {
        if (character.isWellFormed() === false)
        {
            return "half of a surrogate pair with no other half";
        }

        if (/\p{Cc}/u.test(character))
        {
            return "a control character";
        }

        if (/\p{Cf}/u.test(character))
        {
            return "an invisible formatting character";
        }

        if (/\s/u.test(character))
        {
            return "a whitespace character";
        }

        return null;
    }
}
