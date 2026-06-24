# Voltis Character Encoding Rules

Voltis is UTF-8 end to end. This is a framework-wide invariant, not a per-module choice — every module that crosses a boundary already follows it, and every new module must too.

## The two-layer model

There is no "UTF-8 vs UTF-16" decision to make. The two describe different layers, and you need both:

- **Every boundary is UTF-8.** The wire (HTTP request/response bodies), interchange (JSON), storage (files, and the database when it lands), cookies, and the byte conversions inside hashing/encryption. Nothing is ever stored or transmitted in any other encoding. UTF-8 is the web's universal default — the WHATWG Encoding Standard, JSON per RFC 8259, and the HTML standard all mandate it.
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
- **Do not silently normalise Unicode.** The framework never applies `String.prototype.normalize()` to user data on the wire — what a client sends is exactly what handlers and storage see. Normalisation (NFC) is a deliberate, opt-in decision for identity/security-sensitive fields, made at the application layer, never a hidden framework transform.
- **New modules that own a boundary negotiate UTF-8 explicitly.** The clearest upcoming case is the database module: the connection charset must be `utf8mb4` on MySQL (**not** `utf8`, the 3-byte alias that cannot store emoji or other astral characters) and `UTF8` / `client_encoding=UTF8` on Postgres; tables and columns default to utf8mb4. DB-bound string-length validation should use the unit the database counts — MySQL `VARCHAR(n)` counts code points under utf8mb4, which lines up with the `LengthUnit.CodePoints` default.

## Why this matters

Character-encoding bugs are silent: mojibake, truncation mid-emoji, a "max length" check that rejects valid input, a `utf8`-not-`utf8mb4` column that quietly drops the 🌍 from a saved string. They surface late, in production, against real user data. The invariant above is cheap to hold from day one and expensive to retrofit once data has been corrupted — hold the line in every new module.
