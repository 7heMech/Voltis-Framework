<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue';
import { useRoute } from 'vue-router';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { auth } from '@shared/resources/auth';
import PageUnavailable from '@shared/resources/components/PageUnavailable.vue';
import { uncaughtErrors } from '@shared/resources/UncaughtErrors';

const route = useRoute();

/**
 * The set-up guide, which lists what is left to do before sign-in works,
 * is for the developer. A production build has Vite write
 * import.meta.env.DEV as false, so AuthSetupGuide is null and the import
 * below is dropped as code that can never run: AuthSetupGuide.vue is left
 * out of the built files, and none of it reaches a visitor's browser.
 *
 * TODO (before launch): once sign-in is set up, delete the set-up guide:
 * in this file, AuthSetupGuide, showsSetupSteps and the line that shows
 * it. AuthSetupGuide.vue, in modules/Users/resources/pages/, lists every
 * piece.
 */
const AuthSetupGuide = import.meta.env.DEV
    ? defineAsyncComponent(() => import('@modules/Users/resources/pages/AuthSetupGuide.vue'))
    : null;

/**
 * Whether the page's route needs to know who is signed in: its meta has
 * `usesAuth` (a page of signing in itself, such as the sign-in page),
 * `requiresAuth` or `requiresVerifiedEmail`. Such a page cannot work until
 * the server has said who is signed in, so until then something else is
 * shown in its place: PageUnavailable when the server could not say, and,
 * in a development build, AuthSetupGuide when sign-in is not set up yet.
 * Every other page opens as it is.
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
    return AuthSetupGuide !== null && pageNeedsToKnowWhoIsSignedIn.value && auth.needsSetup;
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

/**
 * Starts the page again from the server, which the banner for an error no
 * code caught offers (shared/resources/UncaughtErrors.ts).
 */
function reloadPage(): void
{
    window.location.reload();
}
</script>

<template>
    <p v-if="uncaughtErrors.hasOccurred" class="banner banner-error" role="alert">
        Something went wrong on this page.
        <button class="banner-button" type="button" @click="reloadPage">Reload the page</button>
    </p>

    <p v-if="showsUnverifiedEmailBanner" class="banner">
        Your email address isn't verified.
        <RouterLink :to="usersPages.verifyEmail">Verify it</RouterLink>
    </p>

    <PageUnavailable v-if="showsLoadFailure" />
    <component :is="AuthSetupGuide" v-else-if="showsSetupSteps" />
    <RouterView v-else />
</template>
