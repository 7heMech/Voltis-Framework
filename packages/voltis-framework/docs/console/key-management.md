# Key management

Two commands manage the application encryption key (`APP_KEY`) — the value the [Encryption module](../encryption/configuration.md) boots against.

## `key:generate`

```bash
bun voltis key:generate            # write a fresh APP_KEY into .env
bun voltis key:generate --show     # print a key instead of writing anything
bun voltis key:generate --force    # overwrite an existing APP_KEY without confirming
```

Generates a 32-byte key (`base64:...`), verifies it round-trips through the runtime's own key parser, and writes it to `.env`. `bun create voltis` runs it as it makes an app, and an app made with `--no-install` runs it once its dependencies are installed — the app cannot boot without a key, which is exactly why `key:generate` runs on the **bootless tier**: no config, no boot, no chicken-and-egg.

The guardrails:

- An existing non-empty `APP_KEY` is never overwritten silently — interactive runs confirm, non-interactive runs demand `--force`.
- Success output names the key id (`kid`), never the key material. Only `--show` prints material — and then writes nothing.
- A missing `.env` fails with the `cp .env.example .env` hint rather than inventing a file.

## `key:rotate`

```bash
bun voltis key:rotate              # confirm, then rotate
bun voltis key:rotate --force      # rotate without asking
```

Rotation generates a fresh `APP_KEY` and **prepends the outgoing key to `APP_PREVIOUS_KEYS`** (comma-separated, deduplicated by key id), so existing ciphertext keeps decrypting while new writes use the new key. Both values land in one atomic save — there is no intermediate state where one changed and the other did not.

Output summarises the new and retired key ids — never key material — and warns about the deployment rule that matters: ship the updated `.env` to **every** instance together, because a mixed fleet cannot read each other's fresh payloads. With no current `APP_KEY`, the command points you at `key:generate` instead of guessing.

A hand-edited `.env` in a bad state is refused before anything is written: a malformed `APP_PREVIOUS_KEYS` entry fails with the entry index to fix, and the same key listed twice fails with remove-the-duplicate guidance — mirroring how a malformed `APP_KEY` points at `key:generate --force`.

The full rotation workflow — sweeping old ciphertext, `usesCurrentKey`, recovering from unknown-key errors — lives in [Key rotation](../encryption/key-rotation.md).

## How `.env` is edited

Both commands edit through a line-preserving `.env` editor with three guarantees:

- **Nothing but the edited value changes.** Comments, blank lines, ordering, `export` prefixes, and unrelated assignments round-trip byte-identical.
- **Writes are atomic.** A sibling temp file (with the original's permissions) is renamed into place — a crash can never leave a half-written secrets file.
- **Ambiguity fails loud.** A key that appears more than once is refused (dotenv resolves duplicates last-wins, so "edit the key" would be a guess), and a key name the assignment grammar cannot represent is rejected before anything is written.

One deliberate normalisation qualifies the byte-identical guarantee: opening a `.env` strips a leading UTF-8 BOM and converts Windows CRLF line endings to LF, so a file authored on any platform parses and edits identically. On Voltis's Linux targets, LF files — the norm — round-trip untouched.

---

## Related

- [Encryption configuration](../encryption/configuration.md) — what `APP_KEY` / `APP_PREVIOUS_KEYS` mean to the runtime.
- [Key rotation](../encryption/key-rotation.md) — the operational workflow around `key:rotate`.
- [Serve and production](./serve-and-production.md#the-two-dispatch-tiers) — why the key commands run without booting.
- [Environment variables](../config/env.md) — how `.env` is loaded and validated at boot.
