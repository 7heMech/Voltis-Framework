import packageDefinition from "../../../../../package.json" with { type: "json" };
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { CommandContext } from "@voltis/modules/Console/CommandContext";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { Context } from "@voltis/modules/Http/Context";
import type { JobContext } from "@voltis/modules/Job/JobContext";

export type StatementAnnotatorOptions = {
    readonly enabled: boolean;

    /** The `application` attribute — the app's name, the same value the connection's `application_name` carries. */
    readonly applicationName: string;
};

/**
 * The origin an active frame names: the matched route on the HTTP
 * channel, the command on the console channel, the job on the job channel.
 */
type StatementOrigin = {
    readonly key: "route" | "command" | "job";
    readonly name: string;
};

/**
 * Appends a sqlcommenter comment to every statement that reaches a
 * driver — `select … ` then `application='shop',framework='voltis',request_id='2f1c…',route='users.show'`
 * between a comment's open and close — so `pg_stat_activity` and the server log trace a statement to the
 * app, the route or command, and the request that issued it. Opt-in
 * (`database.annotations.enabled`); disabled, `annotate` hands back
 * the SAME object, so the compiled statement's session-state and lock
 * facts travel untouched.
 *
 * The serialisation follows the sqlcommenter specification to the
 * letter: each key and value is URL-encoded, a `'` in the encoded
 * form is meta-escaped as `\'`, the value is wrapped in single
 * quotes, the serialised pairs are sorted lexicographically and
 * joined by `,`, and the comment is affixed after the statement. Two
 * of the specification's rules do the safety work: the encoding
 * turns `/` into `%2F`, so no value can carry the star-slash that
 * closes a comment early, and a statement that ALREADY contains a comment is
 * never mutated — a trailing `--` would swallow the annotation, and a
 * statement another layer annotated must not be annotated twice. That
 * rule reads the text naively (a `--` or a slash-star anywhere, a string
 * literal included), and the direction of error is deliberate: an unannotated
 * statement, never a rewritten one.
 *
 * Attributes: `application` (the app name) and `framework` — the
 * framework and its version in sqlcommenter's `name:version` form,
 * `voltis%3A<version>` once encoded, so a server log line names the
 * exact build that issued the statement; the version is the package's,
 * read the way the console kernel reads it — always; `route` (the
 * matched route's name) inside an HTTP frame, `command` inside a
 * console frame and `job` (the job's name) inside a job attempt's
 * frame, from the current frame, so a command a job calls in-process
 * annotates as the command — each read by narrowing the frame's
 * channel string, never `instanceof` (class identity diverges across
 * bundle copies); `request_id` from the logger's ambient request id.
 * A key whose source is absent is omitted: frameless work carries the
 * first two alone. Values are names and ids, never parameter values
 * and never SQL. One consequence to know: an error's `sql` field, the
 * raw path's included, carries the annotation too.
 *
 * Two bounds keep a value from breaking or bloating the statement it
 * rides: a value is made well-formed before it is encoded (a lone
 * surrogate would make the URL encoder throw, and the statement would
 * never run), and a value whose SERIALISED form exceeds
 * `MAX_SERIALISED_VALUE_LENGTH` is dropped whole — never truncated,
 * because a cut correlation id looks valid and is not — with a debug
 * line naming the attribute, never its value.
 */
export class StatementAnnotator
{
    public static readonly FRAMEWORK_NAME: string = "voltis";

    /** `voltis:<package version>` — the framework and the version that produced the statement, one attribute. */
    public static readonly FRAMEWORK_ATTRIBUTE: string = `${StatementAnnotator.FRAMEWORK_NAME}:${packageDefinition.version}`;

    /** The most one attribute's SERIALISED value (URL-encoded, so ASCII — what lands in the statement) may run to; over it, the attribute is dropped. */
    public static readonly MAX_SERIALISED_VALUE_LENGTH: number = 256;

    private readonly enabled: boolean;
    private readonly applicationName: string;

    public constructor(options: StatementAnnotatorOptions)
    {
        this.enabled = options.enabled;
        this.applicationName = options.applicationName;
    }

    /** The hand-built default: a session or runner constructed without the connection entry's services annotates nothing. */
    public static disabled(): StatementAnnotator
    {
        return new StatementAnnotator({ enabled: false, applicationName: "" });
    }

    public get isEnabled(): boolean
    {
        return this.enabled;
    }

    /** The statement to hand the driver: the same object when disabled or left alone, a copy with the comment affixed otherwise. */
    public annotate(statement: CompiledStatement): CompiledStatement
    {
        const annotatedText = this.annotateRawText(statement.text);

        // Annotation rewrites `text` alone, so the spread is what carries the rest of the
        // statement onto the copy: `parameters`, `dirtiesSessionState` and `declaredLock`
        // reach the driver intact rather than a `{ text, parameters }` truncation. When
        // `annotateRawText` left the text as it was — annotation disabled, a statement that
        // already carries a comment, or no attributes to serialise — the caller's own object
        // travels on, so the untouched path copies nothing.
        return annotatedText === statement.text ? statement : { ...statement, text: annotatedText };
    }

    /** The raw path's twin — `unsafeRaw`'s text goes to the driver as it is, plus the comment. */
    public annotateRawText(text: string): string
    {
        if (this.enabled === false || StatementAnnotator.containsComment(text))
        {
            return text;
        }

        const serialisedPairs = this.serialisedAttributes();

        if (serialisedPairs.length === 0)
        {
            return text;
        }

        return `${text} /*${serialisedPairs.join(",")}*/`;
    }

    private serialisedAttributes(): readonly string[]
    {
        const attributes: [string, string][] = [["framework", StatementAnnotator.FRAMEWORK_ATTRIBUTE]];

        if (this.applicationName.length > 0)
        {
            attributes.push(["application", this.applicationName]);
        }

        const origin = StatementAnnotator.readOrigin();

        if (origin !== null)
        {
            attributes.push([origin.key, origin.name]);
        }

        const requestId = log().currentRequestId();

        if (requestId !== null)
        {
            attributes.push(["request_id", requestId]);
        }

        const serialisedPairs: string[] = [];

        for (const [key, value] of attributes)
        {
            const serialisedValue = StatementAnnotator.serialiseValue(value);

            if (serialisedValue.length > StatementAnnotator.MAX_SERIALISED_VALUE_LENGTH)
            {
                log().channel("Database").debug(
                    `Statement annotation dropped the '${key}' attribute — its serialised value exceeds ` +
                    `${StatementAnnotator.MAX_SERIALISED_VALUE_LENGTH} characters.`,
                    { attribute: key }
                );

                continue;
            }

            serialisedPairs.push(`${StatementAnnotator.serialiseKey(key)}='${serialisedValue}'`);
        }

        return serialisedPairs.sort();
    }

    /**
     * The channel context is typed `object` on the frame because the
     * Container module cannot name the Http, Console and Job classes; the
     * channel string says which one it is, and the cast follows that
     * fact — the frame's own documented rule. A `TEST` or
     * `OUT_OF_BAND` frame, or no frame at all, names no origin.
     */
    private static readOrigin(): StatementOrigin | null
    {
        const frame = RequestScope.currentFrame();

        if (frame === null)
        {
            return null;
        }

        if (frame.channel === RequestScopeChannel.HTTP)
        {
            const routeName = (frame.channelContext as Context).request.route?.name ?? null;

            return routeName === null ? null : { key: "route", name: routeName };
        }

        if (frame.channel === RequestScopeChannel.CONSOLE)
        {
            return { key: "command", name: (frame.channelContext as CommandContext).commandName };
        }

        if (frame.channel === RequestScopeChannel.JOB)
        {
            return { key: "job", name: (frame.channelContext as JobContext).jobName };
        }

        return null;
    }

    private static serialiseKey(key: string): string
    {
        return StatementAnnotator.escapeMetaCharacters(encodeURIComponent(key));
    }

    /** The encoded value without its quotes: made well-formed first — the URL encoder throws on a lone surrogate. */
    private static serialiseValue(value: string): string
    {
        return StatementAnnotator.escapeMetaCharacters(encodeURIComponent(value.toWellFormed()));
    }

    /** The specification's one meta character: a `'` surviving the URL encoding becomes `\'`. */
    private static escapeMetaCharacters(encoded: string): string
    {
        return encoded.replaceAll("'", "\\'");
    }

    private static containsComment(text: string): boolean
    {
        return text.includes("--") || text.includes("/*");
    }
}
