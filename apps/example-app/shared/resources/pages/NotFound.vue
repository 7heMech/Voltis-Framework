<template>
    <main class="page not-found">
        <p class="not-found-status">404</p>
        <h1>Page not found</h1>
        <p>There is no page at this address.</p>
        <RouterLink :to="{ name: 'calendar.index' }">Back to the calendar</RouterLink>
    </main>
</template>

<style scoped>
.not-found {
    text-align: center;
}

.not-found-status {
    margin: 0;
    font-size: 0.875rem;
    font-weight: 600;
    letter-spacing: 0.2em;
    color: #64748B;
}
</style>
