import { XMLParser } from "fast-xml-parser";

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
 *  - **`onDangerousProperty`** — the parser's prototype-pollution guard. A
 *    `<__proto__>` / `<constructor>` / `<prototype>` tag would otherwise let
 *    crafted XML write those keys while the object tree is built; the
 *    sanitiser prefixes them so they become inert own properties and can
 *    never reach `Object.prototype`. This protects the parser's *internal*
 *    construction (the historically-exploited surface), which a post-hoc
 *    guard on the returned object cannot.
 *  - **`processEntities` with explicit bounds** — entity decoding stays on so
 *    legitimate predefined entities (`&lt;`, `&amp;`, …) still resolve, but
 *    expansion is capped (`maxTotalExpansions`, `maxExpandedLength`,
 *    `maxEntityCount`, `maxExpansionDepth`) as belt-and-braces against
 *    entity-expansion / "billion laughs" DoS — even though DOCTYPE rejection
 *    already blocks the custom entities that make such a bomb possible.
 *    fast-xml-parser resolves no external entities or DTDs, so there is no
 *    classic XXE vector either.
 *  - **`maxNestedTags`** — caps nesting depth to defeat deeply-nested-XML DoS.
 *  - **`strictReservedNames`** — rejects reserved tag names.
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
 * object carries the full document shape. A rejected DOCTYPE, parse failures,
 * depth overruns, and entity-limit breaches all throw — callers
 * (`request.xml()`) translate the throw into a `MalformedBodyException` (400)
 * so malicious/malformed input is a client error, never a server 500.
 *
 * Prototype-pollution note: protection is the `onDangerousProperty` sanitiser
 * applied during construction, deliberately NOT a recursive null-prototype
 * re-clone of the (arbitrarily deep) result. That keeps `request.xml()`
 * consistent with `request.json()` (which also returns ordinary objects) and
 * avoids a heavy deep transform; the sanitiser already prevents the keys from
 * ever existing.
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
        maxNestedTags: 100,
        processEntities: {
            enabled: true,
            maxEntityCount: 100,
            maxExpansionDepth: 10,
            maxTotalExpansions: 1000,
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
}
