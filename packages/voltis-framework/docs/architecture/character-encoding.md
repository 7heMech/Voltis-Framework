# Character Encoding

Voltis is **UTF-8 end to end**, and you don't configure it. Request bodies are decoded as UTF-8, responses are sent as UTF-8 with the charset declared, and files, cookies, hashing, and encryption all convert through UTF-8. Send an emoji, an accented name, or CJK text through a Voltis app and it round-trips unchanged.

This page explains what that gives you for free, and the one place encoding is genuinely your decision: counting string length.

## What the framework guarantees

- **Request bodies are read as strict UTF-8.** `request.json()`, `request.text()`, and `request.xml()` decode the incoming bytes as UTF-8 and **reject** a body that is not well-formed UTF-8 with a `400 Bad Request` (`MalformedBodyException`) — malformed input is a client error, never silently repaired with `U+FFFD` replacement characters. A leading UTF-8 byte-order mark (BOM) is valid and is consumed. (Form data — both multipart and URL-encoded — is exempt: it is decoded by the runtime's form parser rather than this strict path, and multipart parts may legitimately be non-UTF-8 binary such as file uploads.) If you genuinely need a non-UTF-8 body, the raw bytes are always available — see [Reading a non-UTF-8 body](#reading-a-non-utf-8-body).
- **Route parameters are URL-decoded as UTF-8.** Path segments the router captures (`:id`, `*`, `**`) are percent-decoded before they reach `context.request.params`, so handlers see the logical value (`"José"`, not `"Jos%C3%A9"`). A value that is not valid percent-encoded UTF-8 is **rejected** with a `400 Bad Request` (`MalformedRouteParameterException`) — the same fail-loud posture as request bodies, never a silently-repaired `U+FFFD`. Encoded path separators (`%2F`/`%5C`) and control characters are likewise rejected (`UnsafeRouteParameterException`), closing the path-traversal / NUL-injection vectors at the boundary. See [Routing — Parameter Values Are URL-Decoded](../core-concepts/routing.md#parameter-values-are-url-decoded).
- **Responses declare UTF-8.** Every text response sets its charset automatically — `response.json(...)` sends `Content-Type: application/json; charset=utf-8`, and the same for HTML, plain text, and XML. You never add the charset yourself.
- **Storage and crypto are UTF-8.** File reads/writes, log output, cookie values, and the hashing/encryption modules all convert strings to bytes as UTF-8.
- **No hidden normalisation.** Voltis never rewrites your text. If a client sends a decomposed `é` (`e` + a combining accent), your handler and your database see exactly those code points — Voltis does not silently fold it to a precomposed `é`. See [the note on normalisation](#a-note-on-normalisation) below.

There is no encoding config and no per-route charset to set. Correct Unicode handling is the default.

## Reading a non-UTF-8 body

Strict decoding applies only to the **text** accessors — `request.json()`, `request.text()`, and `request.xml()`. If you genuinely need to accept a non-UTF-8 payload — a Latin-1 body from a legacy client, raw binary — read the **raw bytes** instead and decode them yourself:

```ts
// Bytes arrive untouched: no UTF-8 validation, no replacement characters.
const raw = await request.bytes();                  // Uint8Array
const text = new TextDecoder("iso-8859-1").decode(raw);
```

`request.bytes()` and `request.arrayBuffer()` never run the strict decoder, so the escape hatch is always open — the safe UTF-8 default never blocks a deliberate byte-level use case. (Form data bypasses the strict decode too: the runtime's form parser reads it directly, so multipart file parts arrive as raw binary.)

## Strings in memory are UTF-16 — so `.length` can surprise you

JavaScript strings are sequences of UTF-16 code units. That's invisible most of the time, but it leaks through `.length`:

```ts
"🌍".length;   // 2  — one emoji, but two UTF-16 code units
"café".length; // 4 if é is precomposed, 5 if it's "e" + a combining accent
```

`.length` is **not** a character count and **not** a byte count. This matters the moment you put a limit on text — a username, a bio, a post.

## Counting length: name the unit with `LengthUnit`

When you validate string length, Voltis lets you say *what you're counting*. The default is Unicode **code points** — what a user means by "characters", and what a `utf8mb4` database column counts. Under code points one emoji is one character, so a four-emoji string is length four, not the eight that raw `.length` would report:

```ts
import { LengthUnit, v } from "voltis/validation";

// Default — code points: one emoji counts as 1, so four emoji are length 4.
v.string().max(280);

// User-perceived characters: a ZWJ family emoji counts as 1, an accent as 1.
v.string().max(280, { lengthUnit: LengthUnit.Graphemes });

// A storage / transport budget — UTF-8 bytes (one emoji is ~4).
v.string().max(64_000, { lengthUnit: LengthUnit.Bytes });
```

Reach for `LengthUnit.Bytes` when the limit is really about storage or payload size, and `LengthUnit.Graphemes` when you want "what the user sees on screen". The rule of thumb: never budget against raw `.length` — name the unit you mean. The full table is in the [validation rules reference](../validation/rules.md#length).

## A note on normalisation

Two strings can look identical but differ in bytes — `é` as one precomposed code point versus `e` followed by a combining accent. Voltis deliberately does **not** normalise for you, because normalisation is lossy and the right form depends on your use case.

For most fields this never matters. It does matter for **identity and security-sensitive values** — usernames, lookup keys, anything you compare or deduplicate — where two visually identical inputs should be treated as equal. There, normalise explicitly at your application boundary before comparing or storing:

```ts
const canonicalUsername = rawUsername.normalize("NFC");
```

Keeping this at the application layer, out of the framework, means it never surprises you by silently changing stored data.

---

## Related

- [Validation — Rules reference (length)](../validation/rules.md#length) — the four `LengthUnit` units in full, with the counting semantics of each.
- [HTTP — Request](../core-concepts/http/request.md) — `request.json()` / `request.text()` body reads that decode incoming UTF-8.
- [HTTP — Response](../core-concepts/http/response.md) — the JSON / HTML / text / XML builders that stamp `charset=utf-8`.
- [HTTP — Request size limits](../core-concepts/http/request-size-limits.md) — byte-budget caps, where UTF-8 byte length (not `.length`) is the unit that matters.
