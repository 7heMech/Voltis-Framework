# Cookies

Voltis ships a first-class, secure-by-default cookie subsystem. Cookies are **encrypted and authenticated by default**, written off `context.response`, and read back off `context.request` — the encryption, the secure attributes, and the `Set-Cookie` serialisation are all handled for you.

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";

export class CartControllerDefinition extends Controller
{
    // Set a cookie — encrypted, HttpOnly, SameSite=Lax, Path=/ by default.
    public async store(context: Context): Promise<HttpResponse>
    {
        return context.response.cookie("cart", "cart-42").json({ ok: true });
    }

    // Read it back — transparently decrypted; undefined when absent or tampered.
    public async show(context: Context): Promise<HttpResponse>
    {
        const cartId = await context.request.cookie("cart");

        return context.response.json({ cartId: cartId ?? null });
    }
}

export const CartController = bindController(CartControllerDefinition);
```

The value you set is what you read back. On the wire it is an encrypted, tamper-evident token; in your handler it is the plain string you wrote. Nothing else changes about how you work with the request and response.

---

## At a glance

- **Encrypted by default.** Every cookie is AES-256-GCM encrypted and authenticated unless its name is in the plaintext exception list, or you explicitly choose another mode. Reading is transparent — `request.cookie(name)` returns the decrypted value.
- **Three protection modes.** `encrypted` (hidden + tamper-evident, the default), `signed` (readable by the client but tamper-evident), and `plain` (verbatim). Pick per cookie with `Cookie.create(...).signed()` / `.plain()` / `.encrypted()`.
- **Secure attributes for free.** `HttpOnly` on, `SameSite=Lax`, `Path=/`, and `Secure` in production are applied to every cookie that does not set them otherwise.
- **A failed read is absent, never an error.** A cookie whose decryption or signature check fails reads as `undefined` — key rotation and attacker-supplied garbage never throw or 500 the request.
- **Bound to its name.** The cookie name is bound into the authentication tag, so a value lifted from one cookie and replayed under another name fails to verify.
- **Deletion that actually deletes.** `response.expireCookie(name, { domain, path })` emits the attribute-matched expiry the browser needs.

---

## Reading cookies

Cookie reads live on `context.request`. Because decryption is asynchronous, the value accessors return a `Promise` — `await` them.

### `request.cookie(name)`

The unified read. Returns the decrypted value as a `string`, or `undefined` when the cookie is absent, fails to decrypt, or fails authentication. Names in the [plaintext exception list](#the-exception-list) are returned verbatim.

```typescript
const cartId = await context.request.cookie("cart");

if (cartId === undefined)
{
    // Absent, expired, tampered, or encrypted under a rotated-out key —
    // all collapse to "not present". Re-issue rather than trusting it.
}
```

`undefined` is the single "you cannot use this cookie" signal — you never have to distinguish *why* the value is unavailable at the call site, which is what keeps key rotation and hostile input from logging users out or surfacing a 500.

### `request.signedCookie(name)`

Reads a [signed](#signed-cookies) cookie — one whose value is readable by the client but carries a MAC. Returns the verified value, or `undefined` when absent or tampered. Signed cookies are read through this accessor specifically; `request.cookie(name)` handles the encrypted and plaintext cases.

```typescript
const locale = await context.request.signedCookie("locale");
```

### Inspecting without decrypting

These synchronous accessors read the parsed request header without touching crypto — useful for presence checks and for the browser's per-domain budget (roughly 50 cookies / 4 KB):

| Accessor | Returns | Notes |
| --- | --- | --- |
| `request.hasCookie(name)` | `boolean` | Whether the request carried a cookie of that name |
| `request.cookieNames()` | `readonly string[]` | The names present on the request |
| `request.cookieCount()` | `number` | How many cookies the client sent |
| `request.cookieBytes()` | `number` | Total byte length of the inbound `Cookie` header |

```typescript
if (context.request.cookieCount() > 40)
{
    log().channel("HTTP").warn("Client is approaching the per-domain cookie budget.");
}
```

---

## Setting cookies

Cookie writes live on `context.response`. They are queued during the request and flushed onto the response as `Set-Cookie` headers when the response is finalised — so you can set a cookie from anywhere in the request lifecycle.

### `response.cookie(name, value)`

The everyday form. Queues a cookie under the default (`Auto`) protection — encrypted unless its name is excepted — with the secure default attributes. Returns `this`, so it chains with the body helpers:

```typescript
return context.response.cookie("cart", cartId).json({ ok: true });
```

### `response.cookie(cookie)`

Pass a built [`Cookie`](#the-cookie-builder) when you need explicit attributes or a non-default protection mode:

```typescript
import { Cookie } from "voltis/http";

context.response.cookie(
    Cookie.create("remember", token).maxAge(2_592_000).sameSite("Strict")
);
```

### `response.expireCookie(name, options?)`

Deletes a cookie by re-setting it expired (`Max-Age=0`). Deletion is attribute-sensitive: the browser only removes a cookie when the `Domain` and `Path` match what it was set with, so pass the same scope:

```typescript
context.response.expireCookie("cart");                          // host-only, Path=/
context.response.expireCookie("cart", { domain: ".example.com", path: "/app" });
```

**Prefixed names are handled for you.** A `__Host-` / `__Secure-` cookie can only be deleted by a `Set-Cookie` that itself satisfies the prefix rules — the browser rejects (and so ignores) a non-compliant one, silently leaving the cookie in place. So `expireCookie` forces `Secure` for both prefixes, and `Path=/` with no `Domain` for `__Host-`:

```typescript
context.response.expireCookie("__Host-cart");   // → Secure; Path=/; Max-Age=0 (no Domain)
context.response.expireCookie("__Secure-cart"); // → Secure; Max-Age=0
```

A `__Host-` cookie's scope is fixed (`Path=/`, host-only), so the `path` / `domain` options are ignored for those names. This also means expiring a prefixed cookie works in development without tripping the prefix validation, even though `secure: "auto"` is off there.

---

## The `Cookie` builder

`Cookie` is an immutable value object with a fluent builder — the thing the serialiser turns into a `Set-Cookie` header. Construction starts at `Cookie.create(name, value)`; every method returns a **new** instance, so a cookie is safe to share and extend.

```typescript
import { Cookie } from "voltis/http";

const cookie = Cookie.create("theme", "dark")
    .plain()                 // readable by client JS, no protection
    .maxAge(31_536_000)      // one year
    .sameSite("Lax");

context.response.cookie(cookie);
```

The name must be a valid cookie token — `Cookie.create` throws `InvalidCookieNameError` for an empty name or one containing control characters, whitespace, or separators (`; = ,` and friends). Only the name is validated; the value is stored verbatim.

### Attribute builders

| Method | Effect | Default when unset |
| --- | --- | --- |
| `.value(...)` | n/a — value is set at `create(...)` | — |
| `.domain(d)` | Scope to a domain and its subdomains | host-only, or `defaults.domain` when configured |
| `.hostOnly()` | Keep the cookie to the host that set it, even when `defaults.domain` is configured | — |
| `.path(p)` | Scope to a URL path | `/` |
| `.maxAge(seconds)` | Lifetime in seconds (`Max-Age`); `0` expires immediately | session cookie |
| `.expires(instant)` | Absolute expiry from a DateTime `Instant` (`Expires`) | session cookie |
| `.secure(on = true)` | Send only over HTTPS | `Secure` in production |
| `.httpOnly(on = true)` | Keep off `document.cookie` | on |
| `.sameSite("Lax" \| "Strict" \| "None")` | Cross-site send policy | `Lax` |
| `.partitioned(on = true)` | CHIPS — partition by top-level site (requires `Secure`) | off |

`.maxAge(...)` rejects a negative, fractional, or non-finite value with `InvalidCookieAttributesError`. Prefer `Max-Age` over `Expires` for new code (browsers favour it when both are present); both are accepted.

### Protection-mode builders

| Method | Mode | Read with |
| --- | --- | --- |
| *(none — the default)* | `Auto` — encrypted unless excepted | `request.cookie(name)` |
| `.encrypted()` | Encrypt, whatever the policy would choose — but an excepted name, or any cookie while `encrypt` is off, is still written plain (with a warning) | `request.cookie(name)` |
| `.signed()` | Readable by the client + tamper-evident | `request.signedCookie(name)` |
| `.plain()` | Verbatim, no protection | `request.cookie(name)`, when its name is in the [exception list](#the-exception-list) |

---

## Protection modes

### Encrypted (the default)

An `Auto` cookie whose name is not excepted is AES-256-GCM encrypted and authenticated. The value is hidden from the client, and any tampering makes it read back as `undefined`. This is what you want for anything sensitive — session identifiers, server-side state, opaque references.

The cookie **name is bound into the authentication tag** as Additional Authenticated Data. A value copied from cookie `a` and replayed under cookie `b` therefore fails to authenticate and reads as absent — ciphertext cannot be shuffled between cookie names.

### Signed cookies

A signed cookie's value stays **readable by the client** but carries a MAC, so the server detects any change. Reach for it when a frontend framework, a JS snippet, or a CDN edge worker genuinely must read the value, yet you still need tamper-evidence — feature flags, a locale, a colour theme.

```typescript
import { Cookie } from "voltis/http";

// Write — readable, tamper-evident.
context.response.cookie(Cookie.create("locale", "en-GB").signed());

// Read — verified; undefined if the value or its MAC was altered.
const locale = await context.request.signedCookie("locale");
```

Signing is value-preserving authentication built on the Encryption module — see [Encryption → Signing](../../encryption/signing.md) for the primitive, its wire format, and how it survives key rotation.

### Plain cookies

A `.plain()` cookie is written verbatim, with no protection. Use it only for values that must be plaintext by contract and carry no integrity requirement, such as one a script in the page reads, which also needs `.httpOnly(false)`. The server reads a plain cookie's value back only when its name is in the exception list: for any other name `request.cookie(name)` expects a value it encrypted, and returns `undefined`.

### The exception list

Encryption is on by default, but a cookie that something other than your server writes arrives as plain text, and the server can read it only when told not to decrypt it: a visitor's consent choice that a script in the page keeps in `document.cookie`, say. List those names under `http.cookies.except`; they are written verbatim and `request.cookie(name)` returns them as-is.

**The exception list is authoritative.** An excepted name is always written plain, because the inbound read (`request.cookie`) sees only the name and returns excepted cookies verbatim — it cannot know a write-side `.encrypted()` / `.signed()` was applied. So an explicit `.encrypted()` or `.signed()` on an excepted name is **ignored**: the cookie is written plain and a warning is logged, keeping the write and read paths symmetric rather than shipping a protected value the reader would hand back unread. To genuinely protect such a value, remove the name from `except`; to keep it plaintext, drop the explicit mode (or use `.plain()`, which is honoured without a warning).

---

## Secure by default

Cookies are configured to be safe out of the box. Unless a cookie sets the attribute itself, the policy applies:

| Attribute | Default | Why |
| --- | --- | --- |
| `HttpOnly` | on | Keeps the cookie off `document.cookie`, out of reach of XSS |
| `Secure` | on in production | Sends only over HTTPS once the app environment is `production` |
| `SameSite` | `Lax` | A CSRF-hardening floor that does not break ordinary top-level navigation |
| `Path` | `/` | Scoped to the whole app unless narrowed |

`SameSite=None` requires `Secure`; the framework rejects a cookie that asks for `None` without it (`InvalidCookieAttributesError`) rather than emitting a combination browsers silently drop.

### Name prefixes

Cookies whose names use the browser-enforced security prefixes are validated against the prefix contract at flush time:

- **`__Secure-`** requires `Secure`.
- **`__Host-`** requires `Secure`, `Path=/`, and **no** `Domain`.

A cookie that violates its prefix is rejected with `InvalidCookiePrefixError` rather than written in a form the browser would refuse.

The blanket `defaults.domain` / `defaults.path` are **not** applied to a `__Host-` cookie — the prefix forbids a `Domain` and pins `Path=/`, so inheriting a default there would only break the cookie. The default is dropped (with a warning on the `HTTP` channel) so a configured default never makes your `__Host-` cookies fail. An *explicit* `.domain(...)` or non-`/` `.path(...)` set on a `__Host-` cookie is still a deliberate contradiction and is rejected with `InvalidCookiePrefixError`. (`__Secure-` permits a `Domain`, so defaults apply to it normally.)

### Size guard

A cookie that serialises beyond the per-cookie byte budget (`http.cookies.maxBytes`, default 4096 — the threshold browsers cap at) is caught early. Encryption inflates the payload, so a value that is comfortable in plaintext can blow the limit once encrypted. The default posture is `throw` (fail loud); set `onOversize: "warn"` to log and emit anyway and let the browser decide.

---

## Configuration

The cookie subsystem reads `http.cookies` from `config/http.ts`. The block is **optional** — omit it entirely and the secure defaults above apply. It nests under the already-required `config/http.ts`, so cookie support adds no new required config file.

```typescript
import type { HttpConfigShape } from "voltis/http";

export const httpConfig: HttpConfigShape = {
    maxBodySize: 16_777_216,

    cookies: {
        // Encrypt every Auto cookie. Names in `except` always stay plaintext and
        // win over a per-cookie mode: an explicit .encrypted() / .signed() on an
        // excepted name is ignored (written plain + a warning). Elsewhere the per-
        // cookie .encrypted() / .signed() / .plain() selects the mode. With
        // `encrypt: false` every cookie is written plain, those included.
        encrypt: true,

        // Cookie names that are never encrypted, for a cookie something other
        // than your server writes and the server reads — e.g. a consent
        // choice a script in the page keeps in document.cookie.
        except: ["consent"],

        // Secure-by-default attributes for any cookie that doesn't set them.
        // Per-cookie builder calls (e.g. .sameSite("Strict")) win over these.
        defaults: {
            httpOnly: true,
            secure: "auto",      // Secure only when app.environment === "production"
            sameSite: "Lax",     // "Lax" | "Strict" | "None"  (None requires Secure)
            path: "/",
            partitioned: false,  // CHIPS — requires Secure
        },

        // Per-cookie byte budget (name + value + attributes).
        maxBytes: 4096,
        onOversize: "throw",     // "throw" (fail loud) | "warn" (log and send anyway)
    },
};
```

`secure: "auto"` resolves to `Secure` only when `app.environment` is `production`, so local HTTP development is not blocked while production gets HTTPS-only cookies automatically.

---

## How it works

- **Queued, then flushed.** Setting a cookie queues it on the response; the framework encrypts/signs the queue and writes one `Set-Cookie` header per cookie when the response is finalised — never a comma-joined header. This is a kernel concern, not a middleware you register, so it always runs and cannot be accidentally bypassed.
- **Last-write-wins.** Queue the same cookie name (and path/domain) twice and the later call wins — you never emit two conflicting `Set-Cookie` headers for one cookie identity. Two cookies sharing a name but differing in path or domain are distinct and both survive.
- **Errored requests emit none of the cookies your code queued.** If a handler queues cookies and then throws, the queue is discarded along with the rest of the half-built response — an errored request does not leak the cookies its handler had started to set. (An exception handler may still set one while rendering the error.) The session's own cookie is the exception: the framework saves the session and queues its cookie after the error is rendered, so a session that was stored still reaches the browser.
- **A response that sets a cookie is never shared.** Whatever `Cache-Control` it carried, it leaves as a private response, with every CDN-only cache header removed — see [Caching](./caching.md#a-response-for-one-visitor-is-never-shared).
- **Failed reads are absent.** A decrypt or signature failure on the way in resolves to `undefined`; bad input never throws out of a cookie read.

---

## The session's cookie

The [session](../../session/index.md) keeps its ID in a cookie of its own, `user_session` in the shipped `config/session.ts`. It goes through the same jar, with stricter rules:

- **It is always encrypted.** It is built with `.encrypted()`, and the boot fails in any configuration that would send it plain: `encrypt: false`, its name in `except`, or an app with no cookie jar.
- **It sets every attribute itself,** from `config/session.ts`, and never takes the jar's `defaults`: it is always `HttpOnly`, it is host-only through `.hostOnly()` unless the session's own `domain` names one, and its `SameSite` is `lax` or `strict`. A jar-wide `defaults.domain` can never widen it to your subdomains.
- **It never outlives its session,** and a response that carries it leaves as `private, no-store`.

Do not set, read or expire it with `response.cookie()` or `request.cookie()`: the session owns it. [Sessions — Security](../../session/security.md#the-cookie) covers its attributes, and why a `__Host-` name suits production.

---

## Storing structured data

Cookie values are strings. To store an object, serialise it yourself — the encryption and the round-trip are handled, you only add `JSON.stringify` / `JSON.parse`:

```typescript
// Write — the JSON string is encrypted like any other value.
context.response.cookie("prefs", JSON.stringify({ theme: "dark", density: "compact" }));

// Read — decrypt, then parse. Treat a missing/invalid cookie as "no prefs".
const raw = await context.request.cookie("prefs");
const prefs = raw === undefined ? null : JSON.parse(raw) as { theme: string; density: string };
```

Only parse after the read returns — a value that failed decryption or authentication is already `undefined`, so you never parse untrusted bytes.

---

## Related

- [Response](./response.md) — the response builder `response.cookie(...)` chains onto.
- [Request](./request.md) — the read side; cookie accessors sit alongside the query / body / header accessors.
- [Encryption → Signing](../../encryption/signing.md) — the value-preserving MAC primitive behind signed cookies, its wire format, and key-rotation behaviour.
- [The Lockbox facade](../../encryption/lockbox.md) — the `encrypt` / `decrypt` surface behind encrypted cookies.
- [Additional Authenticated Data (AAD)](../../encryption/aad.md) — the binding mechanism that ties an encrypted cookie to its name.
- [Key rotation](../../encryption/key-rotation.md) — why a cookie encrypted under a rotated-out key reads as absent rather than failing.
- [Request size limits](./request-size-limits.md) — the sibling byte-budget guard for request bodies, and the `ByteSize` helper.
- [Security response headers](./security-headers.md) — the other secure-by-default block in the same `config/http.ts`: hardening headers stamped on every response.
- [Sessions — Security](../../session/security.md#the-cookie) — the session's own cookie, which the boot keeps encrypted and whose attributes it sets itself.
- [Caching](./caching.md#a-response-for-one-visitor-is-never-shared) — why a response that sets a cookie is never stored by a shared cache.
