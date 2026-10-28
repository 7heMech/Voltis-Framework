import { rename, stat, writeFile } from "node:fs/promises";

import { DuplicateEnvKeyError } from "@voltis/modules/Console/Errors/DuplicateEnvKeyError";
import { EnvFileMissingError } from "@voltis/modules/Console/Errors/EnvFileMissingError";
import { InvalidEnvKeyError } from "@voltis/modules/Console/Errors/InvalidEnvKeyError";

type EnvFileLine = {
    /** The line exactly as read — unknown lines round-trip byte-identical. */
    raw: string;
    /** Parsed assignment key, or `null` for comments / blanks / unparseable lines. */
    readonly key: string | null;
};

// Single source of truth for what an env key looks like: the assignment
// parser and set()'s key validation must never drift apart, or a key the
// editor writes could be one the parser cannot read back.
const envKeySource = "[A-Za-z_][A-Za-z0-9_]*";
const envKeyPattern = new RegExp(`^${envKeySource}$`);
const assignmentLinePattern = new RegExp(`^(\\s*(?:export\\s+)?)(${envKeySource})(\\s*=\\s*)(.*)$`);

/**
 * Line-preserving editor for the project `.env` file, used by the key
 * commands. Three guarantees:
 *
 * - **Nothing but the edited value changes.** Comments, blank lines,
 *   ordering, `export` prefixes, and unrelated assignments round-trip
 *   byte-identical.
 * - **Writes are atomic.** `save()` writes a sibling temp file with
 *   the original file's mode and renames it into place — a crash can
 *   never leave a half-written secrets file.
 * - **Duplicates fail loud.** Dotenv semantics are last-wins, so
 *   editing a duplicated key is ambiguous; `set()` throws rather than
 *   guessing.
 *
 * One deliberate normalisation qualifies the byte-identical guarantee:
 * `open()` strips a leading UTF-8 BOM and converts CRLF line endings
 * to LF, so a Windows-authored file parses and edits like any other
 * and is rewritten fully LF-normalised on the next `save()`. Without
 * it, `KEY=value\r\n` lines are invisible to `has()`/`get()` and
 * `set()` appends a duplicate instead of editing in place — on
 * Voltis's Linux targets, LF files (the norm) round-trip untouched.
 *
 * The editor is a pure file transform — it never reads or writes
 * `process.env`.
 */
export class EnvFileEditor
{
    public static readonly displayName: string = "EnvFileEditor";

    private readonly filePath: string;
    private readonly lines: EnvFileLine[];
    private readonly fileMode: number;

    private constructor(filePath: string, lines: EnvFileLine[], fileMode: number)
    {
        this.filePath = filePath;
        this.lines = lines;
        this.fileMode = fileMode;
    }

    /**
     * Opens `filePath` for editing. A missing file is refused with
     * `EnvFileMissingError`, whose message offers `missingFileAlternative`
     * beside the copy-the-example step when the caller has one.
     */
    public static async open(filePath: string, options?: { readonly missingFileAlternative?: string }): Promise<EnvFileEditor>
    {
        const envFile = Bun.file(filePath);

        if (await envFile.exists() === false)
        {
            throw new EnvFileMissingError(
                filePath,
                options?.missingFileAlternative !== undefined ? { alternative: options.missingFileAlternative } : undefined
            );
        }

        const rawContents = await envFile.text();
        const fileStat = await stat(filePath);

        // Normalise Windows authoring artefacts before parsing: a leading
        // UTF-8 BOM and CRLF line endings (see the class contract). Lone
        // CR bytes are NOT touched — they are not line endings here, and
        // rewriting them could split a (already malformed) value.
        const contents = rawContents.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");

        const lines: EnvFileLine[] = contents.split("\n").map((rawLine) => {
            const match = assignmentLinePattern.exec(rawLine);

            return {
                raw: rawLine,
                key: match === null ? null : (match[2] as string),
            };
        });

        return new EnvFileEditor(filePath, lines, fileStat.mode);
    }

    public has(key: string): boolean
    {
        return this.lines.some((line) => line.key === key);
    }

    /**
     * The key's current value with dotenv-style unquoting (trimmed;
     * matching surrounding quotes stripped). Returns `null` when the
     * key is absent; duplicates resolve last-wins, matching loaders.
     */
    public get(key: string): string | null
    {
        let latestValue: string | null = null;

        for (const line of this.lines)
        {
            if (line.key !== key)
            {
                continue;
            }

            const match = assignmentLinePattern.exec(line.raw);

            if (match !== null)
            {
                latestValue = this.unquote((match[4] as string).trim());
            }
        }

        return latestValue;
    }

    /**
     * Replaces the key's value in place, or appends `KEY=value` at the
     * end of the file when absent. Throws {@link InvalidEnvKeyError}
     * for a key the assignment grammar cannot represent, and
     * {@link DuplicateEnvKeyError} when the key appears more than once.
     */
    public set(key: string, value: string): void
    {
        if (envKeyPattern.test(key) === false)
        {
            throw new InvalidEnvKeyError(key, this.filePath);
        }

        const matchingIndexes = this.lines
            .map((line, lineIndex) => (line.key === key ? lineIndex : -1))
            .filter((lineIndex) => lineIndex !== -1);

        if (matchingIndexes.length > 1)
        {
            throw new DuplicateEnvKeyError(key, this.filePath);
        }

        const serialisedValue = this.serialiseValue(value);

        if (matchingIndexes.length === 1)
        {
            const lineIndex = matchingIndexes[0] as number;
            const existingLine = this.lines[lineIndex] as EnvFileLine;
            const match = assignmentLinePattern.exec(existingLine.raw);

            if (match !== null)
            {
                existingLine.raw = `${match[1]}${match[2]}${match[3]}${serialisedValue}`;
            }

            return;
        }

        this.appendAssignmentLine(key, serialisedValue);
    }

    public async save(): Promise<void>
    {
        const contents = this.lines.map((line) => line.raw).join("\n");
        const temporaryPath = `${this.filePath}.tmp.${process.pid}`;

        await writeFile(temporaryPath, contents, { encoding: "utf-8", mode: this.fileMode });
        await rename(temporaryPath, this.filePath);
    }

    private appendAssignmentLine(key: string, serialisedValue: string): void
    {
        const lastLine = this.lines[this.lines.length - 1];

        // A trailing "" entry means the file already ends with a
        // newline — insert the assignment before it so that stays true.
        if (lastLine !== undefined && lastLine.raw === "")
        {
            this.lines.splice(this.lines.length - 1, 0, { raw: `${key}=${serialisedValue}`, key: key });
            return;
        }

        this.lines.push({ raw: `${key}=${serialisedValue}`, key: key });
        this.lines.push({ raw: "", key: null });
    }

    /**
     * Values stay unquoted (base64 `+ / =` and comma lists are
     * dotenv-safe bare); quoting applies only when the value would
     * otherwise be misread — `#` starts a comment, whitespace trims,
     * quotes nest.
     */
    private serialiseValue(value: string): string
    {
        if (/[#\s"']/.test(value))
        {
            return JSON.stringify(value);
        }

        return value;
    }

    private unquote(value: string): string
    {
        const isDoubleQuoted = value.startsWith("\"") && value.endsWith("\"") && value.length >= 2;
        const isSingleQuoted = value.startsWith("'") && value.endsWith("'") && value.length >= 2;

        if (isDoubleQuoted)
        {
            try
            {
                return JSON.parse(value) as string;
            }
            catch
            {
                return value.slice(1, -1);
            }
        }

        if (isSingleQuoted)
        {
            return value.slice(1, -1);
        }

        return value;
    }
}
