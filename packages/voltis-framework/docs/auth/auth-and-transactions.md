# Auth and transactions

Some of what auth does cannot be taken back by a database rollback: a session is saved when the response is sent, a signed-out session stays signed out, and a sent email stays sent. So each auth call has a rule for the database transactions around it, decided before it reads or changes anything. This page is that rule, call by call.

---

## The rule, call by call

| Call | With no transaction open | Inside a transaction |
|---|---|---|
| Each `context.auth` call that changes the session: `authenticate()`, `tryAuthenticate()`, `establishSession()`, `authenticateWithMagicLink()`, `invalidateSession()`, `changePassword()`, `impersonate()`, `stopImpersonating()`, `requestEmailChange()`, `confirmEmailChange()`, `resendEmailChangeCode()`, `cancelEmailChange()` | Runs | Refused |
| `Passwords.reset()`, `Passwords.set()`, `EmailVerification.verify()`, `Auth.changeEmail()` | Runs, in a transaction of its own; once it stands, sessions are revoked where the call asks, then the event goes out | Refused |
| `Auth.createUser()`, `Auth.deleteUser()` | Runs now | Joins the one read-write transaction open on the users table's connection, with its event, and for a delete its sign-outs, held for the COMMIT; refused inside any other |
| `Passwords.sendResetLink()`, `Passwords.sendFirstPasswordLink()`, `EmailVerification.send()`, `MagicLinks.send()`, with `auth.mail.queued` on | Queues the email now, or sends it on the `sync` connection | Follows the queue's rule: the job joins the transaction or waits for its COMMIT, and a rollback drops it |
| The same, with `auth.mail.queued` off | Sends the email in the call | Refused |
| `Passwords.verify()`, `Auth.findUser()`, `Auth.findUserOrFail()`, `Auth.findUserByEmail()`, `EmailVerification.codeStatus()`, `context.auth.pendingEmailChange()`, `Auth.installationStatus()` | Reads | Reads, through the transaction when it is on the users table's connection |

"Inside a transaction" means any of these: a transaction open around the call, a `beginTransaction()` handle open in the request, and work a settled transaction left running.

---

## What each refusal says

A refusal throws `AuthInTransactionError`, a `500`, since it is a mistake in the app's code. Its `call` names the call, and its `refusal`, an `AuthTransactionRefusal`, says why and what to do:

| `refusal` | Why | What to do |
|---|---|---|
| `AuthTransactionRefusal.InsideTransaction` | The call's effect is not undone by a rollback | Make the call once the transaction has returned, and not from an `afterCommit()` callback queued inside it |
| `AuthTransactionRefusal.TransactionCannotTakeWrite` | `createUser()` or `deleteUser()` inside a transaction its write cannot join: on another connection, more than one open, a read-only one, or one with a stream open | Make the call inside one read-write transaction on the users table's connection, or once the transaction has returned |
| `AuthTransactionRefusal.ManualHandleOpen` | A `beginTransaction()` handle is open in the request, and nothing can tell whether the call is part of it | Commit or roll back the handle first |
| `AuthTransactionRefusal.LeftRunningBySettledTransaction` | Work a transaction started and did not await called it after the transaction settled | Await everything a transaction's work starts before the work returns |
| `AuthTransactionRefusal.DirectMailInsideTransaction` | `auth.mail.queued` is off, so the email would be sent inside the transaction, and a rollback cannot take it back | Make the call once the transaction has returned, or turn `auth.mail.queued` on |

Each refusal is decided before anything is read or changed, and before any address is looked up, so it never says whether an address has an account.

An `afterCommit()` callback queued inside `transactional()` is dropped unless a `commit()` inside takes it, so the refusal names doing the work after the transaction returns, rather than in such a callback ([Application layer — `transactional()`](../core-concepts/application-layer.md#transactional)).

---

## Creating a user beside rows of your own

`createUser()` and `deleteUser()` are the calls that can be part of your own transaction, so a user and rows of your own stand or fall together. Their events wait for the COMMIT, and a rollback drops them, so nothing hears of a user who was never kept. A session cannot be established inside the transaction, so sign the new user in after it ([Creating and deleting users — Creating a user with something of your own](./creating-and-deleting-users.md#creating-a-user-with-something-of-your-own)).

---

## When something after a COMMIT fails

What follows a change that stands, signing the user's other sessions out and dispatching the event, can fail after the change is in the database:

- **A revocation that fails is logged** on the `Auth` channel, **the event still goes out,** and then the failure is thrown, so the request fails though the change stands. A session the revocation missed is still signed out at its next request, by the sessions-invalidated stamp or by finding no user.
- **Work held for a transaction's COMMIT that fails** follows the transaction's own `afterCommitHookFailure` setting: logged by default, thrown when your app chose that ([Transactions](../database/transactions.md)).

---

## Work its request did not await

Every call that writes or sends an email, `Auth.createUser()`, `deleteUser()` and `changeEmail()`, `Passwords.set()`, `reset()`, `sendResetLink()` and `sendFirstPasswordLink()`, `EmailVerification.send()` and `verify()`, `MagicLinks.send()`, and each `context.auth` call that changes the session, is refused from work its request did not await, with `RequestScopeEndedError`, before it reads anything. Nobody awaits such work: a write it made would stand with nobody told, and a failure would reach no caller.

Put such work in a [queued job](../queue/jobs.md), which runs in a scope of its own and uses `Auth`, as a console command does. A `context.auth` call that changes the session in a stream's producer is refused too, with `SessionClosedError` ([Streams and signed-in users](./streams.md#changing-the-session-from-a-stream)).

---

## Related

- [Transactions](../database/transactions.md) — how transactions, and the work around them, behave.
- [Application layer](../core-concepts/application-layer.md) — `transactional()` and `afterCommit()`.
- [Auth mail](./auth-mail.md) — queued and unqueued mail.
- [Creating and deleting users](./creating-and-deleting-users.md) — the calls that join a transaction.
- [Errors](./errors.md) — `AuthInTransactionError`.
