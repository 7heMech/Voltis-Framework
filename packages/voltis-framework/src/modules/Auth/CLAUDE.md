# Auth Module — Module-Scoped Rules

Deep rules for working inside `src/modules/Auth/`, and on the starter kit's `modules/Users/` in both apps, which is built on it. **Additive**: every root rule file still applies in full; this file carries the Auth-only depth so the root rules stay lean. The user-facing contract lives in `docs/auth/`. CSRF is the Session module's (`Session/Middleware/VerifyCsrfTokenMiddleware`, `Session/Csrf/`), not this module's, though auth relies on it.

The module is security-critical end to end. Every rule below exists because breaking it lets one person act as another, read a secret, or learn which addresses have accounts. Never weaken one to make a case pass or a feature simpler: when a rule stands in the way, raise it with the reasons.

## Where each concern lives

```
(root)          AuthManager (Auth, auth()), PasswordManager (Passwords), EmailVerifier
                (EmailVerification), MagicLinkManager (MagicLinks), RequestAuth (context.auth),
                AuthLifecycle (the loader's work, one per process), AuthSettings, AuthFrameworkModule
Middleware/     the loader, the require/refuse middleware, and the impersonation markers
Internal/       UsersTable (the ONE class with statements against the users table), PasswordSignIn,
                StoredPasswordCheck, DecoyPasswordHash, AuthMailSender (the ONE class that sends an
                auth email), AuthMailOutbox, AuthTransactionGate, UserSessionRevoker,
                AuthenticatedStreamRegistry, EmailAddressChange, ImpersonationState, LocalPathRule,
                NewUserInputReader, UserSnapshot, ConfiguredAuth, the readers of stored values
Links/          AuthLinkStore (the ONE class over the two link tables), AuthLinksTable, the token format
Codes/          VerificationCodeStore (the ONE class over the codes table), VerificationCodesTable
Mail/           the six mail bases an app's auth mail classes extend
Install/        AuthSchemaSql, AuthTableInstaller, AuthTableInspector, AuthInstallationInspector
FrameworkJobs/  SendAuthMailJob (runs once), PruneAuthTokensJob
Enums/          every outcome and reason a call answers, as a value set
Errors/         the AuthError family (mechanism and configuration failures)
Exceptions/     the HTTP answers (HttpException or ValidationException subclasses)
Events/         the framework events auth dispatches
```

- **One class owns each table.** `UsersTable`, `AuthLinkStore` and `VerificationCodeStore` hold every statement against their tables. A new read or write goes on the owning class, never inline in a manager. Every statement goes through the query builder with every value bound, on the write side of the users table's connection, so a user is never read from a replica that has not caught up.
- **The boundaries.** Auth's `register()` takes the hash manager, the events path and the mail manager from the modules before it, and reaches Database (`Internal/AuthDatabaseSource`), Session and Queue only through the container. Http imports a contract of its own (`Http/Auth/Contracts/RequestAuthBinding`), never Auth's code. Logging never imports Auth: `RequestAuth` attaches a reader of the user's ids to the logger's request frame, and `UserIdProcessor` reads it. Keep every one of these one-way.
- **No singleton holds a user.** The managers hold configuration only. A request's sign-in state is kept against its own context (`AuthLifecycle`'s `WeakMap`), and a stream's state with its stream. Each global accessor (`Internal/Global*Accessor.ts`) is reset in `Testing/Internal/System/FrameworkGlobalsReset.ts`; a new one joins it in the same change.

## Secrets — never weaken

- **A password, a password hash, a link's token, a link and a verification code never reach a log record, an error's message, an event, a queue row, the mail history or a session row.** The one place a link is written is the `log` mailer's record of the mail, which production warns about. An error built with a secret in reach of its message must not repeat it: `tests/Unit/AuthErrors.test.ts` builds every class that way, and `tests/Live/AuthSecretsSweepLive.test.ts` runs every flow and searches everything the app wrote. A new flow joins the sweep.
- **A token and a code are stored only as a hash.** A token is 32 random bytes from `Hasher.generateToken()` (`Links/AuthLinkTokenFormat`); a code is hashed as a password is (`Codes/VerificationCodeStore`), since eight characters could be worked back from a plain digest.
- **A link, a code or a token is made by whatever sends the email** (`Internal/AuthMailSender`): the request, or the queue worker running `SendAuthMailJob`. A queued job carries the kind of mail and the user's id (and, for the notice of a change, both addresses and its time), never a token, a code or a link.
- **No user the framework hands out holds the password hash or the sessions-invalidated stamp.** `UsersTable` never selects the hash in a read that hands a row on; the hash is read only with credentials, to be checked. `UserSnapshot` makes the frozen copy every caller gets.
- **No Auth log record is given an address.** A failed sign-in's record leaves it out, and `SignInFailedEvent` carries it, for the app's own listener. The one way one reaches the log is a failed send's `error`, which carries the mail server's own reply, and that can name the address.

## Sign-in and the session

- **A failed sign-in has one message and one cost.** An unknown address, a wrong password, an account with no password and a hash that cannot be read all answer `InvalidCredentialsException` and run exactly one hash verification (`StoredPasswordCheck`). The decoy (`DecoyPasswordHash`), a real hash of a random value made at the process's first sign-in, is awaited before the address is looked up. Never add a branch that answers a known address sooner, logs which case it was, or skips the verification.
- **The stamp ties a session to its password.** `establishSession()` writes the stamp read with the credentials it checked (in one statement with the hash), and the loader compares it on every request. A reset, a change of password or of address that should end sessions replaces the stamp in the same statement that writes the change. The stamp is the text of a UUID the database fills.
- **Every change of the session's user gives a new session id and a new CSRF token,** and so do starting and stopping signing in as another user.
- **The loader fails closed.** A session whose user has no row, or whose stamp is not the row's, is ended and the request goes on as a guest. A read that fails is thrown, never answered as a guest. An out-of-date session is deleted only while it still holds the ID the request loaded it by and no other request holds its lock (`Internal/RequestSessionControl`), so it never undoes another request's change.
- **A retired user is not found** by any read but the check that an address is taken, which counts a retired user's address as taken.
- **Nothing is trusted because of where it is stored.** The stamp a session holds, the impersonation record, the `next` path, a link's address, a queued job's payload (`Internal/SendAuthMailRequestReader`) and the config are each validated to their domain when read, and what is used is rebuilt from the validated fields. A stored value that is present and invalid is removed and logged, never read as "none" in a way that grants more.
- **A redirect target is a path inside the app** (`Internal/LocalPathRule`): one leading `/`, no backslash, no control character, well-formed text, at most 2,048 bytes. Nothing is built from the `Host` header. Both apps' `pathFromNext()` holds the browser to the same rule: change the three together.

## Links and codes

- **A link works once:** one `DELETE … RETURNING` that also checks its expiry, by the database's clock, and that it was mailed to the address the user still has.
- **No link does anything by being opened.** Each opens a page, and the page posts the token.
- **Every time is the database's own** — expiries, the gap between sends, a waiting change's age — so the app's servers' clocks never have to agree, and tests move a row's time in the database.
- **Making and using a link or a code happen under a lock on the user's row,** taken first with `UsersTable.lockRow()`, then the link or code rows: one lock order, so no two transactions can wait on each other. A wrong code raises its count of tries in one statement, so guesses at the same time cannot pass five.
- **The gap has no way round it within one account.** A code that used up its tries and a cancelled change still hold the next code back; only a send that failed holds nothing back.
- **One answer for every address.** A request for a reset link or a magic link answers the same whether the address has an account, is verified, is inside the gap, or the send failed. `EmailVerification.send()` and `Passwords.sendFirstPasswordLink()` answer what they did, since only the account's own user or the app's code calls them.
- **A magic link signs in a user whose address is verified, and changes nothing else.** It never verifies an address; only a code does that, or a reset or first-password link, which proves the mailbox.

## Transactions and the request scope

- **Every refusal comes before anything is read,** in this order (`Internal/AuthTransactionGate`): work its request did not await (`RequestScopeEndedError`), then the transactions around the call, through `DatabaseManager.transactionPlacementFor()` (`AuthInTransactionError`, worded for each case). So a refusal never says whether an address has an account. A new call that writes or emails goes through the gate first.
- **A call that changes a session is refused inside any transaction.** `Passwords.reset()`, `Passwords.set()`, `EmailVerification.verify()` and `Auth.changeEmail()` run a transaction of their own. `Auth.createUser()` and `Auth.deleteUser()` join the one read-write transaction open on the users table's connection, and hold what follows the write for its COMMIT.
- **No event is dispatched inside a live transaction,** and an event goes out whether or not the revocation before it succeeded (`Internal/UserSessionRevoker.revokeThenDispatch()`): a failed revocation is logged and thrown after the event, and the change stands, made harmless by the loader and the stamp.
- **A `context.auth` call that changes the session is refused in a stream's producer** (`SessionClosedError`), since the session is saved as the response starts.
- **An installation status of yes is remembered only when read outside a transaction** (`Install/AuthInstallationInspector`), since a rollback could remove the tables it read.

## Signing in as another user

- **The session stays the impersonator's.** The record in the session is the only thing that makes a request act as the other user, and only while every field passes (`Internal/ImpersonationState`): a record that fails is removed and the request goes on as the impersonator.
- **Only `true` from the app's rule allows it,** and the rule is asked on every request and at every stream recheck; a rule that throws is a no.
- **Read-only is judged by the method the request is handled as,** and only a route whose built middleware stack holds `AllowWhileImpersonatingMiddleware` itself is let through.
- **Never done while it lasts:** signing in, changing a password, and asking for, confirming, resending or cancelling a change of address.

## Changing an email address

- **The address in use changes only once the new one is proven,** by its code typed in while signed in, after the current password was checked when the change was asked for. The address, its verified state and a new stamp are written in one statement.
- **A change that waits changes nothing about the account,** and is applied with `auth.emailChange.pendingExpiry` on every read, whether or not the prune has run. A password reset, a password set by the app, an admin's change and a request for another address cancel it.
- **An admin's change is safe by default:** the new address unverified and the user signed out everywhere, unless the call says otherwise.

## Streams

- `Internal/AuthenticatedStreamRegistry` holds a signed-in request's open streams to what a request is held to: ended at once in this process, and at every `auth.streams.recheckInterval` for what another process did. A stream is ended in its own request's async context, never the one that caused the ending. A recheck that cannot read fails closed after three turns. A guest's stream is never registered.

## Configuration and boot

- **`config/auth.ts` is required, and every value is judged at boot** (`Internal/AuthConfigValidator`, `AuthConfigInvalidError` naming the key and never the value): pages by `LocalPathRule`, lengths of time fixed and above zero, `pendingExpiry` not shorter than a code's life, table names as identifiers, queue connections `config/queue.ts` declares. A default for an optional setting is a named constant in `AuthSettings`, and the shipped `config/auth.ts` files write every default out.
- **`Auth.configure()` is called once, in the `boot()` of the module that declares the users table,** and closed once every module has booted (`AuthConfiguredTooLateError`). It changes nothing about the table.
- **As the server starts** (`AuthLifecycle.checkBeforeServing()`, with `Internal/AuthMailReadiness`): a route that loads the user in an app that never configured auth stops it, as do a mail class the container cannot build and an empty `app.url` in an app whose mail carries links; production warns of a reset or magic link's mail sent inside the request, and of a non-`https` `app.url`. The module's `boot()` warns, in production, when the stream recheck is turned off.

## Outcomes, errors and the public surface

- **Every outcome a call answers is a value set in `Enums/`,** never a bare string beside it, and an outcome object is an `…Outcome` value set beside a `…Report` type.
- **An error of `Errors/` extends `AuthError`** (a mechanism or configuration failure) with a stable kebab-case `code`; **an exception of `Exceptions/` extends `HttpException`, or `ValidationException` when it is a failed check of one field** (`InvalidCredentialsException`, `EmailTakenException`, `IncorrectPasswordException`). Each carries `public static readonly displayName` and sets `this.name`, and an `HttpException` whose message says anything about the server sets a `clientMessage` naming only the error. A new class joins `tests/Unit/AuthErrors.test.ts` (its folder scans fail without a row), `main.ts` and `tests/Unit/ExportSurface.test.ts` if it is public, and `docs/auth/errors.md` in the same change.
- **`main.ts` is pinned to an exact list** by `tests/Unit/ExportSurface.test.ts`. The wiring methods that are public on their classes (`Auth.closeConfiguration()`, `Auth.tableInstaller()`, `PasswordManager.changePasswordOf()`, `MagicLinkManager.useLink()`, and `RequestAuth`'s `sessionStanding()`, `impersonationChange()` and `impersonationRecordedAtStart()`) are not userland API and are left out of the docs.

## The starter kit

- **The kit's `modules/Users/` is in both apps,** and a change to a file the two share lands in both. The pages file (`users.pages.ts`) imports nothing, since the browser reads it, and `config/auth.ts` reads its addresses from it. `tests/Unit/AuthPagesAgree.test.ts` and `Database/tests/Unit/ShippedRepositoryParity.test.ts` hold what must agree.
- **A route `meta` field decides only what the browser shows.** What protects data is the middleware on the server's routes; never move a check from the server into the kit's guard.

## Testing this module

- **Two suites, as the Database module has.** Unit and Integration run on fakes: `Testing/Internal/Auth/AuthTestWiring` over `FakeDatabase`'s ORM layer, with `AuthStatementAnswers` scripting what Postgres would answer. The live tier (`tests/Live/`, `bun run test:auth:live`) runs `AuthLiveApp` and the probe apps against `voltis_test`, each file in a schema of its own, and real queue workers and a local mail server for mail. Shared helpers live in `Testing/Internal/Auth/`, never in a test file.
- **Pin the path, not just the refusal.** A case about a refusal asserts its class, its code or its reason (`AuthTransactionRefusal`, `ImpersonationRefusal`, the outcome value sets), so a case cannot pass because an earlier check refused instead.
- **The secrets sweep and the hostile-requests live files are the regression guard for the security rules above.** A new flow or table joins them.

## Docs upkeep

`docs/auth/` is the user-facing contract, and each behaviour has one owning page: the transactions table on `auth-and-transactions.md`, every event and field on `events.md`, every setting on `configuration.md`, every error on `errors.md` (which claims the whole family), and the guarantees on `security.md`, which states only what a test pins and every risk the MVP accepts. `not-here-yet.md` lists at most eight things, each with what to do today. A change to a call, a refusal, a setting, an event or a guarantee updates its owning page in the same change; examples follow the starter kit's code, and `context.auth` is the person signed in on this request while `Auth` is any user, anywhere.
