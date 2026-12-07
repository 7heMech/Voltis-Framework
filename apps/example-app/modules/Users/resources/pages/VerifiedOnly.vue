<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { EmailUnverifiedError } from 'voltis/client';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { client } from '@shared/resources/client';

// A page only a user with a verified email address can see.
//
// Two things keep everyone else out, and they end the same way, on the
// verify page:
//
// - Its route, in resources/routes.ts, has `requiresVerifiedEmail`, so the
//   Vue router sends a user whose address is not verified away before the
//   page opens.
// - What it reads is behind RequireVerifiedEmailMiddleware on the server.
//   That is the protection. A request it refuses is answered with a 403,
//   which the client every page shares turns into a move to the verify
//   page: take the route's `requiresVerifiedEmail` out to see it happen.

const verifiedEmail = ref<string | null>(null);
const problem = ref<string | null>(null);

onMounted(async () =>
{
    try
    {
        const { data } = await client.get<{ readonly email: string }>('/data/users/verified-only');

        verifiedEmail.value = data.email;
    }
    catch (readError)
    {
        // The client has already sent the page to the verify page.
        if (readError instanceof EmailUnverifiedError)
        {
            return;
        }

        problem.value = 'This page could not be loaded.';
        console.error('The page could not read /data/users/verified-only.', readError);
    }
});
</script>

<template>
    <main class="page">
        <h1>Verified addresses only</h1>

        <p>You can only see this page with a verified email address.</p>

        <p v-if="verifiedEmail" class="notice">
            The server read this for you because <strong>{{ verifiedEmail }}</strong> is verified.
        </p>
        <p v-if="problem" class="problem">{{ problem }}</p>

        <p class="page-links">
            <RouterLink :to="usersPages.profile">Back to your profile</RouterLink>
        </p>
    </main>
</template>
