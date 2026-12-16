import type { NamedParameterOccurrence, PositionalPlaceholderOccurrence, SqlScanResult } from "#voltis/modules/Database/Types/SqlScanResult";

/**
 * A single-pass scanner over one SQL statement's text — the shared
 * eyes of the raw-SQL compiler. It understands just enough of
 * Postgres's lexical grammar to tell CONTENT from STRUCTURE:
 *
 *   - single-quoted strings, including the `E'…'` escape form (where
 *     backslash escapes apply); `B'…'` / `X'…'` / `U&'…'` fall out
 *     correctly as plain quoted runs, because their quote-escape is
 *     the same `''` doubling;
 *   - double-quoted identifiers;
 *   - dollar-quoted strings (`$$…$$`, `$tag$…$tag$`);
 *   - line comments (`--`) and NESTED block comments;
 *   - `::` as the cast operator it is — never a bind;
 *   - `$` as a valid identifier character (`foo$bar` is one word,
 *     exactly as Postgres lexes it — never a dollar-quote opener
 *     mid-word).
 *
 * `scan()` surfaces: every `:name` bind candidate with its exact text
 * span; every positional `$n` placeholder with its span (and whether
 * any appears — named and positional modes must not mix); whether a `returning` keyword token
 * appears at the TOP LEVEL — parenthesis depth zero, so a `returning`
 * inside a CTE body (always parenthesised) never masquerades as the
 * outer statement's clause; the statement's top-level COMMAND keyword,
 * resolved through any leading `with …` chain (together these two
 * drive the `…Returning` verbs' append rule); and the index of a
 * trailing semicolon — one followed by nothing but whitespace and
 * comments.
 *
 * One documented edge: an array slice with an identifier bound
 * (`arr[1:n]`) reads as the named parameter `:n` — write it spaced
 * (`arr[1 : n]`) or use positional mode for that statement.
 *
 * An unterminated quoted run or comment is tolerated (the scan
 * consumes to the end of the text) — the server rejects such SQL
 * itself; the scanner's only duty is to never misread or loop.
 */
export class SqlLexer
{
    private position = 0;
    private namedParameters: NamedParameterOccurrence[] = [];
    private positionalPlaceholders: PositionalPlaceholderOccurrence[] = [];
    private hasTopLevelReturningToken = false;
    private hasPositionalPlaceholder = false;
    private hasStatementSeparator = false;
    private trailingSemicolonIndex: number | null = null;
    private parenthesisDepth = 0;
    private topLevelCommandKeyword: string | null = null;
    private wordsAfterTopLevelCommand: string[] = [];
    private wordsAfterSelectInto: string[] = [];
    private isCapturingSelectIntoTarget = false;

    /**
     * Where the command-keyword resolution stands. Postgres fixes the
     * with-chain's shape (`WITH [RECURSIVE] name [(cols)] AS [[NOT]
     * MATERIALIZED] (body) [SEARCH … SET col] [CYCLE … USING col]
     * [, …] <command>`), so a small state walk over depth-zero tokens
     * lands on the command without parsing SQL. CTE names and clause
     * columns are consumed by their states and can never be mistaken
     * for the command — even one legally named `insert` (unreserved) —
     * while `select` / `values` / `table` are reserved words Postgres
     * refuses as unquoted identifiers, so a resolution to one of them
     * is always genuine.
     */
    private commandTrackingState:
        | "awaiting-first-word"
        | "expect-cte-name"
        | "expect-as"
        | "expect-cte-body"
        | "after-cte-body"
        | "search-clause"
        | "search-set-column"
        | "cycle-clause"
        | "cycle-using-column"
        | "resolved" = "awaiting-first-word";

    public constructor(private readonly sqlText: string) {}

    public scan(): SqlScanResult
    {
        this.position = 0;
        this.namedParameters = [];
        this.positionalPlaceholders = [];
        this.hasTopLevelReturningToken = false;
        this.hasPositionalPlaceholder = false;
        this.hasStatementSeparator = false;
        this.trailingSemicolonIndex = null;
        this.parenthesisDepth = 0;
        this.topLevelCommandKeyword = null;
        this.wordsAfterTopLevelCommand = [];
        this.wordsAfterSelectInto = [];
        this.isCapturingSelectIntoTarget = false;
        this.commandTrackingState = "awaiting-first-word";

        while (this.position < this.sqlText.length)
        {
            const character = this.sqlText.charAt(this.position);
            const nextCharacter = this.sqlText.charAt(this.position + 1);

            if (character === "'")
            {
                this.markMeaningfulContent();
                this.skipQuotedRun("'", false);
            }
            else if (character === `"`)
            {
                this.markMeaningfulContent();

                if (this.parenthesisDepth === 0)
                {
                    this.trackTopLevelStructure("quoted-identifier");
                }

                this.skipQuotedRun(`"`, false);
            }
            else if (character === "-" && nextCharacter === "-")
            {
                this.skipLineComment();
            }
            else if (character === "/" && nextCharacter === "*")
            {
                this.skipBlockComment();
            }
            else if (character === "$")
            {
                this.consumeDollarConstruct();
            }
            else if (character === ":")
            {
                this.consumeColonConstruct();
            }
            else if (character === "(")
            {
                this.markMeaningfulContent();
                this.parenthesisDepth += 1;
                this.position += 1;
            }
            else if (character === ")")
            {
                // Clamped at zero: a stray closer is malformed SQL the
                // server will reject — the scan must not let it push
                // later genuinely-top-level tokens below the surface.
                this.markMeaningfulContent();

                if (this.parenthesisDepth === 1)
                {
                    this.trackTopLevelStructure("close-parenthesis");
                }

                this.parenthesisDepth = Math.max(0, this.parenthesisDepth - 1);
                this.position += 1;
            }
            else if (character === ",")
            {
                this.markMeaningfulContent();

                if (this.parenthesisDepth === 0)
                {
                    this.trackTopLevelStructure("comma");
                }

                this.position += 1;
            }
            else if (character === ";")
            {
                // The newest candidate wins; meaningful content after it
                // clears it, so only a genuinely trailing semicolon survives.
                this.trailingSemicolonIndex = this.position;
                this.position += 1;
            }
            else if (SqlLexer.isWordStart(character))
            {
                this.consumeWord();
            }
            else
            {
                if (SqlLexer.isWhitespace(character) === false)
                {
                    this.markMeaningfulContent();
                }

                this.position += 1;
            }
        }

        return {
            namedParameters: this.namedParameters,
            positionalPlaceholders: this.positionalPlaceholders,
            hasTopLevelReturningToken: this.hasTopLevelReturningToken,
            hasPositionalPlaceholder: this.hasPositionalPlaceholder,
            hasStatementSeparator: this.hasStatementSeparator,
            trailingSemicolonIndex: this.trailingSemicolonIndex,
            topLevelCommandKeyword: this.topLevelCommandKeyword,
            dirtiesSessionState: this.computeDirtiesSessionState(),
        };
    }

    /**
     * Whitespace and comments keep a trailing-semicolon candidate
     * alive; everything else is content and clears it — and a
     * candidate cleared by content was a SEPARATOR: a semicolon with
     * a further statement behind it, which is what marks the text
     * multi-statement.
     */
    private markMeaningfulContent(): void
    {
        if (this.trailingSemicolonIndex !== null)
        {
            this.hasStatementSeparator = true;
        }

        this.trailingSemicolonIndex = null;
    }

    /**
     * Skips a quoted run with the cursor ON the opening quote. `''`
     * doubling (or `""` for identifiers) never closes the run; when
     * `allowBackslashEscapes` is set (`E'…'` strings), a backslash
     * consumes the character after it, so `\'` cannot close either.
     */
    private skipQuotedRun(quoteCharacter: string, allowBackslashEscapes: boolean): void
    {
        this.position += 1;

        while (this.position < this.sqlText.length)
        {
            const character = this.sqlText.charAt(this.position);

            if (allowBackslashEscapes && character === "\\")
            {
                this.position += 2;
                continue;
            }

            if (character === quoteCharacter)
            {
                if (this.sqlText.charAt(this.position + 1) === quoteCharacter)
                {
                    this.position += 2;
                    continue;
                }

                this.position += 1;
                return;
            }

            this.position += 1;
        }
    }

    private skipLineComment(): void
    {
        const newlineIndex = this.sqlText.indexOf("\n", this.position + 2);
        this.position = newlineIndex === -1 ? this.sqlText.length : newlineIndex + 1;
    }

    /** Postgres block comments nest — the depth counter honours that. */
    private skipBlockComment(): void
    {
        this.position += 2;
        let depth = 1;

        while (this.position < this.sqlText.length && depth > 0)
        {
            const character = this.sqlText.charAt(this.position);
            const nextCharacter = this.sqlText.charAt(this.position + 1);

            if (character === "/" && nextCharacter === "*")
            {
                depth += 1;
                this.position += 2;
            }
            else if (character === "*" && nextCharacter === "/")
            {
                depth -= 1;
                this.position += 2;
            }
            else
            {
                this.position += 1;
            }
        }
    }

    /**
     * With the cursor on a `$`: a dollar-quote delimiter opens a quoted
     * run to its matching closer; `$` + digits is a positional
     * placeholder; anything else is a lone `$` character.
     */
    private consumeDollarConstruct(): void
    {
        this.markMeaningfulContent();

        const delimiter = this.readDollarQuoteDelimiter();

        if (delimiter !== null)
        {
            const closingIndex = this.sqlText.indexOf(delimiter, this.position + delimiter.length);
            this.position = closingIndex === -1 ? this.sqlText.length : closingIndex + delimiter.length;
            return;
        }

        if (SqlLexer.isDigit(this.sqlText.charAt(this.position + 1)))
        {
            const startIndex = this.position;

            this.hasPositionalPlaceholder = true;
            this.position += 1;

            while (this.position < this.sqlText.length && SqlLexer.isDigit(this.sqlText.charAt(this.position)))
            {
                this.position += 1;
            }

            this.positionalPlaceholders.push({
                index: Number(this.sqlText.slice(startIndex + 1, this.position)),
                startIndex,
                endIndex: this.position,
            });

            return;
        }

        this.position += 1;
    }

    /**
     * Reads a dollar-quote delimiter (`$$`, or `$tag$` where the tag is
     * letters/digits/underscores with no leading digit) at the cursor,
     * without moving it. Returns `null` when the `$` opens no quote.
     */
    private readDollarQuoteDelimiter(): string | null
    {
        let cursor = this.position + 1;
        const firstTagCharacter = this.sqlText.charAt(cursor);

        if (firstTagCharacter === "$")
        {
            return "$$";
        }

        if (SqlLexer.isTagStart(firstTagCharacter) === false)
        {
            return null;
        }

        cursor += 1;

        while (cursor < this.sqlText.length && SqlLexer.isTagContinue(this.sqlText.charAt(cursor)))
        {
            cursor += 1;
        }

        return this.sqlText.charAt(cursor) === "$" ? this.sqlText.slice(this.position, cursor + 1) : null;
    }

    /**
     * With the cursor on a `:`: `::` is the cast operator; `:` + a name
     * start records a named-parameter occurrence; anything else is a
     * lone `:` character.
     */
    private consumeColonConstruct(): void
    {
        this.markMeaningfulContent();

        if (this.sqlText.charAt(this.position + 1) === ":")
        {
            this.position += 2;
            return;
        }

        if (SqlLexer.isNameStart(this.sqlText.charAt(this.position + 1)))
        {
            const startIndex = this.position;
            this.position += 2;

            while (this.position < this.sqlText.length && SqlLexer.isNameContinue(this.sqlText.charAt(this.position)))
            {
                this.position += 1;
            }

            this.namedParameters.push({
                name: this.sqlText.slice(startIndex + 1, this.position),
                startIndex,
                endIndex: this.position,
            });

            return;
        }

        this.position += 1;
    }

    private consumeWord(): void
    {
        this.markMeaningfulContent();

        const startIndex = this.position;

        while (this.position < this.sqlText.length && SqlLexer.isWordContinue(this.sqlText.charAt(this.position)))
        {
            this.position += 1;
        }

        const word = this.sqlText.slice(startIndex, this.position);
        const lowercasedWord = word.toLowerCase();

        // Only a top-level `returning` is the outer statement's own
        // clause — inside parentheses it belongs to a CTE body (or
        // other subexpression) and must not suppress the outer append.
        if (lowercasedWord === "returning" && this.parenthesisDepth === 0)
        {
            this.hasTopLevelReturningToken = true;
        }

        if (this.parenthesisDepth === 0)
        {
            this.trackTopLevelWord(lowercasedWord);
        }

        // A bare `e` / `E` immediately before a quote opens an escape
        // string, where backslash escapes apply.
        if ((word === "e" || word === "E") && this.sqlText.charAt(this.position) === "'")
        {
            this.skipQuotedRun("'", true);
        }
    }

    /**
     * Advances the command resolution on a depth-zero word. The first
     * word IS the command unless it opens a `with` chain; inside a
     * chain, each state consumes exactly the words its grammar slot
     * admits, so the first word reached in `after-cte-body` that is
     * not a SEARCH / CYCLE clause opener is the chain's command.
     */
    private trackTopLevelWord(lowercasedWord: string): void
    {
        switch (this.commandTrackingState)
        {
            case "awaiting-first-word":
                if (lowercasedWord === "with")
                {
                    this.commandTrackingState = "expect-cte-name";
                    return;
                }

                this.resolveTopLevelCommand(lowercasedWord);
                return;

            case "expect-cte-name":
                if (lowercasedWord === "recursive")
                {
                    return;
                }

                this.commandTrackingState = "expect-as";
                return;

            case "expect-as":
                if (lowercasedWord === "as")
                {
                    this.commandTrackingState = "expect-cte-body";
                }

                return;

            case "expect-cte-body":
                // `not` / `materialized` sit between `as` and the body.
                return;

            case "after-cte-body":
                if (lowercasedWord === "search")
                {
                    this.commandTrackingState = "search-clause";
                    return;
                }

                if (lowercasedWord === "cycle")
                {
                    this.commandTrackingState = "cycle-clause";
                    return;
                }

                this.resolveTopLevelCommand(lowercasedWord);
                return;

            case "search-clause":
                if (lowercasedWord === "set")
                {
                    this.commandTrackingState = "search-set-column";
                }

                return;

            case "search-set-column":
                this.commandTrackingState = "after-cte-body";
                return;

            case "cycle-clause":
                if (lowercasedWord === "using")
                {
                    this.commandTrackingState = "cycle-using-column";
                }

                return;

            case "cycle-using-column":
                this.commandTrackingState = "after-cte-body";
                return;

            case "resolved":
                this.captureResolvedCommandWord(lowercasedWord);
                return;
        }
    }

    /**
     * Captures the words the session-state detection reads once the
     * command is resolved. Two buffers feed it: the window directly
     * after the command (`SET LOCAL` vs `SET`, the `CREATE` temp
     * forms and a `pg_temp` schema qualification — with `or` /
     * `replace` skipped as pure noise, so `CREATE OR REPLACE TEMP
     * VIEW …` still shows its `temp`), and — for a resolved `select`
     * — the words after the first top-level `INTO`, because
     * `SELECT … INTO [TEMP] …` creates a table mid-select under a
     * command keyword the window alone cannot convict.
     */
    private captureResolvedCommandWord(lowercasedWord: string): void
    {
        if (this.topLevelCommandKeyword === "select")
        {
            if (this.isCapturingSelectIntoTarget)
            {
                if (this.wordsAfterSelectInto.length < 2)
                {
                    this.wordsAfterSelectInto.push(lowercasedWord);
                }
            }
            else if (lowercasedWord === "into" && this.wordsAfterSelectInto.length === 0)
            {
                this.isCapturingSelectIntoTarget = true;
            }
        }

        if (this.topLevelCommandKeyword === "create"
            && (lowercasedWord === "or" || lowercasedWord === "replace"))
        {
            return;
        }

        // Three words cover every convicting shape — `global temp
        // table`, and `recursive view pg_temp` at the far edge;
        // nothing later matters.
        if (this.wordsAfterTopLevelCommand.length < 3)
        {
            this.wordsAfterTopLevelCommand.push(lowercasedWord);
        }
    }

    /**
     * Advances the command resolution on depth-zero structure: a
     * closing parenthesis that returns to depth zero (a CTE body — or,
     * in `expect-as`, the column list between name and `as`), a comma
     * (the next CTE follows — but inside SEARCH / CYCLE column lists a
     * comma continues the clause), or a double-quoted identifier (a
     * quoted CTE name or clause column fills the same slot its
     * unquoted form would).
     */
    private trackTopLevelStructure(event: "close-parenthesis" | "comma" | "quoted-identifier"): void
    {
        if (this.commandTrackingState === "resolved")
        {
            return;
        }

        if (event === "close-parenthesis")
        {
            if (this.commandTrackingState === "expect-cte-body")
            {
                this.commandTrackingState = "after-cte-body";
            }

            return;
        }

        if (event === "comma")
        {
            if (this.commandTrackingState === "after-cte-body")
            {
                this.commandTrackingState = "expect-cte-name";
            }

            return;
        }

        if (this.commandTrackingState === "expect-cte-name")
        {
            this.commandTrackingState = "expect-as";
            return;
        }

        if (this.commandTrackingState === "search-set-column" || this.commandTrackingState === "cycle-using-column")
        {
            this.commandTrackingState = "after-cte-body";
        }
    }

    private resolveTopLevelCommand(lowercasedWord: string): void
    {
        this.topLevelCommandKeyword = lowercasedWord;
        this.commandTrackingState = "resolved";
    }

    /**
     * Whether the statement can leave the session's state DIFFERENT
     * from its post-establishment baseline — the honest static set,
     * in both directions:
     *
     * State-MAKERS: a non-`LOCAL` `SET` (`SET LOCAL` reverts at
     * transaction end; `SET CONSTRAINTS` / `SET TRANSACTION` are
     * transaction-scoped false positives, accepted — a spare reset is
     * harmless); `CREATE TEMP`/`TEMPORARY …` in every spelling the
     * capture window sees (`GLOBAL`/`LOCAL` noise words, `OR REPLACE`
     * skipped as noise, and a `pg_temp` schema qualification, which
     * makes any created object temporary); `SELECT … INTO
     * [TEMP|TEMPORARY] …` and `SELECT … INTO pg_temp.…` (a table
     * created mid-select; a plain or `UNLOGGED` target is a permanent
     * object, not session state); `PREPARE`; `LISTEN`; and `DECLARE`
     * (a `WITH HOLD` cursor outlives its transaction; flagging every
     * top-level `DECLARE` keeps the check word-count-free).
     *
     * State-REMOVERS (`RESET`, `DISCARD`, `DEALLOCATE`, `UNLISTEN`)
     * are flagged too: the baseline includes the framework's own
     * post-connect establishment — a configured `search_path` applied
     * as a session-level `SET` — and `RESET ALL` / `RESET
     * search_path` / `DISCARD` revert it to the SERVER default, below
     * the baseline, for every later borrower. The release reset's
     * replay is what restores it, so a remover must trigger that
     * reset; `DEALLOCATE` / `UNLISTEN` cannot touch the baseline but
     * ride with their family for one honest rule (their cost is a
     * spare reset on rare commands).
     *
     * The documented blind spots: session effects created INSIDE SQL
     * function calls (`select pg_advisory_lock(…)`), and QUOTED
     * spellings of the temp-schema qualification (`create table
     * "pg_temp".t` — word capture reads unquoted identifiers only).
     * Both are statically invisible here; `resetSessionOnRelease:
     * "always"` is the belt-and-braces answer.
     */
    private computeDirtiesSessionState(): boolean
    {
        const commandKeyword = this.topLevelCommandKeyword;

        if (commandKeyword === null)
        {
            return false;
        }

        if (commandKeyword === "set")
        {
            return this.wordsAfterTopLevelCommand[0] !== "local";
        }

        const isTemporaryWord = (word: string | undefined): boolean =>
            word === "temp" || word === "temporary";

        if (commandKeyword === "create")
        {
            return isTemporaryWord(this.wordsAfterTopLevelCommand[0])
                || (
                    (this.wordsAfterTopLevelCommand[0] === "global" || this.wordsAfterTopLevelCommand[0] === "local")
                    && isTemporaryWord(this.wordsAfterTopLevelCommand[1])
                )
                || this.wordsAfterTopLevelCommand.includes("pg_temp");
        }

        if (commandKeyword === "select")
        {
            return isTemporaryWord(this.wordsAfterSelectInto[0])
                || this.wordsAfterSelectInto.includes("pg_temp");
        }

        return commandKeyword === "prepare"
            || commandKeyword === "listen"
            || commandKeyword === "declare"
            || commandKeyword === "reset"
            || commandKeyword === "discard"
            || commandKeyword === "deallocate"
            || commandKeyword === "unlisten";
    }

    private static isWhitespace(character: string): boolean
    {
        return character === " "
            || character === "\t"
            || character === "\n"
            || character === "\r"
            || character === "\f"
            || character === "\v";
    }

    private static isDigit(character: string): boolean
    {
        return character >= "0" && character <= "9";
    }

    private static isWordStart(character: string): boolean
    {
        return (character >= "a" && character <= "z")
            || (character >= "A" && character <= "Z")
            || character === "_";
    }

    /** Postgres identifiers may contain `$` after the first character. */
    private static isWordContinue(character: string): boolean
    {
        return SqlLexer.isWordStart(character) || SqlLexer.isDigit(character) || character === "$";
    }

    private static isTagStart(character: string): boolean
    {
        return SqlLexer.isWordStart(character);
    }

    private static isTagContinue(character: string): boolean
    {
        return SqlLexer.isWordStart(character) || SqlLexer.isDigit(character);
    }

    /** Named-parameter names are `[A-Za-z_][A-Za-z0-9_]*` — no `$`. */
    private static isNameStart(character: string): boolean
    {
        return SqlLexer.isWordStart(character);
    }

    private static isNameContinue(character: string): boolean
    {
        return SqlLexer.isWordStart(character) || SqlLexer.isDigit(character);
    }
}
