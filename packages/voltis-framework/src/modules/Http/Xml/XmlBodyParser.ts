import { XMLParser } from "fast-xml-parser";

/**
 * Parses an XML request body into a JS object for `request.xml<T>()`, with
 * security hardening baked in for **untrusted** input. Wraps
 * `fast-xml-parser`'s `XMLParser`.
 *
 * The hardening (all real fast-xml-parser v5 options):
 *
 *  - **`onDangerousProperty`** — the parser's prototype-pollution guard. A
 *    `<__proto__>` / `<constructor>` / `<prototype>` tag would otherwise let
 *    crafted XML write those keys while the object tree is built; the
 *    sanitiser prefixes them so they become inert own properties and can
 *    never reach `Object.prototype`. This protects the parser's *internal*
 *    construction (the historically-exploited surface), which a post-hoc
 *    guard on the returned object cannot.
 *  - **`processEntities` with explicit bounds** — entity decoding stays on
 *    so legitimate predefined entities (`&lt;`, `&amp;`, …) still resolve,
 *    but expansion is capped (`maxTotalExpansions`, `maxExpandedLength`,
 *    `maxEntityCount`, `maxExpansionDepth`) to defeat entity-expansion /
 *    "billion laughs" DoS. fast-xml-parser does not resolve external
 *    entities or DTDs, so there is no classic XXE vector.
 *  - **`maxNestedTags`** — caps nesting depth to defeat deeply-nested-XML DoS.
 *  - **`strictReservedNames`** — rejects reserved tag names.
 *
 * Attributes are parsed (not ignored) under the `@_` prefix so the parsed
 * object carries the full document shape. Parse failures, depth overruns,
 * and entity-limit breaches throw — callers (`request.xml()`) translate the
 * throw into a `MalformedBodyException` (400) so malicious/malformed input is
 * a client error, never a server 500.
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
    private static readonly parser: XMLParser = new XMLParser({
        ignoreAttributes: false,
        attributeNamePrefix: "@_",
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
        return XmlBodyParser.parser.parse(raw) as XmlType;
    }
}
