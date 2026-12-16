import Builder, { type SanitizeNameContext, type XMLBuilder } from "fast-xml-builder";
import { InvalidXmlNameError } from "#voltis/modules/Http/Errors/InvalidXmlNameError";

/**
 * Serialises a JS object to an XML string for `response.xml(object)` — the
 * XML counterpart to `JSON.stringify` behind `response.json`.
 *
 * Uses `fast-xml-builder`, the dedicated builder package. fast-xml-parser v5
 * split the builder out into its own package so a security advisory against
 * the parser cannot false-alarm builder-only consumers; we follow that split
 * exactly — the untrusted-input `XmlBodyParser` stays on `fast-xml-parser`'s
 * `XMLParser`, this trusted-output path stays on `fast-xml-builder`. The
 * builder ships its constructor as the module default export (`Builder`) —
 * `XMLBuilder` is the instance type, not the class — hence the default import.
 *
 * Attribute-bearing objects use the conventional `@_` prefix (e.g.
 * `{ user: { "@_id": 1, name: "Al" } }` → `<user id="1"><name>Al</name></user>`).
 * Output is compact (unformatted) — it's a wire payload, not a document for
 * humans. The builder escapes XML special characters in text and attribute
 * values by default, so a value containing `<`, `&`, or `"` is encoded rather
 * than breaking the document.
 *
 * Names are not escaped: the builder writes each key into the markup as
 * an element or attribute name as it stands. So every name is checked
 * against XML's name rules, through the builder's `sanitizeName` option,
 * which the builder calls only for a name that fails its own check, and a
 * key that is not a valid name throws `InvalidXmlNameError`. Without the
 * check, a key built from a visitor's input, such as `x><script>`, would
 * add markup of its own.
 */
export class XmlSerialiser
{
    private static readonly builder: XMLBuilder = new Builder({
        ignoreAttributes: false,
        attributeNamePrefix: "@_",
        format: false,
        suppressEmptyNode: true,
        sanitizeName: XmlSerialiser.refuseInvalidName,
    });

    public static serialise(data: object): string
    {
        return XmlSerialiser.builder.build(data);
    }

    /**
     * Refuses a key that is not a valid XML name. The builder calls this
     * only for such a key, with the name an attribute's key gives after
     * its `@_` prefix, so a valid name never reaches it.
     */
    private static refuseInvalidName(invalidName: string, context: SanitizeNameContext): never
    {
        throw new InvalidXmlNameError(invalidName, context.isAttribute);
    }
}
