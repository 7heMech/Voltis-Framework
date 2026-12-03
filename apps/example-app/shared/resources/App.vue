<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import ImpersonationBanner from '@modules/Users/resources/components/ImpersonationBanner.vue';
import AuthSetup from '@modules/Users/resources/pages/AuthSetup.vue';
import { auth } from '@shared/resources/auth';
import PageUnavailable from '@shared/resources/components/PageUnavailable.vue';

const route = useRoute();

/**
 * Whether the page's route needs to know who is signed in: its meta has
 * `usesAuth` (a page of signing in itself, such as the sign-in page),
 * `requiresAuth` or `requiresVerifiedEmail`. Such a page cannot work until
 * sign-in is set up and the server has said who is signed in, so until
 * then something else is shown in its place: PageUnavailable when the
 * server could not say, and AuthSetup when sign-in is not set up. Every
 * other page opens as it is.
 */
const pageNeedsToKnowWhoIsSignedIn = computed(() =>
{
    return route.meta.usesAuth === true || route.meta.requiresAuth === true || route.meta.requiresVerifiedEmail === true;
});

const showsLoadFailure = computed(() =>
{
    return pageNeedsToKnowWhoIsSignedIn.value && auth.loadFailure !== null;
});

const showsSetupSteps = computed(() =>
{
    return pageNeedsToKnowWhoIsSignedIn.value && auth.needsSetup;
});

/**
 * A signed-in user whose email address is not verified is told so on every
 * page but the one where they verify it. Reword or remove the banner below
 * to change that.
 */
const showsUnverifiedEmailBanner = computed(() =>
{
    return auth.user !== null && auth.user.isEmailVerified === false && route.path !== usersPages.verifyEmail;
});
</script>

<template>
    <ImpersonationBanner v-if="auth.impersonation" :impersonation="auth.impersonation" />

    <p v-if="showsUnverifiedEmailBanner" class="banner">
        Your email address isn't verified.
        <RouterLink :to="usersPages.verifyEmail">Verify it</RouterLink>
    </p>

    <PageUnavailable v-if="showsLoadFailure" />
    <AuthSetup v-else-if="showsSetupSteps" />
    <RouterView v-else />
</template>
