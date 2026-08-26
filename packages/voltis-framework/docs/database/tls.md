# TLS

Database TLS is configured in libpq's `sslmode` vocabulary — the same words `psql` and every Postgres tool use — on a connection entry or per side. The modes form a ladder: encrypt, then verify the server's certificate, then verify its identity. Production guidance in one line: **`verify-full`, with the CA that signed your server's certificate**.

---

## Declaring TLS

```typescript
// Illustrative — config/database.ts fragments
ssl: false,                                                    // plaintext (local dev)

ssl: { mode: 'require' },                                      // encrypt, no verification

ssl: { mode: 'verify-full', ca: { path: '/etc/ssl/db-ca.pem' } },   // encrypt + verify chain + hostname
```

`false` is the dev shorthand for `{ mode: 'disable' }` — both mean plaintext. The block goes on the entry, or inside a `read` / `write` side; a side's block **replaces** the entry's whole block (no deep merge) — see [Per-side credentials and TLS](./read-write-splitting.md#per-side-credentials-and-tls).

---

## The modes

| Mode | Encrypted | Chain verified | Hostname verified |
|---|---|---|---|
| `'disable'` (or `ssl: false`) | — | — | — |
| `'require'` | yes | no — **unless a `ca` is set** | no |
| `'verify-ca'` | yes | yes | no |
| `'verify-full'` | yes | yes | yes |

What each step actually buys:

- **`require`** defeats *passive* snooping only. The client encrypts to whoever answers — an active man-in-the-middle can present any certificate and read everything. Treat it as a transitional mode, not a destination. One upgrade matches libpq exactly: **a `ca` configured under `require` turns chain verification on** (verify-ca semantics), the same behaviour libpq documents for `sslmode=require` with a root CA file — so a ported setup keeps verifying, and a configured trust anchor is never a silent no-op.
- **`verify-ca`** proves the server's certificate chains to a CA you trust, but not that you reached the *right* server — any certificate from that CA passes. Its legitimate niche: certificates whose names don't match how you dial (common with IP-only internal setups).
- **`verify-full`** proves both — the chain *and* that the certificate names the host you dialled. This is the mode that defeats an active attacker, and the one to deploy.

---

## Certificate material

`ca`, `cert`, and `key` each take **exactly one** of two forms — never sniffed from the content:

```typescript
ca: { path: '/etc/ssl/rds-ca.pem' }                    // a file path…
ca: { pem: '-----BEGIN CERTIFICATE-----\n…' }          // …or the PEM text itself
```

Cloud providers hand out inline PEM (put it in an env var, wire it through `env()`); ops teams hand out paths. Supplying both, neither-with-an-empty-value, or an empty/unreadable file each fails loudly with its own error naming the key path or file — never a silent fallback to unverified.

Two properties worth knowing:

- **A missing `ca` on the verify modes is legal** — verification then runs against the system trust store, which is right when the server's certificate chains to a public CA the OS already trusts. Supply `ca` when your provider uses its own authority (AWS RDS, most managed Postgres).
- **Certificate files are read per physical connection**, not once at boot — rotate the file on disk and new pool connections pick it up without a restart.

---

## Mutual TLS

Client certificates travel as a pair — `cert` and `key` together, in the same two forms:

```typescript
ssl: {
    mode: 'verify-full',
    ca:   { path: '/etc/ssl/db-ca.pem' },
    cert: { path: '/etc/ssl/client.crt' },
    key:  { path: '/etc/ssl/client.key' },
},
```

Setting one without the other is rejected at boot by the config validator (`DatabaseConfigInvalidError` naming the `ssl` block) — half a client identity is a misconfiguration, not a mode. The TLS layer re-checks the pairing at connect time as defence in depth.

---

## URLs and `sslmode`

A connection `url` may carry `?sslmode=require` (or any mode) — the **only** query parameter a URL accepts; anything else fails the boot loudly rather than being silently dropped. Precedence is simple: an explicit `ssl` value on the entry or side **wins over** the URL's `sslmode`, and `ssl: false` counts as explicit — hand-written, or produced by `DatabaseSsl.fromEnv()` under `DB_SSL_MODE=disable`. An **unset** `DB_SSL_*` family is not explicit: `fromEnv()` leaves the `ssl` key absent, so the URL's `sslmode` takes effect — pasting a provider's `?sslmode=require` URL encrypts without touching a single `DB_SSL_*` variable. Certificate material never travels in a URL — a URL can select a verifying mode, but the `ca` / `cert` / `key` still come from the config block.

---

## Identity-checking edges

`verify-full` compares the server certificate's names against **what you dialled**. Two practical consequences:

- **Dialling by raw IP** requires the certificate to carry that IP as a subject alternative name — most certificates don't. If your infrastructure connects by IP with a hostname-only certificate, `verify-full` will (correctly) refuse; the fixes are dialling the name the certificate carries, reissuing the certificate with an IP SAN, or consciously stepping down to `verify-ca`.
- **A connection that hops through a proxy or tunnel** presents the tunnel endpoint's identity, not the database's — verify against what actually terminates TLS.

---

## Known runtime limitation — Bun on Linux

> **On Linux, Bun 1.3.14 does not enforce certificate verification for upgraded sockets** — the connection style Postgres TLS uses. A wrong CA or a mismatched hostname connects where it should be refused, so on Linux the verify modes currently behave like `require` (encrypted, but not verified). macOS enforces verification correctly, and Voltis passes the correct options on every platform — the gap is the runtime's, tracked upstream as [oven-sh/bun#33846](https://github.com/oven-sh/bun/issues/33846).
>
> Until a Bun fix lands: still configure `verify-full` (your config is forward-correct, and other platforms enforce it), but on Linux do not let it stand in for network-level trust — keep the database on a private network, a VPC peering, or a unix socket as the compensating control.
>
> Voltis will not let this degrade silently: on an affected runtime, **boot logs a `Database`-channel warning** naming every configured connection side whose mode promises verification (`verify-ca`, `verify-full`, or `require` with a `ca`), stating that those connections are encrypted but behave as `require` until the runtime is fixed. The advisory judges each side's **resolved** TLS — the same answer the session connects with — so a verify mode selected by a URL's `?sslmode` (a pasted `DB_URL` with `DB_SSL_*` untouched) is named exactly like one from an `ssl` block.

---

## Related

- [Configuration](./configuration.md#environment-variables) — where `ssl` sits in the config file, and the `DB_SSL_*` env wiring with its fail-loud combinations.
- [Read/write splitting](./read-write-splitting.md#per-side-credentials-and-tls) — per-side TLS, and the block-replacement granularity rule.
- [Connections](./connections.md#session-establishment) — where TLS happens in a session's establishment order.
- [Monitoring](./monitoring.md#the-production-plaintext-warning) — the `(unencrypted)` suffix and the production warning that point here.
- [Config in production](../deployment/config-and-env-in-production.md) — the deployment checklist this page's guidance lands in.
