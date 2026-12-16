import { describe, expect, test } from "bun:test";
import { InvalidXmlNameError } from "#voltis/modules/Http/Errors/InvalidXmlNameError";
import { XmlSerialiser } from "#voltis/modules/Http/Xml/XmlSerialiser";

/**
 * `XmlSerialiser.serialise(object)` is the XML counterpart to `JSON.stringify`
 * behind `response.xml(object)`. It produces a compact (unformatted) XML wire
 * payload from a plain JS object via `fast-xml-builder`, configured with the
 * conventional `@_` attribute prefix, `#text` text key, and `suppressEmptyNode`.
 *
 * The single most important property is a security one: because the output is
 * an HTTP response body, every value the serialiser writes must be escaped so
 * that attacker-controlled content can never break out of an element or
 * attribute and inject markup. Those guarantees are pinned below with
 * `Regression:` cases. Keys cannot be escaped, since each is written as an
 * element or attribute name, so a key that is not a valid XML name is
 * refused with `InvalidXmlNameError`, and valid names, namespaced ones and
 * the `?xml` declaration among them, still pass.
 */
describe("XmlSerialiser", () =>
{
    describe("serialise() - return type", () =>
    {
        test("returns a string for every input shape it accepts", () =>
        {
            // The kernel writes this value straight into the response body, so
            // the contract is "always a string" — never an object or buffer.
            expect(typeof XmlSerialiser.serialise({ p: "x" })).toBe("string");
            expect(typeof XmlSerialiser.serialise({ user: { "@_id": 1 } })).toBe("string");
            expect(typeof XmlSerialiser.serialise({})).toBe("string");
        });
    });

    describe("serialise() - element structure", () =>
    {
        test("renders a single scalar property as a text element", () =>
        {
            expect(XmlSerialiser.serialise({ p: "hello" })).toBe("<p>hello</p>");
        });

        test("nests nested objects as nested elements to arbitrary depth", () =>
        {
            // { a: { b: { c: "deep" } } } → <a><b><c>deep</c></b></a>
            expect(XmlSerialiser.serialise({ a: { b: { c: "deep" } } }))
                .toBe("<a><b><c>deep</c></b></a>");
        });

        test("renders multiple top-level properties as sibling root elements", () =>
        {
            expect(XmlSerialiser.serialise({ a: "1", b: "2" })).toBe("<a>1</a><b>2</b>");
        });

        test("coerces a numeric value to its decimal text representation", () =>
        {
            expect(XmlSerialiser.serialise({ p: 42 })).toBe("<p>42</p>");
        });

        test("coerces a boolean value to its literal text representation", () =>
        {
            expect(XmlSerialiser.serialise({ p: true })).toBe("<p>true</p>");
        });
    });

    describe("serialise() - arrays as repeated elements", () =>
    {
        test("expands an array of scalars into one repeated element per item", () =>
        {
            // { root: { item: ["one", "two", "three"] } } → three <item> elements,
            // not a single comma-joined element. This is how XML expresses a list.
            expect(XmlSerialiser.serialise({ root: { item: ["one", "two", "three"] } }))
                .toBe("<root><item>one</item><item>two</item><item>three</item></root>");
        });

        test("expands an array of attribute-bearing objects into repeated elements with attributes", () =>
        {
            const data = { list: { item: [{ "@_id": 1, "#text": "a" }, { "@_id": 2, "#text": "b" }] } };

            expect(XmlSerialiser.serialise(data))
                .toBe("<list><item id=\"1\">a</item><item id=\"2\">b</item></list>");
        });

        test("renders a single-element array as exactly one element, not a wrapper", () =>
        {
            // Edge case: an array of length one must still produce a repeated
            // element shape, identical to one element of a longer array.
            expect(XmlSerialiser.serialise({ root: { item: ["only"] } }))
                .toBe("<root><item>only</item></root>");
        });
    });

    describe("serialise() - attributes via the @_ prefix", () =>
    {
        test("turns a numeric @_-prefixed property into a real XML attribute", () =>
        {
            // { user: { "@_id": 1, name: "Al" } }
            //   → <user id="1"><name>Al</name></user>
            expect(XmlSerialiser.serialise({ user: { "@_id": 1, name: "Al" } }))
                .toBe("<user id=\"1\"><name>Al</name></user>");
        });

        test("turns a string @_-prefixed property into a real XML attribute", () =>
        {
            expect(XmlSerialiser.serialise({ user: { "@_id": "7", name: "Al" } }))
                .toBe("<user id=\"7\"><name>Al</name></user>");
        });
    });

    describe("serialise() - the #text key", () =>
    {
        test("uses a #text key as the element's text body alongside an attribute", () =>
        {
            // { p: { "#text": "hello", "@_class": "lead" } }
            //   → <p class="lead">hello</p>
            expect(XmlSerialiser.serialise({ p: { "#text": "hello", "@_class": "lead" } }))
                .toBe("<p class=\"lead\">hello</p>");
        });
    });

    describe("serialise() - compact output (no pretty-printing)", () =>
    {
        test("emits no newlines anywhere in the output", () =>
        {
            const xml = XmlSerialiser.serialise({ root: { a: "1", b: { c: "2" }, d: ["x", "y"] } });

            expect(xml).not.toContain("\n");
        });

        test("emits no inter-element whitespace or indentation in a deep structure", () =>
        {
            // A wire payload, not a document for humans: elements butt directly
            // up against one another with zero formatting between them.
            const xml = XmlSerialiser.serialise({ root: { a: "1", b: { c: "2" }, d: ["x", "y"] } });

            expect(xml).toBe("<root><a>1</a><b><c>2</c></b><d>x</d><d>y</d></root>");
        });

        test("preserves a newline inside a value — compactness suppresses formatting, not content", () =>
        {
            // The "no newlines" guarantee is about the serialiser never adding
            // pretty-printing whitespace between elements. A newline that is part
            // of the data itself is content and must survive intact inside the
            // element body, distinct from structural formatting.
            expect(XmlSerialiser.serialise({ p: "line1\nline2" })).toBe("<p>line1\nline2</p>");
        });
    });

    describe("serialise() - empty and absent values (suppressEmptyNode)", () =>
    {
        test("renders an empty-string value as a self-closing element", () =>
        {
            // suppressEmptyNode collapses <p></p> to <p/>.
            expect(XmlSerialiser.serialise({ p: "" })).toBe("<p/>");
        });

        test("renders a null value as a self-closing element", () =>
        {
            // A null property carries no text content, so it collapses the same
            // way an empty string does rather than emitting the literal "null".
            expect(XmlSerialiser.serialise({ p: null as unknown as string })).toBe("<p/>");
        });

        test("omits an undefined-valued property from the output entirely", () =>
        {
            // suppressEmptyNode collapses empty-string and null to <p/>, but an
            // undefined value is treated as an absent property: the element is
            // dropped rather than self-closed. This distinguishes "present but
            // empty" (null → <p/>) from "absent" (undefined → nothing).
            expect(XmlSerialiser.serialise({ p: undefined as unknown as string })).toBe("");
        });

        test("does not collapse a single-space value — suppression keys off emptiness, not whitespace", () =>
        {
            // Edge case pinning the suppressEmptyNode boundary: a value of one
            // space is non-empty content and must survive verbatim, never be
            // mistaken for an empty node and self-closed to <p/>.
            expect(XmlSerialiser.serialise({ p: " " })).toBe("<p> </p>");
        });

        test("does not collapse the falsy number zero into a self-closing element", () =>
        {
            // Regression: 0 is falsy but is real content. It must render as
            // <p>0</p>, never be swallowed as an empty node by suppressEmptyNode.
            expect(XmlSerialiser.serialise({ p: 0 })).toBe("<p>0</p>");
        });

        test("does not collapse the falsy boolean false into a self-closing element", () =>
        {
            // Regression: false is falsy but is real content. It must render as
            // <p>false</p>, the boolean counterpart to the true case above, and
            // must not be confused with an empty node.
            expect(XmlSerialiser.serialise({ p: false })).toBe("<p>false</p>");
        });

        test("returns an empty string for an object with no properties", () =>
        {
            // No root elements to emit → empty payload.
            expect(XmlSerialiser.serialise({})).toBe("");
        });

        test("collapses an empty array to a single self-closing element", () =>
        {
            // An array with no items contributes no repeated elements, so the
            // wrapping key has no content and self-closes — { root: { item: [] } }
            // yields <root/>, not <root><item/></root>.
            expect(XmlSerialiser.serialise({ root: { item: [] } })).toBe("<root/>");
        });
    });

    /**
     * The escaping behaviour below is the serialiser's security contract. The
     * input is treated as literal data; any character that is significant to
     * XML grammar is encoded so the structure of the document is determined
     * solely by the object shape, never by the values inside it.
     */
    describe("serialise() - XML special character escaping in text", () =>
    {
        test("escapes the less-than character in element text", () =>
        {
            expect(XmlSerialiser.serialise({ p: "<" })).toBe("<p>&lt;</p>");
        });

        test("escapes the greater-than character in element text", () =>
        {
            expect(XmlSerialiser.serialise({ p: ">" })).toBe("<p>&gt;</p>");
        });

        test("escapes the ampersand character in element text", () =>
        {
            expect(XmlSerialiser.serialise({ p: "Tom & Jerry" })).toBe("<p>Tom &amp; Jerry</p>");
        });

        test("escapes the double-quote character in element text", () =>
        {
            expect(XmlSerialiser.serialise({ p: "say \"hi\"" })).toBe("<p>say &quot;hi&quot;</p>");
        });

        test("escapes the single-quote (apostrophe) character in element text", () =>
        {
            // Both quote styles are escaped in text, not just in attributes.
            expect(XmlSerialiser.serialise({ p: "it's" })).toBe("<p>it&apos;s</p>");
        });

        test("escapes all five XML special characters together in a single text run", () =>
        {
            expect(XmlSerialiser.serialise({ p: "<b>x</b> & y" }))
                .toBe("<p>&lt;b&gt;x&lt;/b&gt; &amp; y</p>");
        });
    });

    describe("serialise() - XML special character escaping in attribute values", () =>
    {
        test("escapes the double-quote character in an attribute value", () =>
        {
            // An unescaped double quote here would terminate the attribute and
            // let everything after it become injected markup.
            expect(XmlSerialiser.serialise({ p: { "@_title": "he said \"hi\"", "#text": "t" } }))
                .toBe("<p title=\"he said &quot;hi&quot;\">t</p>");
        });

        test("escapes less-than, greater-than, ampersand, and both quotes in an attribute value", () =>
        {
            expect(XmlSerialiser.serialise({ p: { "@_data": "<a> & \"b\" 'c'", "#text": "t" } }))
                .toBe("<p data=\"&lt;a&gt; &amp; &quot;b&quot; &apos;c&apos;\">t</p>");
        });
    });

    /**
     * The cases below deliberately try to break the serialiser by feeding it
     * the grammar's own delimiters, pre-formed entities, and crafted markup —
     * exactly the inputs an attacker would supply to attempt injection.
     */
    describe("serialise() - Regression: hostile input cannot break the document", () =>
    {
        test("Regression: a literal closing-tag / script sequence in text is escaped, not injected", () =>
        {
            // If the angle brackets leaked through unescaped, the payload would
            // contain a real </p> followed by an executable <script> element.
            // Escaping them keeps the entire string as inert text content of <p>.
            const xml = XmlSerialiser.serialise({ p: "</p><script>alert(1)</script>" });

            expect(xml).toBe("<p>&lt;/p&gt;&lt;script&gt;alert(1)&lt;/script&gt;</p>");
            expect(xml).not.toContain("<script>");
            expect(xml).not.toContain("</script>");
        });

        test("Regression: a closing-tag-like sequence in an attribute value cannot break out of the attribute", () =>
        {
            // A double quote followed by markup is the classic attribute escape;
            // both the quote and the brackets must be encoded.
            const xml = XmlSerialiser.serialise({ p: { "@_title": "\"><script>alert(1)</script>", "#text": "t" } });

            expect(xml).toBe("<p title=\"&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;\">t</p>");
            expect(xml).not.toContain("<script>");
        });

        test("Regression: an already-escaped entity is re-escaped so crafted entities cannot be injected", () =>
        {
            // Input is the literal four characters & a m p ; — treating it as
            // text means the leading ampersand is itself escaped, yielding
            // &amp;amp; rather than passing &amp; through as a live entity.
            expect(XmlSerialiser.serialise({ p: "&amp;" })).toBe("<p>&amp;amp;</p>");
        });

        test("Regression: a numeric character reference in text is neutralised by escaping its ampersand", () =>
        {
            // &#60; would decode to "<" if passed through; escaping the ampersand
            // turns it into the inert literal text &amp;#60;.
            const xml = XmlSerialiser.serialise({ p: "&#60;script&#62;" });

            expect(xml).toBe("<p>&amp;#60;script&amp;#62;</p>");
            expect(xml).not.toContain("&#60;");
        });

        test("Regression: a CDATA-like literal in text is escaped rather than emitted as a CDATA section", () =>
        {
            // The serialiser must not honour an attacker-supplied CDATA wrapper;
            // the angle brackets are escaped and the string stays inert text.
            const xml = XmlSerialiser.serialise({ p: "<![CDATA[x]]>" });

            expect(xml).toBe("<p>&lt;![CDATA[x]]&gt;</p>");
            expect(xml).not.toContain("<![CDATA[");
        });
    });

    /**
     * Numbers are coerced to text via their default string representation. The
     * serialiser does not validate numeric finiteness or canonicalise the form,
     * so these cases pin exactly what reaches the wire for the awkward members
     * of the number domain.
     */
    describe("serialise() - number-domain coercion edge cases", () =>
    {
        test("writes negative zero with its sign, as -0, in element text and in an attribute value", () =>
        {
            // -0 and 0 are distinct IEEE 754 values. The builder keeps the sign
            // rather than writing the "0" String(-0) gives, and "-0" is a valid
            // XML Schema number, so a client reads back the value that was sent.
            // response.json() writes 0 here, since JSON.stringify drops the sign.
            expect(XmlSerialiser.serialise({ p: -0 })).toBe("<p>-0</p>");
            expect(XmlSerialiser.serialise({ p: { "@_value": -0 } })).toBe("<p value=\"-0\"/>");
            expect(XmlSerialiser.serialise({ p: 0 })).toBe("<p>0</p>");
        });

        test("emits IEEE 754 floating-point precision loss verbatim rather than rounding it", () =>
        {
            // 0.1 + 0.2 === 0.30000000000000004 in IEEE 754. The serialiser is a
            // transport, not a rounder: the exact computed value reaches the wire.
            expect(XmlSerialiser.serialise({ p: 0.1 + 0.2 })).toBe("<p>0.30000000000000004</p>");
        });

        test("renders a large magnitude number in exponential text form", () =>
        {
            // 1e21 stringifies to "1e+21" in JS; that exact text is what appears
            // in the element body.
            expect(XmlSerialiser.serialise({ p: 1e21 })).toBe("<p>1e+21</p>");
        });

        test("renders the non-finite value NaN as the literal text NaN", () =>
        {
            // NaN is not a valid XML number, but the serialiser does not reject
            // it — it coerces via String(NaN) and emits the literal text. This
            // pins that behaviour so a future change to it is a conscious one.
            expect(XmlSerialiser.serialise({ p: NaN })).toBe("<p>NaN</p>");
        });

        test("renders positive Infinity as the literal text Infinity", () =>
        {
            expect(XmlSerialiser.serialise({ p: Infinity })).toBe("<p>Infinity</p>");
        });

        test("renders negative Infinity as the literal text -Infinity", () =>
        {
            expect(XmlSerialiser.serialise({ p: -Infinity })).toBe("<p>-Infinity</p>");
        });
    });

    /**
     * Object keys become element / attribute names. These cases confirm that
     * dangerous-looking keys are treated as ordinary string keys with no special
     * meaning — there is no prototype pollution and no privileged key handling.
     */
    describe("serialise() - prototype-chain key names are treated as ordinary keys", () =>
    {
        test("Regression: a __proto__ key is rendered as a literal element, not a prototype mutation", () =>
        {
            // The key arrives via parsed JSON so it is a real own-property named
            // "__proto__" rather than the prototype accessor. It must serialise
            // to a plain <__proto__> element and the sibling key must survive.
            const data = JSON.parse('{"__proto__":"x","a":"1"}') as object;

            expect(XmlSerialiser.serialise(data)).toBe("<__proto__>x</__proto__><a>1</a>");
        });

        test("renders a constructor key as a literal element rather than treating it specially", () =>
        {
            // "constructor" carries no privileged meaning as an object key here;
            // it serialises as an ordinary element alongside its sibling.
            expect(XmlSerialiser.serialise({ constructor: "x", a: "1" } as object))
                .toBe("<constructor>x</constructor><a>1</a>");
        });
    });

    /**
     * Keys are written into the markup as element and attribute names, which
     * cannot be escaped. A key that is not a valid XML name is refused, on
     * every path the builder writes a name through, so a key built from a
     * visitor's input cannot add markup of its own.
     */
    describe("serialise() - Regression: a key that is not an XML name is refused", () =>
    {
        /** The error a serialisation threw, failing the case when it threw none or another. */
        function invalidNameErrorOf(data: object): InvalidXmlNameError
        {
            try
            {
                XmlSerialiser.serialise(data);
            }
            catch (serialisationError)
            {
                if (serialisationError instanceof InvalidXmlNameError)
                {
                    return serialisationError;
                }

                throw serialisationError;
            }

            throw new Error(`Expected InvalidXmlNameError, and ${JSON.stringify(data)} was serialised.`);
        }

        test("Regression: an element key holding markup is refused, naming the key, rather than writing a script element", () =>
        {
            const hostileKey = "x><script>alert(1)</script><b ";
            const refusal = invalidNameErrorOf({ note: { [hostileKey]: "v" } });

            expect(refusal.invalidName).toBe(hostileKey);
            expect(refusal.isAttributeName).toBe(false);
            expect(refusal.code).toBe("http-response-invalid-xml-name");
            expect(refusal.message).toContain(JSON.stringify(hostileKey));
        });

        test("Regression: an attribute key holding an event handler is refused, named without its @_ prefix", () =>
        {
            const refusal = invalidNameErrorOf({ note: { ["@_x onload=alert(1)"]: "v" } });

            expect(refusal.invalidName).toBe("x onload=alert(1)");
            expect(refusal.isAttributeName).toBe(true);
        });

        test.each([
            ["a string value", { "bad key": "v" }],
            ["a null value", { "bad key": null }],
            ["an array of values", { "bad key": ["a", "b"] }],
            ["an empty array", { "bad key": [] }],
            ["an object value", { "bad key": { child: "v" } }],
            ["a deeply nested key", { a: { b: { c: { "bad key": "v" } } } }],
            ["a key inside an array item", { items: [{ ok: "v" }, { "bad key": "v" }] }],
        ])("refuses an invalid element name that holds %s", (_description, data) =>
        {
            expect(invalidNameErrorOf(data).invalidName).toBe("bad key");
        });

        test.each([
            ["one that starts with a digit", "1abc"],
            ["an empty key", ""],
            ["one with two colons", "a:b:c"],
            ["one with a space", "first name"],
            ["one holding a quote", "a\"b"],
        ])("refuses an element name that is %s", (_description, invalidName) =>
        {
            expect(invalidNameErrorOf({ [invalidName]: "v" }).invalidName).toBe(invalidName);
        });

        test("refuses a processing instruction whose name is not valid, naming it without its ?", () =>
        {
            expect(invalidNameErrorOf({ ["?x y"]: { "@_version": "1.0" } }).invalidName).toBe("x y");
        });

        test("keeps the first hundred characters of a long name, by code point, so an emoji is never split", () =>
        {
            const refusal = invalidNameErrorOf({ [`<${"🙂".repeat(150)}`]: "v" });
            const keptCharacters = Array.from(refusal.invalidName);

            expect(keptCharacters.length).toBe(101);
            expect(keptCharacters.at(-1)).toBe("…");
            expect(keptCharacters.slice(1, 100).every((character) => character === "🙂")).toBe(true);
        });

        test("keeps a name of exactly a hundred characters whole", () =>
        {
            const invalidName = `<${"a".repeat(99)}`;

            expect(invalidNameErrorOf({ [invalidName]: "v" }).invalidName).toBe(invalidName);
        });

        test("writes valid names: namespaced elements and attributes, the xml: prefix, dots, hyphens, underscores and letters outside ASCII", () =>
        {
            const data = { "ns:user": { "@_id": 1, "@_xml:lang": "en", "#text": "Al", "first-name.x_y": "z", "_private": "p", "café": "c" } };

            expect(XmlSerialiser.serialise(data)).toBe(
                "<ns:user id=\"1\" xml:lang=\"en\">Al<first-name.x_y>z</first-name.x_y><_private>p</_private><café>c</café></ns:user>"
            );
        });

        test("writes the ?xml declaration, whose leading ? is not part of its name", () =>
        {
            expect(XmlSerialiser.serialise({ "?xml": { "@_version": "1.0" }, root: "x" })).toBe("<?xml version=\"1.0\"?><root>x</root>");
        });
    });

    describe("serialise() - unicode and non-ASCII content", () =>
    {
        test("passes unicode letters and emoji through unescaped and intact", () =>
        {
            // Non-ASCII characters are not XML-significant, so they survive
            // verbatim — including a multi-code-unit emoji surrogate pair.
            const value = "héllo 🙂 ünïcödé";

            expect(XmlSerialiser.serialise({ p: value })).toBe(`<p>${value}</p>`);
        });

        test("preserves a lone emoji surrogate pair without corruption", () =>
        {
            // "🙂".length === 2 in UTF-16; the serialiser must not split or drop
            // either half of the surrogate pair.
            expect(XmlSerialiser.serialise({ p: "🙂" })).toBe("<p>🙂</p>");
        });
    });
});
