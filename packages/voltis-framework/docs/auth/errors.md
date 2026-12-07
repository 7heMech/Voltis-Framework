# Errors

What auth throws, how the default exception handler answers each, and what your app does about it. Auth's errors fall into these kinds: a refusal a visitor meets, answered with a `403`; a failed check of a form's field, answered as a validation failure; and a mistake in the app's code or set-up, an `AuthError`, answered with a `500`.

---

## Refusals a visitor meets

Each is an `HttpException`, answered with a `403` and its code, the same for a script and a browser:

| Exception | Code | Message | Thrown when |
|---|---|---|---|
| `AlreadyAuthenticatedException` | `already_authenticated` | *This is only for visitors who are not signed in.* | A signed-in script reaches a route with `RequireGuestMiddleware`. A browser is sent to `auth.pages.home` instead |
| `EmailUnverifiedException` | `email_unverified` | *Your email address must be verified first.* | A script whose user is not verified reaches a route with `RequireVerifiedEmailMiddleware`. A browser is sent to `auth.pages.verifyEmail` instead |
| `ImpersonationActiveException` | `impersonating` | *This cannot be done while you are signed in as another user.* | A sign-in, a change of password or address, or a route with `RefuseWhileImpersonatingMiddleware`, while signed in as another user |
| `ImpersonationReadOnlyException` | `impersonation_read_only` | *You are signed in as another user, and can only look: nothing can be changed.* | A request that could change something, in read-only mode, on a route without `AllowWhileImpersonatingMiddleware` |
| `ImpersonationEndedException` | `impersonation_ended` | *You are no longer signed in as another user, so this was not done. Reload the page.* | A request that would change something, sent from a page that still showed the other user after signing in as them ended by itself |
| `ImpersonationRefusedException` | `impersonation_refused` | Says which: the rule said no, they are signed in as someone already, or they named themself | `impersonate()` was refused. Its `refusal` is an `ImpersonationRefusal` |

A visitor who is not signed in, where a user is needed, gets the HTTP module's `UnauthorisedException`, a `401`, from the auth group or `context.auth.userOrFail()`. A browser asking for a page is sent to `auth.pages.signIn` instead ([Protecting routes](./protecting-routes.md#what-a-visitor-who-is-not-signed-in-gets)).

---

## Failed checks of a field

Each extends `ValidationException`, since each is answered exactly as a failed check of one field: a `422` for a script, with the field's message under `errors`, and for a form a browser sent, a redirect back with the errors and what was typed, passwords never among it.

| Exception | Field | Message |
|---|---|---|
| `InvalidCredentialsException` | `email` | *The email address or password is incorrect.* |
| `EmailTakenException` | `email` | *This email address is already in use.* |
| `EmailUnchangedException` | `email` | *This is already the account's email address.* |
| `IncorrectPasswordException` | `currentPassword` | *The current password is incorrect.* |
| `InvalidResetLinkException` | `token` | *This link is no longer valid. Ask for a new one.* |
| `InvalidMagicLinkException` | `token` | *This sign-in link is no longer valid. Ask for a new one.* |
| `InvalidVerificationCodeException` | `code` | *That code is not correct. Check it and try again.*, or, when `needsNewCode` is `true`, *That code no longer works. Ask for a new one.* |

A page shows the message beside its field, as it shows any validation error. Each class's message is also its static `MESSAGE` (`WRONG_CODE_MESSAGE` and `NEW_CODE_NEEDED_MESSAGE` for the code), for a test or a page of your own.

---

## `AuthError`: a mistake in the app's code or set-up

Every other error auth throws extends `AuthError`, which carries a `code`. The default exception handler answers one with a `500` and logs it: each is something to fix in the app, not something to show a visitor.

### Set-up and configuration

| Error | Code | Thrown when |
|---|---|---|
| `AuthConfigMissingError` | `auth-config-missing` | `config/auth.ts`, or its `pages` block, is missing. The boot fails |
| `AuthConfigInvalidError` | `auth-config-invalid` | A setting is outside what it can be, as the boot or the server's start checks it. The message names the setting |
| `AuthNotConfiguredError` | `auth-not-configured` | A call, or a route that loads the user, before any module called `Auth.configure()` |
| `AuthAlreadyConfiguredError` | `auth-already-configured` | `Auth.configure()` was called a second time |
| `AuthConfiguredTooLateError` | `auth-configured-too-late` | `Auth.configure()` was called after every module had booted |
| `AuthUsersTableError` | `auth-users-table` | The users table declaration lacks one of auth's columns, or has the wrong type for one. `columnName` names it |
| `AuthMailClassError` | `auth-mail-class` | `Auth.configure()` was given a mail class that does not extend its email's base |
| `AuthMailNotConfiguredError` | `auth-mail-not-configured` | A call would send an email no mail class was named for |
| `ImpersonationRuleMissingError` | `auth-impersonation-rule-missing` | `impersonate()` in an app that gave no `allowImpersonationWhen` |
| `AuthFrameworkModuleMissingError` | `auth-framework-module-missing` | A kernel built by hand without the Database, Mail or HTTP module |

### Tables

| Error | Code | Thrown when |
|---|---|---|
| `AuthTableMissingError` | `auth-table-missing` | One of auth's tables does not exist. Run the install command |
| `AuthTableMismatchError` | `auth-table-mismatch` | A table of another shape is under one of auth's names. `auth:install-tables` creates nothing |

### Calls given something they cannot use

| Error | Code | Thrown when |
|---|---|---|
| `ReservedUserColumnError` | `auth-reserved-user-column` | `Auth.createUser()` was given a column auth sets itself |
| `UnknownUserColumnError` | `auth-unknown-user-column` | `Auth.createUser()` was given a key that is not a column of the users table |
| `InvalidNewUserError` | `auth-invalid-new-user` | `Auth.createUser()` was given an address or a password it cannot use. `field` names it |
| `UnusablePasswordError` | `auth-unusable-password` | A password that is not well-formed text, or is empty |
| `UnusableEmailAddressError` | `auth-unusable-email-address` | `Auth.changeEmail()` was given text that is not an address |
| `InvalidAuthOptionError` | `auth-invalid-option` | An option outside what it can be, such as `readOnly` that is not `true` or `false` |
| `NotImpersonatingError` | `auth-not-impersonating` | `stopImpersonating()` with nothing to stop |

### Where a call was made

| Error | Code | Thrown when |
|---|---|---|
| `AuthNotStartedError` | `auth-not-started` | `context.auth`, `context.user` or an auth middleware on a route without the web group's `LoadAuthenticatedUserMiddleware` |
| `AuthInTransactionError` | `auth-in-transaction` | A call inside a database transaction it cannot run in. `call` and `refusal` say which and why ([Auth and transactions](./auth-and-transactions.md)) |

### The database and the mail

| Error | Code | Thrown when |
|---|---|---|
| `UserInsertSkippedError` | `auth-user-insert-skipped` | Something on the users table, such as a trigger, skipped the insert without an error |
| `AuthMailNotSentError` | `auth-mail-not-sent` | An auth email could not be sent. It is the `error` a `send-failed` answer carries, and what a queue worker's failed job holds. A call that sends inside itself answers rather than throws it |
| `AuthMailRequestError` | `auth-mail-request-invalid` | A queued auth email's job holds data the framework did not queue. The job fails |

---

## `UserNotFoundError`

`Auth.findUserOrFail()`, `Passwords.set()`, `Passwords.sendFirstPasswordLink()`, `Auth.changeEmail()` and `context.auth.impersonate()` throw `UserNotFoundError` for a user who does not exist, or is retired. It is the Database module's `RecordNotFoundError`, so the default exception handler answers it with a `404` and a plain body, and logs nothing.

---

## Errors other modules throw for auth

| Error | From | Thrown when |
|---|---|---|
| `UnauthorisedException` | `voltis/http` | A visitor who is not signed in, where a user is needed: a `401` |
| `CsrfOriginException`, `CsrfTokenMismatchException` | `voltis/http` | A request that would change something failed the CSRF check: a `403` ([CSRF protection](../session/csrf.md)) |
| `SessionClosedError` | `voltis/session` | A call that changes the session, after the session was saved, such as in a stream's producer |
| `RequestScopeEndedError` | `voltis/container` | A call that writes or sends an email, from work its request did not await |
| `InvalidMailClassError` | `voltis/mail` | As the server starts: a mail class named in `Auth.configure()` that the container cannot build |

---

## Related

- [Exception handling](../core-concepts/exception-handling.md) — how the default handler answers, and mapping your own.
- [Exceptions](../core-concepts/exceptions.md) — `HttpException`, `ValidationException` and the rest.
- [Auth and transactions](./auth-and-transactions.md) — `AuthInTransactionError`'s refusals.
- [Setting up](./setting-up.md) — what the boot and the server's start check.
- [Session errors](../session/errors.md) — `SessionClosedError` and the session's other errors.
