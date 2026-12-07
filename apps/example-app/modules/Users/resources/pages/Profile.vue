<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import type { FieldErrors } from 'voltis/client';
import type { ChangeEmailInput } from '@modules/Users/Interface/Requests/ChangeEmailInput';
import type { ChangePasswordInput } from '@modules/Users/Interface/Requests/ChangePasswordInput';
import type { ConfirmEmailChangeInput } from '@modules/Users/Interface/Requests/ConfirmEmailChangeInput';
import type { EmailChangeOutcomeJson } from '@modules/Users/Interface/Resources/EmailChangeOutcomeJson';
import type { PendingEmailChangeJson } from '@modules/Users/Interface/Resources/PendingEmailChangeJson';
import type { UserJson } from '@modules/Users/Interface/Resources/UserJson';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { auth } from '@shared/resources/auth';
import { client } from '@shared/resources/client';
import CodeInput from '@shared/resources/components/CodeInput.vue';

// The signed-in user's own account: who they are, changing their email
// address, changing their password, and signing out.
//
// Changing an email address takes two steps. The person asks, with their
// current password, and a code goes to the new address. The address
// changes when they type that code in. Until then the change waits, and
// this page shows it, here and on any other device, with a way to have a
// new code sent and a way to cancel.

/** How often the page asks again while a change's code is being sent by a queue worker. */
const READ_AGAIN_EVERY_MS = 1_000;

/** How long the page goes on asking before it leaves the change as it last read it. */
const STOP_READING_AFTER_MS = 10_000;

const router = useRouter();

/** While an admin is signed in as this user, the account can be read and nothing about it changed. */
const isReadOnly = computed(() => auth.impersonation !== null);

// --- The change of address that waits

const pendingChange = ref<PendingEmailChangeJson | null>(null);
const changeNotice = ref<string | null>(null);
const changeProblem = ref<string | null>(null);
const isChangeBusy = ref(false);

const changeCode = ref('');
const changeCodeErrors = ref<readonly string[]>([]);

let readAgainTimer: ReturnType<typeof setTimeout> | undefined;

onMounted(async () =>
{
    await readPendingChange();
});

onUnmounted(() =>
{
    clearTimeout(readAgainTimer);
});

async function readPendingChange(): Promise<void>
{
    try
    {
        const { data } = await client.get<{ readonly pendingEmailChange: PendingEmailChangeJson | null }>('/data/users/me/email-change');

        pendingChange.value = data.pendingEmailChange;
    }
    catch (readError)
    {
        console.error('The profile page could not read /data/users/me/email-change.', readError);
    }
}

/**
 * Reads the change again, about once a second, while its code is being
 * sent. With a queue worker sending the email, a send that failed shows
 * only here: the request that asked for the code had already answered.
 */
function readUntilCodeIsSent(startedAtMs: number = Date.now()): void
{
    clearTimeout(readAgainTimer);

    readAgainTimer = setTimeout(async () =>
    {
        await readPendingChange();

        const isStillBeingSent = pendingChange.value?.codeState === 'being-sent';

        if (isStillBeingSent && Date.now() - startedAtMs < STOP_READING_AFTER_MS)
        {
            readUntilCodeIsSent(startedAtMs);
        }
    }, READ_AGAIN_EVERY_MS);
}

/** Says what asking for a code came to, in plain words, and reads the change as it now stands. */
async function showOutcome(outcome: EmailChangeOutcomeJson['outcome']): Promise<void>
{
    await readPendingChange();

    switch (outcome)
    {
        case 'requested':
            readUntilCodeIsSent();
            break;

        case 'too-soon':
            changeNotice.value = 'We sent a code a moment ago. You can ask for another in a couple of minutes.';
            break;

        case 'send-failed':
            // The change the page now shows says that its code could not be sent.
            break;

        case 'nothing-pending':
            changeNotice.value = 'There is no change of email address waiting for a code.';
            break;
    }
}

// --- Asking for a change

const emailForm = reactive({ email: '', currentPassword: '' });
const emailFieldErrors = ref<FieldErrors<ChangeEmailInput>>({});

async function requestEmailChange(): Promise<void>
{
    isChangeBusy.value = true;
    emailFieldErrors.value = {};
    changeNotice.value = null;
    changeProblem.value = null;

    try
    {
        const response = await client.post<EmailChangeOutcomeJson, ChangeEmailInput>('/action/users/email/change', {
            email: emailForm.email,
            currentPassword: emailForm.currentPassword,
        });

        if (response.ok === false)
        {
            // A wrong password, the address the account already has, or
            // one another account has: each under its own field.
            emailFieldErrors.value = response.error.fields;

            return;
        }

        emailForm.email = '';
        emailForm.currentPassword = '';
        changeCode.value = '';
        changeCodeErrors.value = [];

        await showOutcome(response.data.outcome);
    }
    catch (requestError)
    {
        changeProblem.value = 'We could not take that request just now. Try again.';
        console.error('The profile page could not post to /action/users/email/change.', requestError);
    }
    finally
    {
        isChangeBusy.value = false;
    }
}

// --- What the waiting change offers: a new code, the code itself, and cancelling

async function sendNewChangeCode(): Promise<void>
{
    isChangeBusy.value = true;
    changeNotice.value = null;
    changeProblem.value = null;

    try
    {
        const response = await client.post<EmailChangeOutcomeJson>('/action/users/email/change/resend');

        if (response.ok === false)
        {
            // The address was taken by another account while the change waited.
            changeProblem.value = response.error.message;

            return;
        }

        changeCode.value = '';
        changeCodeErrors.value = [];

        await showOutcome(response.data.outcome);
    }
    catch (sendError)
    {
        changeProblem.value = 'We could not ask for a code just now. Try again.';
        console.error('The profile page could not post to /action/users/email/change/resend.', sendError);
    }
    finally
    {
        isChangeBusy.value = false;
    }
}

async function confirmEmailChange(): Promise<void>
{
    isChangeBusy.value = true;
    changeCodeErrors.value = [];
    changeNotice.value = null;
    changeProblem.value = null;

    try
    {
        const response = await client.post<UserJson, ConfirmEmailChangeInput>('/action/users/email/change/confirm', {
            code: changeCode.value,
        });

        if (response.ok === false)
        {
            // A wrong code, or one that no longer works, under the boxes.
            // Anything else, such as the address having been taken since,
            // is said beside the change.
            changeCodeErrors.value = response.error.fields.code ?? [];
            changeProblem.value = response.error.fields.code === undefined ? response.error.message : null;
            changeCode.value = '';

            await readPendingChange();

            return;
        }

        // The server answers with the user as they now are: every page is told.
        auth.setUser(response.data);
        pendingChange.value = null;
        changeCode.value = '';
        changeNotice.value = `Your email address is now ${response.data.email}. Your other devices were signed out.`;
    }
    catch (confirmError)
    {
        changeProblem.value = 'We could not check that code just now. Try again.';
        console.error('The profile page could not post to /action/users/email/change/confirm.', confirmError);
    }
    finally
    {
        isChangeBusy.value = false;
    }
}

async function cancelEmailChange(): Promise<void>
{
    isChangeBusy.value = true;
    changeNotice.value = null;
    changeProblem.value = null;

    try
    {
        await client.post('/action/users/email/change/cancel');

        clearTimeout(readAgainTimer);
        pendingChange.value = null;
        changeCode.value = '';
        changeCodeErrors.value = [];
        changeNotice.value = 'The change was cancelled. Your email address is as it was.';
    }
    catch (cancelError)
    {
        changeProblem.value = 'We could not cancel the change just now. Try again.';
        console.error('The profile page could not post to /action/users/email/change/cancel.', cancelError);
    }
    finally
    {
        isChangeBusy.value = false;
    }
}

// --- Changing the password

const passwordForm = reactive({ currentPassword: '', password: '', passwordConfirmation: '' });
const passwordFieldErrors = ref<FieldErrors<ChangePasswordInput>>({});
const passwordNotice = ref<string | null>(null);
const passwordProblem = ref<string | null>(null);
const isPasswordBusy = ref(false);

async function changePassword(): Promise<void>
{
    isPasswordBusy.value = true;
    passwordFieldErrors.value = {};
    passwordNotice.value = null;
    passwordProblem.value = null;

    try
    {
        const response = await client.post<undefined, ChangePasswordInput>('/action/users/password/change', {
            currentPassword: passwordForm.currentPassword,
            password: passwordForm.password,
            passwordConfirmation: passwordForm.passwordConfirmation,
        });

        if (response.ok === false)
        {
            passwordFieldErrors.value = response.error.fields;

            return;
        }

        passwordForm.currentPassword = '';
        passwordForm.password = '';
        passwordForm.passwordConfirmation = '';
        passwordNotice.value = 'Your password was changed. Your other devices were signed out.';
    }
    catch (changeError)
    {
        passwordProblem.value = 'We could not change your password just now. Try again.';
        console.error('The profile page could not post to /action/users/password/change.', changeError);
    }
    finally
    {
        isPasswordBusy.value = false;
    }
}

// --- Signing out

const signOutProblem = ref<string | null>(null);

async function signOut(): Promise<void>
{
    signOutProblem.value = null;

    try
    {
        await client.post('/action/users/sign-out');
    }
    catch (signOutError)
    {
        // Still signed in: the page says so, in its own words, and stays.
        signOutProblem.value = 'We could not sign you out just now. Try again.';
        console.error('The profile page could not post to /action/users/sign-out.', signOutError);

        return;
    }

    // The token belonged to the session that just ended.
    client.forgetCsrfToken();
    auth.forgetUser();

    await router.push(usersPages.signIn);
}
</script>

<template>
    <main v-if="auth.user" class="page">
        <h1>{{ auth.user.firstName }} {{ auth.user.lastName }}</h1>

        <p>
            {{ auth.user.email }}
            <span class="muted">· {{ auth.user.isEmailVerified ? 'verified' : 'not verified' }}</span>
        </p>

        <p class="page-links">
            <RouterLink :to="usersPages.verifiedOnly">A page for verified addresses only</RouterLink>
            ·
            <RouterLink :to="usersPages.activity">Your activity stream</RouterLink>
            <template v-if="auth.user.isAdmin">
                ·
                <RouterLink :to="usersPages.adminUsers">Users</RouterLink>
            </template>
        </p>

        <h2>Email address</h2>

        <!-- An admin signed in as this user sees the account as its owner does, and can change nothing about it. -->
        <p v-if="isReadOnly" class="muted">
            The email address and the password cannot be changed while an admin is signed in as this user.
        </p>

        <!-- A change that was asked for waits here until its code is typed in, or it is cancelled. -->
        <section v-if="pendingChange" class="pending-change">
            <p>A change to <strong>{{ pendingChange.email }}</strong> is waiting to be confirmed.</p>

            <!-- The code's email could not be sent, by the request or by a queue worker. -->
            <p v-if="pendingChange.codeState === 'send-failed'" class="problem">
                We couldn't send the code to {{ pendingChange.email }}. Try again or cancel.
            </p>

            <!-- The code expired, or had its last wrong try. -->
            <p v-else-if="pendingChange.codeState === 'no-longer-usable'" class="problem">
                That code no longer works: it expired, or too many wrong codes were typed. Send a new one, or cancel.
            </p>

            <!-- The code works, or is on its way: a queue worker has normally sent it within a second. -->
            <form v-else-if="isReadOnly === false" @submit.prevent="confirmEmailChange">
                <p class="muted">Type in the code we emailed to that address.</p>
                <CodeInput v-model="changeCode" label="Code for your new email address" :disabled="isChangeBusy" @complete="confirmEmailChange" />
                <span v-for="message in changeCodeErrors" :key="message" class="field-error">{{ message }}</span>
                <button class="button" type="submit" :disabled="isChangeBusy || changeCode.length < 8">Confirm</button>
            </form>

            <p v-if="isReadOnly === false">
                <button class="button button-quiet" type="button" :disabled="isChangeBusy" @click="sendNewChangeCode">
                    {{ pendingChange.codeState === 'send-failed' ? 'Try again' : 'Send a new code' }}
                </button>
                <button class="button button-quiet" type="button" :disabled="isChangeBusy" @click="cancelEmailChange">
                    Cancel the change
                </button>
            </p>
        </section>

        <p v-if="changeNotice" class="notice">{{ changeNotice }}</p>
        <p v-if="changeProblem" class="problem">{{ changeProblem }}</p>

        <form v-if="isReadOnly === false" @submit.prevent="requestEmailChange">
            <p v-if="pendingChange" class="muted">Asking for another address replaces the change that is waiting.</p>
            <p v-else class="muted">We'll email a code to the new address. Your address changes when you type it in here.</p>
            <label class="field">
                <span class="field-label">New email address</span>
                <input v-model="emailForm.email" type="email" name="email" autocomplete="email">
                <span v-for="message in emailFieldErrors.email" :key="message" class="field-error">{{ message }}</span>
            </label>
            <label class="field">
                <span class="field-label">Current password</span>
                <input v-model="emailForm.currentPassword" type="password" name="currentPassword" autocomplete="current-password">
                <span v-for="message in emailFieldErrors.currentPassword" :key="message" class="field-error">{{ message }}</span>
            </label>
            <button class="button" type="submit" :disabled="isChangeBusy">Change email address</button>
        </form>

        <template v-if="isReadOnly === false">
            <h2>Password</h2>

            <form @submit.prevent="changePassword">
                <label class="field">
                    <span class="field-label">Current password</span>
                    <input v-model="passwordForm.currentPassword" type="password" name="currentPassword" autocomplete="current-password">
                    <span v-for="message in passwordFieldErrors.currentPassword" :key="message" class="field-error">{{ message }}</span>
                </label>
                <label class="field">
                    <span class="field-label">New password</span>
                    <input v-model="passwordForm.password" type="password" name="password" autocomplete="new-password">
                    <span class="muted">At least 12 characters, with a number and a symbol.</span>
                    <span v-for="message in passwordFieldErrors.password" :key="message" class="field-error">{{ message }}</span>
                </label>
                <label class="field">
                    <span class="field-label">Confirm new password</span>
                    <input v-model="passwordForm.passwordConfirmation" type="password" name="passwordConfirmation" autocomplete="new-password">
                    <span v-for="message in passwordFieldErrors.passwordConfirmation" :key="message" class="field-error">{{ message }}</span>
                </label>
                <button class="button" type="submit" :disabled="isPasswordBusy">Change password</button>
            </form>

            <p v-if="passwordNotice" class="notice">{{ passwordNotice }}</p>
            <p v-if="passwordProblem" class="problem">{{ passwordProblem }}</p>
        </template>

        <h2>Sign out</h2>
        <button class="button button-quiet" type="button" @click="signOut">Sign out</button>
        <p v-if="signOutProblem" class="problem">{{ signOutProblem }}</p>
    </main>
</template>

<style scoped>
.pending-change {
    padding: 1rem 1.25rem;
    border: 1px solid #E2E8F0;
    border-radius: 0.75rem;
    background: #FFFFFF;
}

.pending-change p:first-child {
    margin-top: 0;
}
</style>
