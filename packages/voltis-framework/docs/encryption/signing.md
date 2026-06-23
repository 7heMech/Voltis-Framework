# Signing — value-preserving authentication

Alongside encryption, `Lockbox` offers **signing**: a way to make a value *tamper-evident* while leaving it **readable**. Where `encrypt` hides a value (and authenticates it), `sign` keeps the value in the clear and attaches a MAC, so any change to it is detectable on verify.

```typescript
import { Lockbox } from "voltis/encryption";

const token = Lockbox.sign("locale=en-GB");
const value = Lockbox.verify(token);   // → "locale=en-GB"
```

Reach for signing whenever a reader genuinely must see the value but you still need integrity — signed cookies a frontend reads, a locale a CDN edge worker inspects, a webhook payload a partner verifies, a tamper-evident query parameter. When the value itself must stay hidden, use [`encrypt`](./lockbox.md#encrypt) instead.

> **Signing is integrity, not secrecy.** The value is recoverable by anyone who holds the token — signing proves it was not *changed*, not that it stayed *private*. Never sign something that must remain confidential; encrypt it.

---

## Synchronous, unlike encrypt / decrypt

The encrypt / decrypt surface is asynchronous because a cipher driver runs behind it. Signing is **synchronous** — it is an HKDF key derivation plus an HMAC, with no driver round-trip — so `sign`, `verify`, and `tryVerify` return values directly, **no `await`**:

```typescript
const token = Lockbox.sign("v");        // string, not Promise<string>
const value = Lockbox.verify(token);    // string, not Promise<string>
```

---

## Sign

### `Lockbox.sign(value, options?)`

Signs a `string` or `Buffer` under the default purpose and returns a readable, tamper-evident token (a string). An empty value is legitimate and round-trips.

```typescript
const token = Lockbox.sign("feature:beta=on");
```

`options.aad` (optional) binds caller-provided Additional Authenticated Data into the MAC, exactly as it does for `encrypt`. The same bytes must be supplied at verify, or verification fails. See [AAD](./aad.md).

---

## Verify

### `Lockbox.verify(token, options?)`

Parses the token, looks up the signing key by its embedded `kid`, recomputes the MAC, and returns the original value as a UTF-8 `string`. Throws on every failure path — a malformed token raises `InvalidSignedTokenError`; a value, purpose, or AAD that no longer matches the MAC raises `InvalidSignatureError`. See [Errors](./errors.md).

```typescript
const value = Lockbox.verify(token, { aad: `user:${userId}` });
```

### `Lockbox.tryVerify(token, options?)`

The `Result`-returning variant for callers where a failed verify is a normal outcome — a signed cookie that no longer authenticates, a stale token, attacker-supplied garbage. Only `EncryptionError` subclasses fold into `Result.error`; anything else still throws.

```typescript
import { Lockbox, InvalidSignatureError } from "voltis/encryption";

const result = Lockbox.tryVerify(token);

if (result.ok)
{
    return result.value;
}

if (result.error instanceof InvalidSignatureError)
{
    // The value or its signature was altered — treat as absent, don't trust it.
    return null;
}

throw result.error;
```

This is exactly how signed cookies are read: `request.signedCookie(name)` runs `tryVerify` and collapses any failure to `undefined`.

---

## Purpose and AAD binding

The chainable selectors work on the signing surface just as they do on encrypt / decrypt. `forPurpose(...)` derives an independent signing key; `options.aad` binds extra context into the MAC:

```typescript
// Bind a signed value to a specific cookie name and purpose.
const token = Lockbox.forPurpose("cookie").sign("on", { aad: "feature-flag" });

// Verify under the same purpose and AAD — anything else fails.
const value = Lockbox.forPurpose("cookie").tryVerify(token, { aad: "feature-flag" });
```

A token signed under one purpose does not verify under another, and a token signed with one AAD does not verify with a different one — the purpose drives key derivation and both are bound into the MAC. This is what stops a signed value being lifted from one context and replayed in another.

---

## Signing keys are separate from encryption keys

Signing and encryption derive **independent** keys, even under the *same* purpose. `Lockbox.forPurpose("cookie").sign(...)` and `Lockbox.forPurpose("cookie").encrypt(...)` never share key material — each primitive derives from `APP_KEY` under its own HKDF namespace (`voltis.signing:*` vs `voltis.encryption:*`), so one secret is never used as both a cipher key and a MAC key. This key-separation guarantee is what makes it safe for the cookie subsystem to encrypt some cookies and sign others under a single `voltis.http.cookie` purpose.

---

## Key rotation

A signed token embeds the fingerprint (`kid`) of the key that produced it, so signing participates in the same rotation story as encryption: rotate `APP_KEY`, keep the old key in `APP_PREVIOUS_KEYS`, and tokens signed under the previous key keep verifying. A token signed under a key that has been rotated all the way out raises `KeyNotFoundError` (an `EncryptionError`), so `tryVerify` treats it as a normal "cannot verify" outcome. See [Key rotation](./key-rotation.md).

---

## Reading a signed value on the client

Because the value stays readable, a client can recover it without the server. The token is `vs1.<kid>.<base64url(value)>.<base64url(mac)>`, so the value is the third dot-separated segment, base64url-decoded:

```javascript
// Browser / edge worker — recover the value from a signed cookie. The client
// CANNOT forge a new token (it has no key), but it can read this one.
const value = atob(token.split(".")[2].replace(/-/g, "+").replace(/_/g, "/"));
```

The MAC means the client cannot mint a *different* valid token — only the server, holding the key, can produce one that verifies.

The full byte layout, and how it stays distinct from an encrypted envelope, is in [Wire format → Signed tokens](./wire-format.md#signed-tokens).

---

## When to sign vs encrypt

| | `sign` | `encrypt` |
| --- | --- | --- |
| Value on the wire | **readable** | hidden (ciphertext) |
| Tamper-evident | yes (MAC) | yes (AEAD tag) |
| Async | no (synchronous) | yes (`await`) |
| Read with | `verify` / `tryVerify` | `decrypt` / `tryDecrypt` |
| Reach for it when | a reader must see the value | the value must stay secret |

A signed token and an encrypted envelope are structurally distinct, so they are never confused: `tryDecrypt` rejects a signed token and `tryVerify` rejects an encrypted one.

---

## Related

- [The Lockbox facade](./lockbox.md) — the `encrypt` / `decrypt` surface signing sits beside.
- [Additional Authenticated Data (AAD)](./aad.md) — the `options.aad` binding, shared with encryption.
- [Per-purpose keys](./purposes.md) — `forPurpose(...)` derives an independent signing key.
- [Key rotation](./key-rotation.md) — how a signed token survives an `APP_KEY` rotation, and what happens when the key is gone.
- [Errors](./errors.md) — `InvalidSignedTokenError` and `InvalidSignatureError`, and the `tryVerify` family-catch.
- [Wire format → Signed tokens](./wire-format.md#signed-tokens) — the exact `vs1.<kid>.<value>.<mac>` layout.
- [HTTP → Cookies](../core-concepts/http/cookies.md) — signed cookies, the first consumer of this primitive.
