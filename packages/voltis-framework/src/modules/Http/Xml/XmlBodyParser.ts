import { XMLParser } from "fast-xml-parser";
import { SyntaxValidator, type ValidationError } from "fast-xml-validator";

/**
 * Parses an XML request body into a JS object for `request.xml<T>()`, with
 * security hardening baked in for **untrusted** input. Wraps
 * `fast-xml-parser`'s `XMLParser`.
 *
 * Every security-relevant option is set explicitly — including the ones whose
 * library default already happens to be safe — so the posture is locked in and
 * cannot silently change under a future fast-xml-parser default flip.
 *
 * The hardening (all real fast-xml-parser v5 options):
 *
 *  - **DOCTYPE rejection** — any body containing a `<!DOCTYPE` is rejected
 *    outright before parsing (a cheap pre-scan). A DOCTYPE is never needed in
 *    an API request body: the five predefined entities (`&lt;`, `&amp;`, …)
 *    require no DTD, and a `<!DOCTYPE` only enables *custom* `<!ENTITY>`
 *    definitions / external DTDs — precisely the XXE and entity-expansion
 *    attack surface. Rejecting it removes that whole class at the door (OWASP's
 *    recommended posture for untrusted XML) while losing no legitimate input.
 *  - **Well-formedness pre-pass** — the body is checked with
 *    `fast-xml-validator`'s `SyntaxValidator` before parsing, so a
 *    non-well-formed document (mismatched or unclosed tags, stray characters, a
 *    value-less "boolean" attribute, an empty body) is rejected up front.
 *    fast-xml-parser's object parser is otherwise lenient and would
 *    best-effort-parse malformed input into a partial object; this pass makes
 *    `request.xml()` reject malformed bodies with a 400, matching the strictness
 *    of `request.json()` over `JSON.parse`. It runs after the DOCTYPE guard and
 *    before parsing.
 *  - **Prototype-pollution defense (two tiers, both applied during parsing)** —
 *    for the three critical keys `__proto__`, `constructor`, and `prototype`,
 *    fast-xml-parser's internal `sanitizeName` *throws* unconditionally the
 *    moment such a tag name resolves, so a `<__proto__>` element rejects the
 *    whole body (surfaced as `MalformedBodyException`, 400) and never builds an
 *    object — this throw is the library's own hardcoded guard, independent of
 *    the options here. For the lesser prototype-shadowing names (`toString`,
 *    `valueOf`, `hasOwnProperty`, …) the configured **`onDangerousProperty`**
 *    callback renames them to `_${name}`, so they land as inert own properties.
 *    Dangerous *attribute* names are additionally defused by the `@_` prefix
 *    (`__proto__` arrives as the inert `@___proto__`). In every case
 *    `Object.prototype` is unreachable.
 *  - **`processEntities` with explicit bounds** — entity decoding stays on so
 *    legitimate predefined entities (`&lt;`, `&amp;`, …) still resolve. The four
 *    numeric bounds split across two paths, and it is worth being precise about
 *    which gates what, because they are easy to misread as one shared cap:
 *      - `maxEntityCount` / `maxEntitySize` / `maxExpansionDepth` gate the
 *        **custom `<!ENTITY>` / DOCTYPE path only** (they are read inside
 *        fast-xml-parser's `DocTypeReader`). The DOCTYPE guard above rejects
 *        every such body first, so these three are **never reached** under this
 *        configuration — they are pure belt-and-braces that would re-activate
 *        only if the DOCTYPE guard were ever removed.
 *      - `maxTotalExpansions` (100_000) and `maxExpandedLength` (100_000) gate
 *        the **decode pass** that runs on accepted bodies. Only the five
 *        predefined entities can appear there (custom ones need a DOCTYPE), and
 *        the decoder is a single non-recursive linear pass, so a predefined
 *        entity expands exactly **1:1** (`&amp;` → `&`) and *cannot amplify* —
 *        there is no "billion laughs" surface left once DOCTYPEs are blocked.
 *        Each predefined occurrence counts toward `maxTotalExpansions`; none
 *        touch `maxExpandedLength` (their expansion *shrinks* the text, so the
 *        tracked growth delta is negative). `maxTotalExpansions` is therefore
 *        set high — well above any realistic count of escaped characters in a
 *        legitimate field (pasted code, escaped markup / JSON) — so it never
 *        false-rejects honest input, while still bounding the custom-entity path
 *        as a finite backstop should the DOCTYPE guard ever regress.
 *    fast-xml-parser resolves no external entities or DTDs, so there is no
 *    classic XXE vector either.
 *  - **`maxNestedTags`** — caps nesting depth (set to 100) to defeat
 *    deeply-nested-XML DoS. The library compares with a strict `>` against an
 *    ancestor stack that already holds the document's root wrapper, so the
 *    *effective* ceiling sits a level or two above the literal value (a
 *    ~101-deep document still parses; ~102 rejects). The exact figure is a
 *    library-internal counting detail; what matters is that depth is firmly
 *    bounded to roughly this number.
 *  - **`strictReservedNames`** — a deliberately narrow guard: it rejects only a
 *    tag whose name collides with the parser's own structural sentinel keys
 *    (the `#text` node name and the comment / cdata / attribute-group names).
 *    It does NOT reject XML-reserved names such as `<xml>` or `<xmlns>` (those
 *    parse), and it is not the prototype-pollution guard — that is the
 *    `sanitizeName` throw described above. Kept on so a crafted tag cannot
 *    impersonate the parser's own value keys.
 *  - **`parseTagValue` / `parseAttributeValue` both off** — values come back as
 *    raw strings, never coerced. This matches `request.json()` (which preserves
 *    the client's types) and the form / query contract, leaving all coercion
 *    and validation to the `v.*` validators. Eager coercion is *lossy* on
 *    untrusted input — `"007"` → `7`, `"1e3"` → `1000`, a long identifier → a
 *    precision-lost float — so it is deliberately disabled to avoid silent data
 *    corruption.
 *  - **`allowBooleanAttributes` / `htmlEntities` / `captureMetaData` off** —
 *    pinned to their strict values explicitly so the contract stays visible and
 *    cannot drift on a library default change.
 *
 * Attributes are parsed (not ignored) under the `@_` prefix so the parsed
 * object carries the full document shape. A rejected DOCTYPE, a non-well-formed
 * document, parse failures, depth overruns, and entity-limit breaches all
 * throw — the body layer (`HttpRequestBody.parseXml`) translates the throw
 * into a `MalformedBodyException` (400) so malicious/malformed input is a
 * client error, never a server 500.
 *
 * Prototype-pollution note: the defenses above act *during* parsing — the
 * library's hardcoded critical-key throw and the `onDangerousProperty` rename —
 * deliberately NOT via a post-parse recursive null-prototype re-clone of the
 * (arbitrarily deep) result. That keeps `request.xml()` consistent with
 * `request.json()` (both return ordinary objects) and avoids a heavy deep
 * transform; the dangerous keys are refused or renamed before they could ever
 * land on the prototype.
 */
export class XmlBodyParser
{
    private static readonly doctypePattern: RegExp = /<!DOCTYPE/i;

    private static readonly parser: XMLParser = new XMLParser({
        ignoreAttributes: false,
        attributeNamePrefix: "@_",
        parseTagValue: false,
        parseAttributeValue: false,
        allowBooleanAttributes: false,
        htmlEntities: false,
        captureMetaData: false,
        strictReservedNames: true,
        // TODO: source these parse limits (maxNestedTags + the processEntities
        // bounds below) from config — e.g. config('http.xml.maxNestedTags') —
        // with the hardcoded values here as the fallback when unset. They are
        // DoS-protection upper bounds: an override may raise them for a
        // document-heavy API, but the wiring must keep them bounded and never let
        // config disable the guard (no Infinity / unbounded ceiling).
        maxNestedTags: 100,
        processEntities: {
            enabled: true,
            maxEntityCount: 100,
            maxExpansionDepth: 10,
            maxTotalExpansions: 100_000,
            maxExpandedLength: 100_000,
            maxEntitySize: 10_000,
        },
        onDangerousProperty: function(name: string): string
        {
            return `_${name}`;
        },
    });

    public static parse<XmlType = unknown>(raw: string): XmlType
    {
        XmlBodyParser.guardAgainstDoctype(raw);
        XmlBodyParser.guardAgainstMalformedXml(raw);

        return XmlBodyParser.parser.parse(raw) as XmlType;
    }

    /**
     * Rejects any document carrying a `<!DOCTYPE` declaration. A literal
     * `<!DOCTYPE` only ever appears as real markup — in element text it would
     * arrive escaped as `&lt;!DOCTYPE` — so a substring scan is robust. The one
     * accepted false positive is the token sitting verbatim inside a CDATA
     * section, which is vanishingly rare in an API body and trivially avoidable
     * by the client; rejecting it is an acceptable trade for a security guard.
     */
    private static guardAgainstDoctype(raw: string): void
    {
        if (XmlBodyParser.doctypePattern.test(raw))
        {
            throw new Error("XML DOCTYPE declarations are not permitted in request bodies.");
        }
    }

    /**
     * Rejects any body that is not well-formed XML before parsing.
     * fast-xml-parser's object parser is lenient — it best-effort-parses
     * mismatched or unclosed tags, stray leading text, and value-less
     * attributes into a partial object rather than failing. This pre-pass runs
     * `fast-xml-validator`'s `SyntaxValidator` so malformed input is rejected
     * with a 400 at the door, matching the strictness of `request.json()` over
     * `JSON.parse`.
     *
     * `SyntaxValidator.validate` *throws* a `ValidationError` for malformed
     * input in practice (despite its documented `true | ValidationError`
     * return), so both the thrown and returned forms are normalised into one
     * rejection whose message is prefixed `Malformed XML:` — distinct from the
     * DOCTYPE guard and the parser's own security throws, so each failure path
     * stays independently pinnable.
     */
    private static guardAgainstMalformedXml(raw: string): void
    {
        let result: true | ValidationError;

        try
        {
            // allowBooleanAttributes is pinned off explicitly (it is also the
            // library default) so a value-less attribute — an HTML-ism, never
            // well-formed XML — is rejected, and the strict posture cannot drift
            // on a future validator default change.
            result = SyntaxValidator.validate(raw, { allowBooleanAttributes: false });
        }
        catch (error)
        {
            throw new Error(`Malformed XML: ${(error as Error).message}`);
        }

        if (result !== true)
        {
            throw new Error(`Malformed XML: ${result.err.msg}`);
        }
    }
}
