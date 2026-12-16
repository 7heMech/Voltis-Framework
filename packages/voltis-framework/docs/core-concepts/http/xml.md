# XML Requests and Responses

Voltis treats XML as a first-class body format on both sides of a request. `response.xml(...)` serialises a JS object to an XML payload — the XML counterpart to `response.json(...)` — and `request.xml<T>()` parses an incoming XML body through a **security-hardened engine** built for untrusted input.

XML support pairs naturally with [content negotiation](./content-negotiation.md): an endpoint can serve JSON to API clients and XML to a legacy integration from the same handler. But each side works perfectly well on its own, with no negotiation involved.

---

## Sending XML: `response.xml()` and `response.xmlRaw()`

There are two ways to send XML, and the split is deliberate:

- **`response.xml(object)`** serialises a JS object to XML and **escapes every value** — the safe, default path.
- **`response.xmlRaw(string)`** sends a pre-built XML **string** verbatim — the advanced escape hatch, where you own well-formedness and escaping.

Both set `Content-Type: application/xml; charset=utf-8`. Reach for `xml(object)` unless you specifically already hold XML as a string.

### Serialising an object

Pass a plain object and Voltis serialises it to XML — the same ergonomic as `response.json` over `JSON.stringify`:

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";

export class FeedControllerDefinition extends Controller
{
    public async show(context: Context): Promise<HttpResponse>
    {
        return context.response.xml({
            article: {
                "@_id": 42,
                title: "Hello, Voltis",
                body: "First & foremost, <safe>.",
            },
        });
    }
}

export const FeedController = bindController(FeedControllerDefinition);
```

This produces:

```xml
<article id="42"><title>Hello, Voltis</title><body>First &amp; foremost, &lt;safe&gt;.</body></article>
```

Two conventions shape the output:

- **Attributes use the `@_` prefix.** A key like `"@_id": 42` becomes the attribute `id="42"` on its element, rather than a child node.
- **`#text` sets element text** when an element needs both attributes and a text value: `{ note: { "@_lang": "en", "#text": "Hi" } }` → `<note lang="en">Hi</note>`.

Special characters (`<`, `&`, `>`, quotes) in both text and attribute values are **escaped automatically**, so a value can never break out of the document or inject markup. Output is compact (no indentation) — it is a wire payload, not a document for humans.

**Keys must be valid XML names.** A key is written as an element or attribute name, which cannot be escaped. A name starts with a letter or `_`, and holds only letters, digits, `-`, `.`, `_` and one `:` (`ns:user`, `xml:lang`). A key that is anything else, such as one that starts with a digit or holds a space, `<` or a quote, throws [`InvalidXmlNameError`](./response.md#invalidxmlnameerror) before the response changes, and the request is answered with a 500. Written as it stands, such a key could add markup of its own.

So when the names come from input, such as tags a visitor chose, carry them as values rather than keys:

```typescript
// Illustrative — `tags` is a Map of names a visitor typed to their values
return context.response.xml({
    tags: { tag: [...tags].map(([name, value]) => ({ "@_name": name, "#text": value })) },
});
// <tags><tag name="first name">Ada</tag></tags>
```

### Passing through pre-built XML: `response.xmlRaw()`

When you already hold an XML string — rendered from a template, produced by another system, or cached — send it with `xmlRaw()`. Voltis writes it verbatim, without re-serialising:

```typescript
const xml = `<?xml version="1.0"?><status>ok</status>`;

return context.response.xmlRaw(xml);   // sent as-is, with the XML Content-Type
```

> **`xmlRaw()` does not escape — you own safety here.** The string is written byte-for-byte: Voltis does not parse, validate, or escape it. The string must be well-formed XML, and **any user-controlled data interpolated into it must already be escaped**, or you risk malformed output and markup injection when the payload is rendered. Pass an object to `xml()` instead whenever you can — it escapes every value for you. `xmlRaw()` is the escape hatch for XML you already trust, not a place to build documents from untrusted input.

---

## Receiving XML: `request.xml<T>()`

`request.xml<T>()` reads the whole request body and parses it to an object, mirroring `request.json<T>()`:

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";

// POST body (application/xml):
//   <order id="A-1"><item>book</item><quantity>3</quantity></order>
export class OrderControllerDefinition extends Controller
{
    public async store(context: Context): Promise<HttpResponse>
    {
        const body = await context.request.xml<{
            order: { "@_id": string; item: string; quantity: string };
        }>();

        return context.response.json({
            id: body.order["@_id"],       // "A-1"
            item: body.order.item,        // "book"
            quantity: body.order.quantity, // "3"  — a string, see below
        });
    }
}

export const OrderController = bindController(OrderControllerDefinition);
```

The parsed shape follows the same conventions as the serialiser: attributes appear under the `@_` prefix, element text under `#text` when an element also has attributes, and repeated sibling elements collapse into an array.

### Values come back as strings — validate to get types

`request.xml()` returns every element and attribute value as a **raw string**, never a coerced number or boolean. `<quantity>3</quantity>` is the string `"3"`, `<id>007</id>` stays `"007"`, and a 20-digit identifier survives intact with no floating-point rounding.

This is deliberate and matches `request.json()`'s contract of handing you the data and leaving typing to you. Eager coercion is *lossy* on untrusted input (leading zeros, large integers, values like `1e3`), so Voltis never does it. Run the parsed object through the validation layer to get typed, checked values — the same `v.*` vocabulary you use everywhere else:

```typescript
// Illustrative — inside the store() action above
import { v } from "voltis/validation";

const body = await context.request.xml<{ order: { quantity: string } }>();
const { quantity } = await v.validate(
    { quantity: Number(body.order.quantity) },
    { quantity: v.number().integer().min(1) },
);
```

`v.number()` checks a value that is already a number and converts no string, so the conversion is yours to choose. `Number("3")` is `3`, and a string that is not numeric at all becomes `NaN`, which `v.number()` rejects. `Number()` also reads an empty or blank string as `0` and accepts forms such as `"0x10"` and `"1e3"`, so the checks you chain (`integer()`, `min(1)`) decide what passes. A failed check throws `ValidationException`, which the HTTP layer answers with a 422.

### The parsed document is read-only — and already trimmed

Two more properties of what `request.xml()` hands you:

- **The result is deep-frozen.** Like `request.json()`, the parsed document is an immutable read-model — a write at any depth throws rather than silently changing what another reader sees. Take `structuredClone(await request.xml())` when you need a mutable copy. See [Immutable request input](./immutable-input.md) for the full contract and why it exists.
- **Values arrive trimmed, and input transforms never run.** The parser itself trims the whitespace around every text and attribute value (`<name>  Ada  </name>` → `"Ada"`), and the kernel's [input-transform pipeline](./input-transforms.md) (`TrimStrings`, `ConvertEmptyStringsToNull`, your own transforms) deliberately does not run over XML — in XML an explicitly-present empty element is meaningful, so converting `""` to `null` would rewrite what the document says. The full reasoning lives in [XML bodies: outside the transform pipeline](./input-transforms.md#xml-bodies-outside-the-transform-pipeline).

### Content-Type guard

`request.xml()` first checks the `Content-Type` is XML-family — `application/xml`, `text/xml`, or any `+xml` structured suffix. A non-XML `Content-Type` (say `application/json`) is rejected with `UnsupportedMediaTypeException` (a negotiated `415`, code `unsupported_media_type`, with the offending type on the exception's `mediaType` property) rather than mis-parsed. The guard runs **before the body is read**, so it also precedes the body-size cap. A missing `Content-Type` is permitted and treated as XML, so `curl --data` and ad-hoc clients work.

---

## Security: parsing untrusted XML safely

XML is a notoriously dangerous format to parse — entity-expansion bombs, external-entity (XXE) file disclosure, and prototype pollution have all shipped as real CVEs across the ecosystem. `request.xml()` is built for **untrusted, public-facing input** and hardens every one of these vectors by default. There is nothing to configure — the safe posture is baked in.

| Threat | Voltis's defence |
| --- | --- |
| **DOCTYPE / DTD abuse** (the gateway to XXE and custom entities) | Any body containing a `<!DOCTYPE` declaration is **rejected outright** before parsing. DOCTYPEs are never needed in an API body, so this removes the entire class at the door. |
| **External entities (XXE)** — file disclosure / SSRF | The engine resolves **no** external entities or system identifiers; there is no file or URL access in the parse path. |
| **Entity-expansion / "billion laughs" DoS** | Entity expansion is **bounded** (count, depth, and total expanded size are all capped). The five predefined XML entities (`&lt;`, `&amp;`, …) still resolve normally. |
| **Deeply-nested-XML DoS** | Nesting depth is **capped** so a pathologically deep document is rejected rather than exhausting the stack. |
| **Prototype pollution** (`<__proto__>`, `<constructor>`, `<prototype>`) | Dangerous keys can never reach `Object.prototype` — critical keys are rejected during parsing and lesser prototype-shadowing names are neutralised into inert own-properties. |
| **Malformed XML** | The body is validated for **well-formedness** before parsing. Mismatched or unclosed tags, stray characters, and value-less attributes are rejected with a `400`, rather than best-effort-parsed into a misleading partial object. |
| **Silent value coercion** | Disabled — values are returned as raw strings, so a crafted value can never change type underneath your validation. |

Every one of these rejections surfaces as a `MalformedBodyException` (HTTP `400`) at the `request.xml()` boundary, so malicious or malformed input is always a **client error**, never an unhandled `500`:

```typescript
// Each of these is rejected with a 400 MalformedBodyException:
//   <!DOCTYPE x><root/>                      — DOCTYPE not permitted
//   <a><b></a>                               — not well-formed (mismatched tags)
//   <root><__proto__>x</__proto__></root>    — prototype-pollution attempt
//   <a>…200 levels of nesting…</a>           — exceeds the depth cap
await context.request.xml();
```

> **Strictness matches `request.json()`.** Just as `request.json()` rejects malformed JSON with a `400`, `request.xml()` rejects malformed or unsafe XML with a `400`. You never receive a half-parsed or attacker-shaped object from a body that wasn't valid, safe XML.

> **An oversized body is a `413`, not a `400`.** A body over the route's [size limit](./request-size-limits.md) is rejected by the body-size cap **before the XML parser runs**, surfacing as `PayloadTooLargeException` (`413`) — never re-labelled as a malformed-XML `400`.

---

## XML in a negotiated handler

Because `response.xml()` and `request.xml()` are ordinary response/request methods, they slot straight into [`respondTo`](./content-negotiation.md#responding-in-multiple-formats-respondto) — the `xml` branch typically just serialises an object:

```typescript
// Illustrative — assumes a loaded order and an OrderResource that shapes it
const order = OrderResource.make(loadedOrder);

return await context.respondTo({
    json: () => context.response.json({ data: order }),
    xml:  () => context.response.xml({ order }),
});
```

The order is shaped once, by a [resource](./resources.md), so both branches send the same fields: the plain object the resource's `toJson()` builds, rather than the loaded object with every column it holds.

A client sending `Accept: application/xml`, `Accept: text/xml`, or any `+xml` suffix gets the XML branch — the `xml` branch accepts both XML spellings, exactly matching `request.acceptsXml()`. An `Accept: application/json` client gets JSON; a client that accepts neither receives an automatic `406`. (Whichever spelling is negotiated, `response.xml()` emits the canonical `application/xml`.)

---

## Related

- [Content Negotiation](./content-negotiation.md) — serving XML or JSON from one endpoint, the `acceptsXml()` predicate, and `respondTo`.
- [Response](./response.md) — `response.xml()` alongside `json` / `html` / `text` and the rest of the response builder.
- [Request](./request.md) — `request.xml()` alongside `request.json()` and the typed input accessors; values come back as strings to validate.
- [Immutable request input](./immutable-input.md) — the frozen read-model contract `request.xml()` shares with the other parsed views, and the bug classes it eliminates.
- [Input transforms](./input-transforms.md#xml-bodies-outside-the-transform-pipeline) — why the transform pipeline deliberately never runs over an XML body.
- [Request size limits](./request-size-limits.md) — the body-size cap that rejects an oversized XML body with `413` before the parser runs.
- [Validation](../../validation/index.md) — the `v.*` vocabulary for turning the raw string values from `request.xml()` into typed, checked data.
