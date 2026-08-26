# Voltis Character Encoding Rules

Voltis is UTF-8 end to end. This is a framework-wide invariant, not a per-module choice — every module that crosses a boundary already follows it, and every new module must too.

## The two-layer model

There is no "UTF-8 vs UTF-16" decision to make. The two describe different layers, and you need both:

- **Every boundary is UTF-8.** The wire (HTTP request/response bodies), interchange (JSON), storage (files and the database), cookies, and the byte conversions inside hashing/encryption. Nothing is ever stored or transmitted in any other encoding. UTF-8 is the web's universal default — the WHATWG Encoding Standard, JSON per RFC 8259, and the HTML standard all mandate it.
- **In memory, strings are UTF-16.** Every JavaScript/TypeScript string on Bun/V8/JSC is a sequence of UTF-16 code units. This is unavoidable, not a choice. Stay aware of it; do not fight it.

So framework code only ever has two jobs: **convert correctly at the edge** (bytes ↔ string, always UTF-8) and **never confuse the length measures**.

## Rules

- **Convert bytes with `TextDecoder` / `TextEncoder`.** They are UTF-8 only by spec — prefer them over manual conversions. When using `Buffer`, pass an explicit `"utf8"`. Never rely on a platform default encoding.
- **Decoding untrusted inbound bytes uses a *fatal* decoder.** Request-body text/JSON/XML decoding (`HttpRequestBody`) uses `new TextDecoder("utf-8", { fatal: true })`, so a body that is not well-formed UTF-8 is rejected as `MalformedBodyException` (400) rather than silently repaired with `U+FFFD`. Any future site that decodes untrusted bytes to text should do the same — fail loud, never corrupt. (Decoding an *already-authenticated* internal payload — e.g. decrypted ciphertext — is a different trust context and need not be fatal.)
- **File I/O always passes an explicit `"utf-8"`** (`readFile` / `writeFile` and friends). Bun's `Bun.file().text()` / `.json()` are UTF-8 already.
- **Text responses must declare `; charset=utf-8`.** `HttpResponse` does this via a single `CHARSET` constant appended to every text-based media type — follow that pattern; never emit a text `Content-Type` without a charset.
- **`.length` is UTF-16 code units — not characters, not bytes.** `"🙂".length === 2`. Never use it as a character count or a byte budget.
  - For **validation** length limits, use the `LengthUnit` units (`CodePoints` is the default; also `Graphemes`, `Bytes`, `CodeUnits`) — never raw `.length`.
  - For **size budgets** (body caps, cookie/header sizes, payload limits), measure UTF-8 **bytes** (`Buffer.byteLength(value, "utf8")`, or a `Uint8Array`'s `.byteLength`), never `.length`.
- **Smart normalisation — deliberate and transparent, never silent or surprising.** The framework *may* normalise user data (Unicode NFC, trimming, empty-string→null, identifier case-folding, and the like) when the transform earns its place — for **data safety, security, or to spare users a manual step that would be cumbersome to repeat everywhere**. What stays out of bounds is normalisation that is *hidden and surprising*: a transform the user cannot see or predict that quietly hands handlers or storage something materially different from what was sent. The test is **justification plus transparency, not abstinence** — a documented, predictable normalisation that pays its way is welcome; an undocumented one that trips people up is a bug. Where a normalisation could reasonably be unwanted, expose an option to control or opt out of it — but add that option only when strictly necessary, never for its own sake. Keep this separate from **corruption** (truncation mid-emoji, mojibake, `U+FFFD` repair) and from **repairing invalid input**: malformed inbound bytes still fail loud via the fatal decoder above — they are never quietly "normalised" into validity.
- **New modules that own a boundary negotiate UTF-8 explicitly.** The Database module is the shipped example: every Postgres session pins `client_encoding=UTF8` at establishment — via the startup `options` parameter, because pg's pure-JS path does not send it in the startup packet — so the negotiation is explicit, never left to a server or locale default. When MySQL lands, its connection charset must be `utf8mb4` (**not** `utf8`, the 3-byte alias that cannot store emoji or other astral characters), with tables and columns defaulting to utf8mb4. DB-bound string-length validation should use the unit the database counts — MySQL `VARCHAR(n)` counts code points under utf8mb4, which lines up with the `LengthUnit.CodePoints` default.

## Why this matters

Character-encoding bugs are silent: mojibake, truncation mid-emoji, a "max length" check that rejects valid input, a `utf8`-not-`utf8mb4` column that quietly drops the 🌍 from a saved string. They surface late, in production, against real user data. The invariant above is cheap to hold from day one and expensive to retrofit once data has been corrupted — hold the line in every new module.
