<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { RequestFailedError } from 'voltis/client';
import type { FieldErrors } from 'voltis/client';
import type { CreateUserInput } from '@modules/Users/Interface/Requests/CreateUserInput';
import type { ReplaceEmailInput } from '@modules/Users/Interface/Requests/ReplaceEmailInput';
import type { StartImpersonationInput } from '@modules/Users/Interface/Requests/StartImpersonationInput';
import type { AdminUserJson, CreatedUserJson } from '@modules/Users/Interface/Resources/AdminUserJson';
import type { UserJson } from '@modules/Users/Interface/Resources/UserJson';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { auth } from '@shared/resources/auth';
import { client } from '@shared/resources/client';

// The admin's page: the app's users, and three things an admin does to
// one. Every route it calls is behind RequireAdminMiddleware on the
// server, so a signed-in user who is no admin is refused there, and this
// page says so.

const router = useRouter();

const users = ref<readonly AdminUserJson[]>([]);
const listProblem = ref<string | null>(null);
const notice = ref<string | null>(null);
const problem = ref<string | null>(null);
const isBusy = ref(false);

onMounted(async () =>
{
    await readUsers();
});

async function readUsers(): Promise<void>
{
    try
    {
        const { data } = await client.get<{ readonly users: readonly AdminUserJson[] }>('/data/admin/users');

        users.value = data.users;
        listProblem.value = null;
    }
    catch (readError)
    {
        listProblem.value = readError instanceof RequestFailedError && readError.status === 403
            ? 'Only an admin can see this page.'
            : 'The users could not be loaded.';
        console.error('The admin page could not read /data/admin/users.', readError);
    }
}

// --- Making an account for someone, who is mailed a link to choose their password

const createForm = reactive({ email: '', firstName: '', lastName: '' });
const createFieldErrors = ref<FieldErrors<CreateUserInput>>({});

/** What became of the email with the new user's first-password link, in plain words. */
const FIRST_PASSWORD_LINK_OUTCOMES: Readonly<Record<CreatedUserJson['firstPasswordLink'], string>> = {
    'requested': 'They have been emailed a link to choose their password.',
    'too-soon': 'A link was sent to them a moment ago, so no new one was sent.',
    'already-has-password': 'They already have a password, so no link was sent.',
    'send-failed': 'The email with their link could not be sent. Do not create them again: they can have a link sent with "Forgotten your password?" on the sign-in page.',
};

async function createUser(): Promise<void>
{
    isBusy.value = true;
    createFieldErrors.value = {};
    notice.value = null;
    problem.value = null;

    try
    {
        const response = await client.post<CreatedUserJson, CreateUserInput>('/action/admin/users', {
            email: createForm.email,
            firstName: createForm.firstName,
            lastName: createForm.lastName,
        });

        if (response.ok === false)
        {
            createFieldErrors.value = response.error.fields;

            return;
        }

        notice.value = `${response.data.user.email} was created. ${FIRST_PASSWORD_LINK_OUTCOMES[response.data.firstPasswordLink]}`;
        createForm.email = '';
        createForm.firstName = '';
        createForm.lastName = '';

        await readUsers();
    }
    catch (createError)
    {
        problem.value = 'The user could not be created.';
        console.error('The admin page could not post to /action/admin/users.', createError);
    }
    finally
    {
        isBusy.value = false;
    }
}

// --- Replacing a user's email address, with Auth.changeEmail()'s three options

/** The user whose row is open, for replacing their address or signing in as them. */
const openUserId = ref<number | null>(null);

// Each tick box starts at the framework's own default, which is the safe
// one: the new address unverified, the user signed out everywhere, and the
// address the account had told of the change.
const replaceForm = reactive({ email: '', emailVerified: false, invalidateSessions: true, notifyPreviousAddress: true });
const replaceFieldErrors = ref<FieldErrors<ReplaceEmailInput>>({});

function openUser(userId: number): void
{
    openUserId.value = openUserId.value === userId ? null : userId;
    replaceForm.email = '';
    replaceForm.emailVerified = false;
    replaceForm.invalidateSessions = true;
    replaceForm.notifyPreviousAddress = true;
    replaceFieldErrors.value = {};
    impersonationForm.reason = '';
    impersonationFieldErrors.value = {};
}

async function replaceEmail(userId: number): Promise<void>
{
    isBusy.value = true;
    replaceFieldErrors.value = {};
    notice.value = null;
    problem.value = null;

    try
    {
        const response = await client.post<UserJson, ReplaceEmailInput>('/action/admin/users/email', {
            userId: userId,
            email: replaceForm.email,
            emailVerified: replaceForm.emailVerified,
            invalidateSessions: replaceForm.invalidateSessions,
            notifyPreviousAddress: replaceForm.notifyPreviousAddress,
        });

        if (response.ok === false)
        {
            replaceFieldErrors.value = response.error.fields;

            return;
        }

        notice.value = `That user's email address is now ${response.data.email}.`;
        openUserId.value = null;

        await readUsers();
    }
    catch (replaceError)
    {
        problem.value = 'The email address could not be replaced.';
        console.error('The admin page could not post to /action/admin/users/email.', replaceError);
    }
    finally
    {
        isBusy.value = false;
    }
}

// --- Signing in as a user, for support

const impersonationForm = reactive({ reason: '' });
const impersonationFieldErrors = ref<FieldErrors<StartImpersonationInput>>({});

async function signInAs(userId: number): Promise<void>
{
    isBusy.value = true;
    impersonationFieldErrors.value = {};
    notice.value = null;
    problem.value = null;

    try
    {
        const response = await client.post<undefined, StartImpersonationInput>('/action/admin/impersonation', {
            userId: userId,
            reason: impersonationForm.reason,
        });

        if (response.ok === false)
        {
            impersonationFieldErrors.value = response.error.fields;

            return;
        }

        // From here every request acts as the other user. The server says
        // who that is, and how long it may last, for the banner.
        await auth.reload(client);
        await router.push(usersPages.profile);
    }
    catch (signInAsError)
    {
        // The app's rule decides who may sign in as whom: an admin, as
        // anyone who is not one. The server refuses the rest with a 403.
        problem.value = signInAsError instanceof RequestFailedError && signInAsError.status === 403
            ? 'You may not sign in as that user.'
            : 'Signing in as that user did not work.';
        console.error('The admin page could not post to /action/admin/impersonation.', signInAsError);
    }
    finally
    {
        isBusy.value = false;
    }
}
</script>

<template>
    <main class="page">
        <h1>Users</h1>

        <p v-if="listProblem" class="problem">{{ listProblem }}</p>

        <template v-else>
            <p v-if="notice" class="notice">{{ notice }}</p>
            <p v-if="problem" class="problem">{{ problem }}</p>

            <ul class="users">
                <li v-for="user in users" :key="user.id">
                    <div class="user-line">
                        <span>
                            <strong>{{ user.firstName }} {{ user.lastName }}</strong>
                            <span class="muted">
                                · {{ user.email }}
                                · {{ user.isEmailVerified ? 'verified' : 'not verified' }}
                                <template v-if="user.isAdmin"> · admin</template>
                                <template v-if="user.hasPassword === false"> · no password yet</template>
                            </span>
                        </span>
                        <button class="button button-quiet user-open" type="button" @click="openUser(user.id)">
                            {{ openUserId === user.id ? 'Close' : 'Manage' }}
                        </button>
                    </div>

                    <div v-if="openUserId === user.id" class="user-actions">
                        <form @submit.prevent="replaceEmail(user.id)">
                            <h2>Replace their email address</h2>
                            <label class="field">
                                <span class="field-label">New email address</span>
                                <input v-model="replaceForm.email" type="email" name="email">
                                <span v-for="message in replaceFieldErrors.email" :key="message" class="field-error">{{ message }}</span>
                            </label>
                            <label class="tick">
                                <input v-model="replaceForm.emailVerified" type="checkbox">
                                Mark the new address as verified
                            </label>
                            <label class="tick">
                                <input v-model="replaceForm.invalidateSessions" type="checkbox">
                                Sign them out everywhere
                            </label>
                            <label class="tick">
                                <input v-model="replaceForm.notifyPreviousAddress" type="checkbox">
                                Tell the address the account had
                            </label>
                            <button class="button" type="submit" :disabled="isBusy">Replace address</button>
                        </form>

                        <form @submit.prevent="signInAs(user.id)">
                            <h2>Sign in as them</h2>
                            <label class="field">
                                <span class="field-label">Why</span>
                                <input v-model="impersonationForm.reason" type="text" name="reason">
                                <span v-for="message in impersonationFieldErrors.reason" :key="message" class="field-error">{{ message }}</span>
                            </label>
                            <button class="button" type="submit" :disabled="isBusy">Sign in as {{ user.firstName }}</button>
                        </form>
                    </div>
                </li>
            </ul>

            <h2>Create a user</h2>
            <p class="muted">The account is made with no password. Its owner is emailed a link, and chooses their own.</p>

            <form @submit.prevent="createUser">
                <label class="field">
                    <span class="field-label">First name</span>
                    <input v-model="createForm.firstName" type="text" name="firstName">
                    <span v-for="message in createFieldErrors.firstName" :key="message" class="field-error">{{ message }}</span>
                </label>
                <label class="field">
                    <span class="field-label">Last name</span>
                    <input v-model="createForm.lastName" type="text" name="lastName">
                    <span v-for="message in createFieldErrors.lastName" :key="message" class="field-error">{{ message }}</span>
                </label>
                <label class="field">
                    <span class="field-label">Email address</span>
                    <input v-model="createForm.email" type="email" name="email">
                    <span v-for="message in createFieldErrors.email" :key="message" class="field-error">{{ message }}</span>
                </label>
                <button class="button" type="submit" :disabled="isBusy">Create user</button>
            </form>
        </template>

        <p class="page-links">
            <RouterLink :to="usersPages.profile">Back to your profile</RouterLink>
        </p>
    </main>
</template>

<style scoped>
.users {
    margin: 1.5rem 0 0;
    padding: 0;
    list-style: none;
}

.users > li {
    padding: 0.75rem 1rem;
    border: 1px solid #E2E8F0;
    border-radius: 0.75rem;
    background: #FFFFFF;
}

.users > li + li {
    margin-top: 0.5rem;
}

.user-line {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
}

.user-open {
    margin-top: 0;
}

.user-actions {
    margin-top: 0.5rem;
    padding-top: 0.5rem;
    border-top: 1px solid #E2E8F0;
}

.user-actions h2 {
    margin-top: 1rem;
    font-size: 1rem;
}

.tick {
    display: block;
    margin-top: 0.75rem;
}
</style>
