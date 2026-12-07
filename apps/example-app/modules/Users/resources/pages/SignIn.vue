<script setup lang="ts">
import { reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { FieldErrors } from 'voltis/client';
import type { SignInInput } from '@modules/Users/Interface/Requests/SignInInput';
import type { UserJson } from '@modules/Users/Interface/Resources/UserJson';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { auth, pathFromNext } from '@shared/resources/auth';
import { client } from '@shared/resources/client';

const route = useRoute();
const router = useRouter();

const form = reactive({ email: '', password: '' });
const fieldErrors = ref<FieldErrors<SignInInput>>({});
const problem = ref<string | null>(null);
const isSending = ref(false);

/** Where a signed-in user goes from here: the page they asked for, or the home page. */
function pageAfterSignIn(): string
{
    return pathFromNext(route.query.next, usersPages.home);
}

// A signed-in user has no use for this page.
if (auth.user !== null)
{
    void router.replace(pageAfterSignIn());
}

async function signIn(): Promise<void>
{
    isSending.value = true;
    fieldErrors.value = {};
    problem.value = null;

    try
    {
        const response = await client.post<UserJson, SignInInput>('/action/users/sign-in', {
            email: form.email,
            password: form.password,
        });

        if (response.ok === false)
        {
            // A sign-in that fails has one answer, whatever the reason,
            // which the server files under the email field.
            fieldErrors.value = response.error.fields;

            return;
        }

        auth.setUser(response.data);

        await router.push(pageAfterSignIn());
    }
    catch (signInError)
    {
        problem.value = 'We could not sign you in just now. Try again.';
        console.error('The sign-in page could not post to /action/users/sign-in.', signInError);
    }
    finally
    {
        isSending.value = false;
    }
}
</script>

<template>
    <main class="page">
        <h1>Sign in</h1>

        <form @submit.prevent="signIn">
            <label class="field">
                <span class="field-label">Email address</span>
                <input v-model="form.email" type="email" name="email" autocomplete="username">
                <span v-for="message in fieldErrors.email" :key="message" class="field-error">{{ message }}</span>
            </label>
            <label class="field">
                <span class="field-label">Password</span>
                <input v-model="form.password" type="password" name="password" autocomplete="current-password">
                <span v-for="message in fieldErrors.password" :key="message" class="field-error">{{ message }}</span>
            </label>
            <button class="button" type="submit" :disabled="isSending">Sign in</button>
        </form>

        <p v-if="problem" class="problem">{{ problem }}</p>

        <p class="page-links">
            <RouterLink :to="usersPages.forgotPassword">Forgotten your password?</RouterLink>
            ·
            <RouterLink :to="usersPages.magicLink">Sign in with an emailed link</RouterLink>
            ·
            <RouterLink :to="usersPages.signUp">Create an account</RouterLink>
        </p>
    </main>
</template>
