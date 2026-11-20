<template>
    <main class="not-found">
        <p class="not-found-status">404</p>
        <h1>Page not found</h1>
        <p>There is no page at this address.</p>
        <RouterLink to="/">Back to the start</RouterLink>
    </main>
</template>

<style scoped>
.not-found {
    max-width: 32rem;
    margin: 0 auto;
    padding: 6rem 1.5rem;
    text-align: center;
    color: #0F172A;
}

.not-found-status {
    margin: 0;
    font-size: 0.875rem;
    font-weight: 600;
    letter-spacing: 0.2em;
    color: #64748B;
}

.not-found h1 {
    margin: 0.5rem 0 0.75rem;
    font-size: 2rem;
    line-height: 1.2;
}

.not-found a {
    color: #3B82F6;
}
</style>
