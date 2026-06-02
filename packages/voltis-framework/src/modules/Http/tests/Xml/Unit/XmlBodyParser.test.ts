import { describe, expect, test } from "bun:test";
import { XmlBodyParser } from "@voltis/modules/Http/Xml/XmlBodyParser";

/**
 * XmlBodyParser is the security-hardened front door for `request.xml<T>()`. It
 * wraps fast-xml-parser with an explicitly-locked, untrusted-input posture:
 * DOCTYPE rejection before parsing, no value coercion, a prototype-pollution
 * sanitiser during construction, a nesting-depth cap, and entity-expansion
 * bounds. These tests treat every guarantee as a contract to be broken and pin
 * the exact behaviour observed against fast-xml-parser v5 so a future library
 * default flip or option drift surfaces as a red test rather than a silent
 * security regression.
 *
 * The parser wraps every document in its single root element, so a body of
 * `<root>...</root>` parses to `{ root: { ... } }`; attributes appear under the
 * `@_` prefix.
 */
describe("XmlBodyParser", () =>
{
    describe("no value coercion — values come back as raw strings", () =>
    {
        // parseTagValue and parseAttributeValue are both off. Eager coercion is
        // lossy on untrusted input (007 -> 7, a long id -> a precision-lost
        // float), so the parser must hand back the exact source text and leave
        // all coercion to the v.* validators. These cases assert the *type* is
        // string, not merely that the value compares equal — a coerced number
        // can still `==` its string form in loose comparisons.

        test("Regression: a leading-zero value stays the string \"007\" and is never coerced to the number 7", () =>
        {
            const parsed = XmlBodyParser.parse<{ root: { id: unknown } }>("<root><id>007</id></root>");

            expect(typeof parsed.root.id).toBe("string");
            expect(parsed.root.id).toBe("007");
        });

        test("Regression: a 20-digit identifier survives exactly with no IEEE-754 float precision loss", () =>
        {
            // 12345678901234567890 exceeds Number.MAX_SAFE_INTEGER; coercing it
            // to a float would round it to 12345678901234567168. The raw string
            // must come back byte-for-byte intact.
            const parsed = XmlBodyParser.parse<{ root: { id: unknown } }>("<root><id>12345678901234567890</id></root>");

            expect(typeof parsed.root.id).toBe("string");
            expect(parsed.root.id).toBe("12345678901234567890");
        });

        test("Regression: scientific notation \"1e3\" stays the literal string and is not expanded to 1000", () =>
        {
            const parsed = XmlBodyParser.parse<{ root: { v: unknown } }>("<root><v>1e3</v></root>");

            expect(typeof parsed.root.v).toBe("string");
            expect(parsed.root.v).toBe("1e3");
        });

        test("Regression: a hexadecimal-looking value \"0x1F\" stays the literal string and is not parsed as 31", () =>
        {
            const parsed = XmlBodyParser.parse<{ root: { v: unknown } }>("<root><v>0x1F</v></root>");

            expect(typeof parsed.root.v).toBe("string");
            expect(parsed.root.v).toBe("0x1F");
        });

        test("Regression: the text \"true\" stays the string \"true\" and is not coerced to a boolean", () =>
        {
            const parsed = XmlBodyParser.parse<{ root: { v: unknown } }>("<root><v>true</v></root>");

            expect(typeof parsed.root.v).toBe("string");
            expect(parsed.root.v).toBe("true");
        });

        test("Regression: a numeric attribute value stays a string under the @_ prefix and is not coerced", () =>
        {
            const parsed = XmlBodyParser.parse<{ root: Record<string, unknown> }>('<root v="42"></root>');

            expect(typeof parsed.root["@_v"]).toBe("string");
            expect(parsed.root["@_v"]).toBe("42");
        });

        test("Regression: a boolean-looking attribute value stays a string and is not coerced to a boolean", () =>
        {
            const parsed = XmlBodyParser.parse<{ root: Record<string, unknown> }>('<root v="true"></root>');

            expect(typeof parsed.root["@_v"]).toBe("string");
            expect(parsed.root["@_v"]).toBe("true");
        });

        test("Regression: leading and trailing whitespace around a value is trimmed while internal whitespace is preserved", () =>
        {
            // No coercion does not mean no trimming — fast-xml-parser's
            // trimValues default is on, so the edges of an element value are
            // stripped. Internal spacing inside the value is left intact. A
            // caller must not rely on byte-for-byte preservation of surrounding
            // whitespace; pinning both halves makes any trim-default change show.
            const parsed = XmlBodyParser.parse<{ root: { v: unknown } }>("<root><v>  a   b  </v></root>");

            expect(parsed.root.v).toBe("a   b");
        });

        test("Regression: a trimmed value that still looks numeric remains the trimmed string, never coerced through the trim", () =>
        {
            // Trimming must not become a back door to coercion: " 007 " trims to
            // "007" and stays a string, it does not become the number 7.
            const parsed = XmlBodyParser.parse<{ root: { id: unknown } }>("<root><id> 007 </id></root>");

            expect(typeof parsed.root.id).toBe("string");
            expect(parsed.root.id).toBe("007");
        });
    });

    describe("predefined XML entities decode without any DOCTYPE", () =>
    {
        test("Regression: the five predefined entities resolve to their characters even though processEntities never sees a DTD", () =>
        {
            // &lt; &gt; &amp; &apos; &quot; are built into XML itself and need no
            // <!ENTITY> declaration. Decoding them must keep working after the
            // DOCTYPE guard removes the *custom* entity surface.
            const parsed = XmlBodyParser.parse<{ root: { v: unknown } }>("<root><v>&lt;&gt;&amp;&apos;&quot;</v></root>");

            expect(parsed.root.v).toBe("<>&'\"");
        });

        test("a large run of predefined entities decodes fully and stays well under the expansion bounds", () =>
        {
            // 50 predefined &lt; entities — confirms the entity-bounds config
            // does not clip legitimate predefined-entity decoding.
            const parsed = XmlBodyParser.parse<{ root: { v: unknown } }>(`<root><v>${"&lt;".repeat(50)}</v></root>`);

            expect(parsed.root.v).toBe("<".repeat(50));
        });

        test("Regression: a body with far more predefined entities than maxEntityCount still parses — maxEntityCount caps custom DTD <!ENTITY> definitions, not predefined-entity usage", () =>
        {
            // maxEntityCount (100) is read only on the DOCTYPE / custom-<!ENTITY>
            // path inside fast-xml-parser's DocTypeReader, which the DOCTYPE guard
            // makes unreachable. It does NOT cap usage of the five predefined
            // entities. 101 — and far beyond — must therefore parse, so an honest
            // body containing 100+ escaped characters (a common shape for an
            // HTML-escaped text field) is never falsely rejected at the 100 mark.
            const justOverEntityCount = XmlBodyParser.parse<{ root: { v: unknown } }>(
                `<root><v>${"&amp;".repeat(101)}</v></root>`,
            );

            expect(justOverEntityCount.root.v).toBe("&".repeat(101));

            const wellBeyondEntityCount = XmlBodyParser.parse<{ root: { v: unknown } }>(
                `<root><v>${"&amp;".repeat(5_000)}</v></root>`,
            );

            expect(wellBeyondEntityCount.root.v).toBe("&".repeat(5_000));
        });

        test("Regression: predefined-entity decoding is bounded by maxTotalExpansions (100,000), not maxEntityCount — 100,000 resolve, the 100,001st is rejected by the expansion-count limit", () =>
        {
            // The only limit that actually gates predefined-entity usage in an
            // accepted body is maxTotalExpansions. Predefined entities expand 1:1
            // and cannot amplify — the decoder is a single non-recursive linear
            // pass, and DOCTYPEs (the sole source of recursive custom entities)
            // are rejected up front — so the cap is set high enough never to clip
            // a legitimate escape-heavy field while still bounding the
            // custom-entity path as a finite backstop. Pin both sides of the exact
            // threshold so any drift in the configured bound, or in the library's
            // counting, surfaces as a red test.
            const atLimit = XmlBodyParser.parse<{ root: { v: unknown } }>(
                `<root><v>${"&amp;".repeat(100_000)}</v></root>`,
            );

            expect(atLimit.root.v).toBe("&".repeat(100_000));

            const overLimit = function(): unknown
            {
                return XmlBodyParser.parse(`<root><v>${"&amp;".repeat(100_001)}</v></root>`);
            };

            // Pin the failure PATH, not merely "it threw": the expansion-count
            // limit emits this exact phrase — distinct from maxEntityCount's
            // "Entity count ... exceeds maximum", maxExpandedLength's "Expanded
            // content length limit", the nesting cap's "Maximum nested tags
            // exceeded", the DOCTYPE guard, and the "Malformed XML:" pre-pass.
            // The "100000" assertion ties the test to the configured cap value.
            expect(overLimit).toThrow("Entity expansion count limit exceeded");
            expect(overLimit).toThrow("100000");
        });

        test("Regression: a decimal numeric character reference is left undecoded as a literal string, never expanded to its character", () =>
        {
            // Contrast with the five NAMED predefined entities above, which DO
            // decode. A numeric character reference (&#60; is '<' in the XML
            // spec) is NOT decoded by this configuration — it comes back as the
            // literal text "&#60;". This is the parser's own escape grammar
            // arriving in the input, and the locked options leave it untouched
            // rather than resolving it, so callers see exactly what was sent.
            const parsed = XmlBodyParser.parse<{ root: { v: unknown } }>("<root><v>&#60;</v></root>");

            expect(typeof parsed.root.v).toBe("string");
            expect(parsed.root.v).toBe("&#60;");
        });

        test("Regression: a hexadecimal numeric character reference is also left undecoded as a literal string", () =>
        {
            // &#x3C; is the hex form of '<'. Same contract as the decimal form:
            // it is not resolved to the character, it stays the literal text.
            const parsed = XmlBodyParser.parse<{ root: { v: unknown } }>("<root><v>&#x3C;</v></root>");

            expect(typeof parsed.root.v).toBe("string");
            expect(parsed.root.v).toBe("&#x3C;");
        });

        test("Regression: a named predefined entity decodes while a numeric reference beside it stays literal in the same value", () =>
        {
            // Decisive proof the two are handled differently: &amp; resolves to
            // '&' but the adjacent &#38; (also '&') is left as literal text. A
            // future option flip that started decoding numeric references — or
            // stopped decoding named ones — would break this in one assertion.
            const parsed = XmlBodyParser.parse<{ root: { v: unknown } }>("<root><v>&amp;&#38;</v></root>");

            expect(parsed.root.v).toBe("&&#38;");
        });
    });

    describe("DOCTYPE rejection — the principal untrusted-input guard", () =>
    {
        // A DOCTYPE is never needed in an API body and is the gateway to custom
        // <!ENTITY> definitions and external DTDs (the XXE / entity-expansion
        // surface). The parser rejects any body containing <!DOCTYPE before
        // fast-xml-parser ever runs. Each assertion pins the DOCTYPE-specific
        // message so we know the dedicated guard fired and not a generic parse
        // error further down.

        test("Regression: an uppercase DOCTYPE carrying a custom ENTITY definition is rejected by the DOCTYPE guard", () =>
        {
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse('<!DOCTYPE foo [ <!ENTITY x "y"> ]><root>&x;</root>');
            };

            expect(attempt).toThrow("XML DOCTYPE declarations are not permitted in request bodies.");
        });

        test("Regression: a lowercase doctype is rejected — the guard is case-insensitive", () =>
        {
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("<!doctype html><root></root>");
            };

            expect(attempt).toThrow("XML DOCTYPE declarations are not permitted in request bodies.");
        });

        test("Regression: a DOCTYPE placed after an XML prolog is still rejected", () =>
        {
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse('<?xml version="1.0"?>\n<!DOCTYPE foo><root></root>');
            };

            expect(attempt).toThrow("XML DOCTYPE declarations are not permitted in request bodies.");
        });

        test("Regression: the rejection message names DOCTYPE, proving the dedicated guard fired and not a downstream parse error", () =>
        {
            // Pins the failure path. A generic fast-xml-parser error would carry
            // a different message; asserting the DOCTYPE phrase guarantees the
            // pre-scan guard is the branch that rejected this input.
            let captured: Error | undefined;

            try
            {
                XmlBodyParser.parse("<!DOCTYPE note SYSTEM \"note.dtd\"><note></note>");
            }
            catch (error)
            {
                captured = error as Error;
            }

            expect(captured).toBeInstanceOf(Error);
            expect(captured?.message).toContain("DOCTYPE");
            expect(captured?.message).toContain("not permitted");
        });

        test("Regression: a classic billion-laughs entity bomb is blocked at the DOCTYPE guard, never reaching entity expansion", () =>
        {
            // A billion-laughs bomb needs custom <!ENTITY> definitions, which can
            // only live in a DOCTYPE. Because the DOCTYPE guard runs first, the
            // bomb is rejected at the door — so the failure path here is the
            // DOCTYPE message, NOT an entity-count message. The processEntities
            // bounds (maxEntityCount/maxExpansionDepth/...) sit behind this guard
            // as belt-and-braces, never exercised by a DOCTYPE-bearing payload.
            const billionLaughs =
                '<?xml version="1.0"?>'
                + '<!DOCTYPE lolz ['
                + '<!ENTITY lol "lol">'
                + '<!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">'
                + '<!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">'
                + ']>'
                + '<lolz>&lol3;</lolz>';

            const attempt = function(): unknown
            {
                return XmlBodyParser.parse(billionLaughs);
            };

            expect(attempt).toThrow("XML DOCTYPE declarations are not permitted in request bodies.");
        });

        test("a DOCTYPE token sitting verbatim inside a CDATA section is the documented accepted false positive — it is still rejected", () =>
        {
            // The guard is a substring pre-scan, so a literal <!DOCTYPE inside
            // CDATA trips it even though it is technically data. This is the one
            // documented false positive and an accepted trade for a cheap,
            // robust security guard; locking it in flags any change to the scan.
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("<root><![CDATA[<!DOCTYPE foo>]]></root>");
            };

            expect(attempt).toThrow("XML DOCTYPE declarations are not permitted in request bodies.");
        });

        test("a DOCTYPE token sitting inside an XML comment is rejected for the same substring-scan reason", () =>
        {
            // A comment is the other place a literal <!DOCTYPE can sit without
            // being structural markup. The substring pre-scan does not parse
            // comments, so it trips here too — the same accepted false-positive
            // class as the CDATA case. Pinned so the scan's breadth stays an
            // explicit, deliberate part of the guard's contract.
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("<root><!-- <!DOCTYPE foo> --></root>");
            };

            expect(attempt).toThrow("XML DOCTYPE declarations are not permitted in request bodies.");
        });

        test("a DOCTYPE declaration broken across a newline is still rejected — the guard is whitespace-tolerant within the token", () =>
        {
            // The pre-scan matches the <!DOCTYPE token itself; a newline between
            // the token and the doctype name does not let the declaration slip
            // past. Confirms the guard cannot be evaded by reformatting.
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("<!DOCTYPE\nfoo><root></root>");
            };

            expect(attempt).toThrow("XML DOCTYPE declarations are not permitted in request bodies.");
        });

        test("an escaped DOCTYPE token in element text is NOT rejected — the guard only fires on literal markup", () =>
        {
            // In real element text a DOCTYPE would arrive escaped as
            // &lt;!DOCTYPE, never as literal markup. That must parse cleanly and
            // decode to the literal string, proving the guard does not reject
            // legitimate text that merely mentions the token.
            const parsed = XmlBodyParser.parse<{ root: unknown }>("<root>&lt;!DOCTYPE foo&gt;</root>");

            expect(parsed.root).toBe("<!DOCTYPE foo>");
        });
    });

    describe("maxNestedTags — deeply-nested-XML DoS cap", () =>
    {
        // The parser caps nesting at maxNestedTags: 100. Build the documents
        // programmatically rather than hand-typing hundreds of tags.

        const buildNestedDocument = function(depth: number): string
        {
            let openingTags = "";
            let closingTags = "";

            for (let level = 0; level < depth; level++)
            {
                openingTags += `<l${level}>`;
                closingTags = `</l${level}>` + closingTags;
            }

            return `${openingTags}x${closingTags}`;
        };

        test("a modestly nested document well within the limit parses successfully", () =>
        {
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse(buildNestedDocument(50));
            };

            expect(attempt).not.toThrow();
        });

        test("Regression: a document nested far beyond the cap is rejected by the nesting limit, not by any other guard", () =>
        {
            // Pins the failure path to the depth cap via its unique message.
            // Depth 150 is comfortably past the configured limit of 100.
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse(buildNestedDocument(150));
            };

            expect(attempt).toThrow("Maximum nested tags exceeded");
        });

        test("Regression: the nesting cap rejects at depth 102 — pinning the exact observed threshold for the configured limit of 100", () =>
        {
            // fast-xml-parser v5's counter admits a small number of levels beyond
            // the raw `maxNestedTags` value before it trips; depth 101 still
            // parses and depth 102 is the first rejection. Pinning the precise
            // boundary makes any future shift in the library's counting visible.
            const justUnder = function(): unknown
            {
                return XmlBodyParser.parse(buildNestedDocument(101));
            };

            const justOver = function(): unknown
            {
                return XmlBodyParser.parse(buildNestedDocument(102));
            };

            expect(justUnder).not.toThrow();
            expect(justOver).toThrow("Maximum nested tags exceeded");
        });
    });

    describe("prototype pollution — keys can never reach Object.prototype", () =>
    {
        // The central guarantee: no crafted XML can write to Object.prototype
        // while the object tree is built. fast-xml-parser v5 splits the dangerous
        // keys into two tiers, and the parser's behaviour differs by tier — both
        // are verified here, and both must leave the global prototype untouched.

        test("Regression: a <__proto__> element is rejected outright by the parser's reserved-keyword guard", () =>
        {
            // For the three critical keys, fast-xml-parser's sanitizeName throws
            // BEFORE the onDangerousProperty callback is consulted — the most
            // dangerous keys never even get a sanitised rename, they are refused.
            // Pin the [SECURITY] message so we know the keyword guard fired.
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("<root><__proto__>polluted</__proto__></root>");
            };

            expect(attempt).toThrow("[SECURITY]");
            expect(attempt).toThrow("__proto__");
        });

        test("Regression: a <constructor> element is rejected by the reserved-keyword guard", () =>
        {
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("<root><constructor>c</constructor></root>");
            };

            expect(attempt).toThrow("[SECURITY]");
            expect(attempt).toThrow("constructor");
        });

        test("Regression: a <prototype> element is rejected by the reserved-keyword guard", () =>
        {
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("<root><prototype>p</prototype></root>");
            };

            expect(attempt).toThrow("[SECURITY]");
            expect(attempt).toThrow("prototype");
        });

        test("Regression: a non-critical dangerous key like <toString> is neutralised by onDangerousProperty's underscore prefix", () =>
        {
            // toString is dangerous (it shadows Object.prototype.toString) but is
            // NOT one of the three critical keys, so it routes through
            // onDangerousProperty, which renames `name` to `_${name}`. The
            // resulting key is the inert own property "_toString" — assert the
            // sanitised key empirically rather than from the source.
            const parsed = XmlBodyParser.parse<{ root: Record<string, unknown> }>("<root><toString>x</toString></root>");

            expect(parsed.root).toHaveProperty("_toString", "x");
            expect(parsed.root).not.toHaveProperty("toString", "x");
        });

        test("Regression: the onDangerousProperty rename leaves the real Object.prototype.toString intact and unshadowed", () =>
        {
            // The sanitiser path is the one that actually SUCCEEDS and builds an
            // object, so it is the more important path to prove safe: after
            // parsing, the genuine Object.prototype.toString must still be the
            // native function and a fresh {} must call it normally — the crafted
            // value landed on "_toString", never on the prototype's "toString".
            XmlBodyParser.parse<{ root: Record<string, unknown> }>("<root><toString>x</toString></root>");

            expect(typeof ({} as Record<string, unknown>).toString).toBe("function");
            expect({}.toString()).toBe("[object Object]");
            expect((Object.prototype as Record<string, unknown>)._toString).toBeUndefined();
        });

        test("Regression: other non-critical dangerous keys such as <valueOf> and <hasOwnProperty> route through the same underscore-prefix sanitiser", () =>
        {
            // Confirms the sanitiser tier is not a one-off for toString: any
            // prototype-shadowing-but-non-critical key is renamed the same way,
            // landing as an inert own property and never on the prototype.
            const valueOfDoc = XmlBodyParser.parse<{ root: Record<string, unknown> }>("<root><valueOf>x</valueOf></root>");
            const hasOwnDoc = XmlBodyParser.parse<{ root: Record<string, unknown> }>("<root><hasOwnProperty>y</hasOwnProperty></root>");

            expect(valueOfDoc.root).toHaveProperty("_valueOf", "x");
            expect(hasOwnDoc.root).toHaveProperty("_hasOwnProperty", "y");
            expect(typeof ({} as Record<string, unknown>).valueOf).toBe("function");
            expect(typeof ({} as Record<string, unknown>).hasOwnProperty).toBe("function");
        });

        test("Regression: a dangerous attribute name is neutralised under the combined @_ and sanitiser prefixes", () =>
        {
            // As an attribute, __proto__ does not hit the element keyword guard;
            // it arrives under the @_ attribute prefix as the inert own property
            // "@___proto__" and never touches the prototype.
            const parsed = XmlBodyParser.parse<{ root: Record<string, unknown> }>('<root __proto__="x"></root>');

            expect(parsed.root).toHaveProperty("@___proto__", "x");
        });

        test("Regression: parsing a __proto__-bearing document does not pollute Object.prototype globally", () =>
        {
            // Even though the critical-key parse throws, the global prototype
            // must remain pristine before and after the attempt. A fresh {} must
            // gain no injected property and Object.prototype must carry no new
            // key. The throw is pinned to the reserved-keyword guard (not a bare
            // toThrow) so this stays distinct from the DOCTYPE / nesting paths
            // and proves the keyword guard — not some later error — refused it.
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("<root><__proto__>polluted</__proto__></root>");
            };

            expect(attempt).toThrow("[SECURITY]");
            expect(attempt).toThrow("__proto__");

            const freshObject: Record<string, unknown> = {};

            expect(freshObject.polluted).toBeUndefined();
            expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
            expect(Object.getPrototypeOf(freshObject)).toBe(Object.prototype);
        });

        test("Regression: parsing a dangerous attribute does not pollute Object.prototype, and the parsed object's prototype is the genuine Object.prototype", () =>
        {
            const parsed = XmlBodyParser.parse<{ root: Record<string, unknown> }>('<root __proto__="x" constructor="c" prototype="p"></root>');

            // The crafted keys live as ordinary @_-prefixed own properties, never
            // on the prototype, so the object behaves like any plain object.
            expect((Object.prototype as Record<string, unknown>).x).toBeUndefined();
            expect(Object.getPrototypeOf(parsed.root)).toBe(Object.prototype);
            expect(({} as Record<string, unknown>).x).toBeUndefined();
        });
    });

    describe("well-formedness pre-pass — strict rejection of malformed XML", () =>
    {
        // request.xml() rejects malformed XML up front via fast-xml-validator's
        // SyntaxValidator, rather than letting fast-xml-parser's lenient object
        // parser best-effort-parse it into a partial object. Every rejection
        // here carries the "Malformed XML:" prefix — distinct from the DOCTYPE
        // guard's message and from the parser's own security throws ([SECURITY],
        // "Maximum nested tags exceeded") — so the failure path stays pinned to
        // the well-formedness pre-pass and cannot pass for the wrong reason.

        test("Regression: a mismatched closing tag is rejected as malformed, not best-effort-parsed", () =>
        {
            // The lenient object parser previously yielded { a: { b: "" } } here;
            // strict validation rejects the document instead.
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("<a><b></a>");
            };

            expect(attempt).toThrow("Malformed XML:");
            expect(attempt).toThrow("closing tag");
        });

        test("Regression: an unclosed root tag is rejected as malformed", () =>
        {
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("<root>");
            };

            expect(attempt).toThrow("Malformed XML:");
            expect(attempt).toThrow("Unclosed tag");
        });

        test("Regression: an unclosed CHILD tag is rejected rather than auto-closed to a partial object", () =>
        {
            // Before the well-formedness pre-pass, fast-xml-parser's lenient
            // object parser auto-closed <a> and returned { root: { a: "" } }.
            // Strict parsing now refuses the document rather than surfacing
            // best-effort data the caller never sent.
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("<root><a></root>");
            };

            expect(attempt).toThrow("Malformed XML:");
        });

        test("Regression: an incomplete opening tag with no closing bracket is rejected as malformed", () =>
        {
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("<root");
            };

            expect(attempt).toThrow("Malformed XML:");
        });

        test("Regression: a lone opening angle bracket is rejected as malformed", () =>
        {
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("<");
            };

            expect(attempt).toThrow("Malformed XML:");
        });

        test("Regression: stray non-markup text before the root element is rejected, not silently discarded", () =>
        {
            // The lenient parser discarded the leading "garbage" and returned
            // { root: ... }; strict validation rejects the stray characters.
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("garbage<root/>");
            };

            expect(attempt).toThrow("Malformed XML:");
        });

        test("a well-formed document passes the pre-pass untouched and parses to the expected shape", () =>
        {
            // The guard must reject only malformed input — a valid document is
            // unaffected. This is the over-rejection canary for the pre-pass.
            const parsed = XmlBodyParser.parse<{ root: { id: unknown } }>("<root><id>5</id></root>");

            expect(parsed.root.id).toBe("5");
        });

        test("the DOCTYPE guard takes precedence over the well-formedness pre-pass", () =>
        {
            // A DOCTYPE-bearing body is rejected by the DOCTYPE pre-scan, which
            // runs first — so the message is the DOCTYPE one, never the generic
            // "Malformed XML:" prefix. Pins the guard ordering so a future
            // reorder that let malformed-but-DOCTYPE input report the wrong
            // reason would break here.
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("<!DOCTYPE foo><root></root>");
            };

            expect(attempt).toThrow("XML DOCTYPE declarations are not permitted");
            expect(attempt).not.toThrow("Malformed XML:");
        });
    });

    describe("locked-option regressions — strict values pinned against library default drift", () =>
    {
        test("Regression: with htmlEntities off, an HTML-only entity is left undecoded as a literal string", () =>
        {
            // &nbsp; is an HTML entity, not one of the five XML predefined ones.
            // With htmlEntities off it must NOT decode — it stays the literal
            // text "&nbsp;". Decoding it would mean the option had silently
            // flipped on.
            const parsed = XmlBodyParser.parse<{ root: { v: unknown } }>("<root><v>&nbsp;</v></root>");

            expect(parsed.root.v).toBe("&nbsp;");
        });

        test("Regression: with htmlEntities off, &copy; is also left undecoded as a literal string", () =>
        {
            const parsed = XmlBodyParser.parse<{ root: { v: unknown } }>("<root><v>&copy;</v></root>");

            expect(parsed.root.v).toBe("&copy;");
        });

        test("Regression: a value-less boolean attribute is rejected as malformed — XML attributes require values", () =>
        {
            // A bare `disabled` is an HTML-ism, not well-formed XML (every XML
            // attribute must carry a value). The well-formedness pre-pass rejects
            // it rather than silently dropping it. allowBooleanAttributes is
            // pinned off explicitly on the validator, so this stays rejected even
            // if the library default ever changes. Pinned to the validator's
            // boolean-attribute message so the rejection path is unambiguous.
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("<root disabled></root>");
            };

            expect(attempt).toThrow("Malformed XML:");
            expect(attempt).toThrow("boolean attribute");
        });

        test("Regression: a single value-less attribute among valued ones rejects the whole document", () =>
        {
            // Strict parsing does not partially accept a malformed element: one
            // bare `flag` attribute is enough to reject, even alongside valid
            // valued attributes.
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse('<root a="1" flag b="2"></root>');
            };

            expect(attempt).toThrow("Malformed XML:");
            expect(attempt).toThrow("boolean attribute");
        });
    });

    describe("strictReservedNames — observed behaviour against fast-xml-parser v5", () =>
    {
        // strictReservedNames is pinned on for posture, but in v5.8.0 it does NOT
        // reject the xml-prefixed names one might expect (<xml>, <xmlns>). These
        // tests document the REAL accepted behaviour so the suite reflects how the
        // parser actually treats such names rather than an assumed rejection.

        test("an <xml>-named element is accepted and parsed rather than rejected", () =>
        {
            const parsed = XmlBodyParser.parse<{ xml: unknown }>("<xml>v</xml>");

            expect(parsed.xml).toBe("v");
        });

        test("an <xmlns>-named element is accepted and parsed rather than rejected", () =>
        {
            const parsed = XmlBodyParser.parse<{ xmlns: unknown }>("<xmlns>v</xmlns>");

            expect(parsed.xmlns).toBe("v");
        });

        test("a namespaced element name with a colon is accepted and the prefix is preserved in the key", () =>
        {
            const parsed = XmlBodyParser.parse<Record<string, unknown>>("<foo:bar>v</foo:bar>");

            expect(parsed["foo:bar"]).toBe("v");
        });
    });

    describe("empty, whitespace-only, and text-only input", () =>
    {
        // The well-formedness pre-pass requires a root element, so a body with
        // no markup is rejected as malformed. Empty-BODY semantics proper still
        // live upstream in HttpRequestBody, which rejects a zero-length body with
        // its own "body is empty" message before XmlBodyParser is reached; these
        // cases pin the parser's own direct behaviour for such strings.

        test("Regression: an empty string is rejected as malformed — there is no root element", () =>
        {
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("");
            };

            expect(attempt).toThrow("Malformed XML:");
        });

        test("Regression: a whitespace-only string is rejected as malformed", () =>
        {
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("   ");
            };

            expect(attempt).toThrow("Malformed XML:");
        });

        test("Regression: plain text with no markup is rejected as malformed", () =>
        {
            // Previously the lenient parser returned {} for bare text; strict
            // validation rejects it — a body that is not XML in any sense is a
            // client error, not a silently-empty parse.
            const attempt = function(): unknown
            {
                return XmlBodyParser.parse("hello");
            };

            expect(attempt).toThrow("Malformed XML:");
        });
    });

    describe("well-formed documents — happy path shape", () =>
    {
        test("a typical element-and-attribute document parses to the expected nested shape", () =>
        {
            const parsed = XmlBodyParser.parse<{ order: Record<string, unknown> }>(
                '<order id="A1"><item>book</item><quantity>3</quantity></order>',
            );

            expect(parsed.order["@_id"]).toBe("A1");
            expect(parsed.order.item).toBe("book");
            // No coercion: quantity stays a string.
            expect(typeof parsed.order.quantity).toBe("string");
            expect(parsed.order.quantity).toBe("3");
        });

        test("repeated sibling elements collapse into an array preserving each raw string value", () =>
        {
            const parsed = XmlBodyParser.parse<{ list: { item: unknown[] } }>(
                "<list><item>007</item><item>1e3</item></list>",
            );

            expect(Array.isArray(parsed.list.item)).toBe(true);
            expect(parsed.list.item).toEqual(["007", "1e3"]);
        });
    });
});
