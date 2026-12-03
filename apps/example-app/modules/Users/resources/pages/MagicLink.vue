<script setup lang="ts">
import { reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { FieldErrors } from 'voltis/client';
import type { SendSignInLinkInput } from '@modules/Users/Interface/Requests/SendSignInLinkInput';
import type { UseSignInLinkInput } from '@modules/Users/Interface/Requests/UseSignInLinkInput';
import type { UserJson } from '@modules/Users/Interface/Resources/UserJson';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { auth } from '@shared/resources/auth';
import { client } from '@shared/resources/client';

// Signing in with a link sent by email. The page does two things: opened
// by hand, it asks for an address and has a link mailed to it. Opened from
// the link, it shows one button, which signs the person in.
//
// The button is there on purpose. Mail programs open the links in an email
// to check them, so a link that signed its opener in by itself would be
// used up before the person saw it.

const route = useRoute();
const router = useRouter();

// The link's token is read from the address once, then taken out of it, so
// it does not stay in the browser's history.
const token = typeof route.query.token === 'string' ? route.query.token : '';

void router.replace({ path: route.path });

const form = reactive({ email: '' });
const sendFieldErrors = ref<FieldErrors<SendSignInLinkInput>>({});
const wasAskedFor = ref(false);
const linkErrors = ref<readonly string[]>([]);
const problem = ref<string | null>(null);
const isSending = ref(false);

async function sendLink(): Promise<void>
{
    isSending.value = true;
    sendFieldErrors.value = {};
    problem.value = null;

    try
    {
        const response = await client.post<undefined, SendSignInLinkInput>('/action/users/sign-in/link', { email: form.email });

        if (response.ok === false)
        {
            sendFieldErrors.value = response.error.fields;

            return;
        }

        // The server answers the same for every address, so this page does too.
        wasAskedFor.value = true;
    }
    catch (sendError)
    {
        problem.value = 'We could not take that request just now. Try again.';
        console.error('The magic link page could not post to /action/users/sign-in/link.', sendError);
    }
    finally
    {
        isSending.value = false;
    }
}

async function signInWithLink(): Promise<void>
{
    isSending.value = true;
    linkErrors.value = [];
    problem.value = null;

    try
    {
        const response = await client.post<UserJson, UseSignInLinkInput>('/action/users/sign-in/link/use', { token: token });

        if (response.ok === false)
        {
            // A link that no longer works is the server's answer about the token.
            linkErrors.value = response.error.fields.token ?? [response.error.message];

            return;
        }

        auth.setUser(response.data);

        await router.push(usersPages.home);
    }
    catch (signInError)
    {
        problem.value = 'We could not sign you in just now. Try again.';
        console.error('The magic link page could not post to /action/users/sign-in/link/use.', signInError);
    }
    finally
    {
        isSending.value = false;
    }
}
</script>

<template>
    <main class="page">
        <h1>Sign in with a link</h1>

        <!-- Opened from an emailed link: one button, which signs the person in. -->
        <template v-if="token !== ''">
            <p>This link signs you in to your account on this device.</p>
            <button class="button" type="button" :disabled="isSending" @click="signInWithLink">Sign in</button>
            <p v-for="message in linkErrors" :key="message" class="problem">{{ message }}</p>
        </template>

        <p v-else-if="wasAskedFor" class="notice">
            If that address has an account with a verified email address, we've emailed it a link. It works for a few
            minutes. Check your spam folder too.
        </p>

        <form v-else @submit.prevent="sendLink">
            <p class="muted">Enter your email address and we'll send you a link that signs you in, with no password.</p>
            <label class="field">
                <span class="field-label">Email address</span>
                <input v-model="form.email" type="email" name="email" autocomplete="username">
                <span v-for="message in sendFieldErrors.email" :key="message" class="field-error">{{ message }}</span>
            </label>
            <button class="button" type="submit" :disabled="isSending">Email me a link</button>
        </form>

        <p v-if="problem" class="problem">{{ problem }}</p>

        <p class="page-links">
            <RouterLink :to="usersPages.signIn">Sign in with a password</RouterLink>
        </p>
    </main>
</template>
