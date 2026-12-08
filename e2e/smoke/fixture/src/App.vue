<script setup lang="ts">
import { ref } from 'vue';

const count = ref(0);
</script>

<template>
    <button class="button" @click="count++">Clicked {{ count }} times</button>
</template>

<style scoped>
.button {
    font-weight: bold;
}
</style>
