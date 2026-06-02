import Builder, { type XMLBuilder } from "fast-xml-builder";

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
 */
export class XmlSerialiser
{
    private static readonly builder: XMLBuilder = new Builder({
        ignoreAttributes: false,
        attributeNamePrefix: "@_",
        format: false,
        suppressEmptyNode: true,
    });

    public static serialise(data: object): string
    {
        return XmlSerialiser.builder.build(data);
    }
}
