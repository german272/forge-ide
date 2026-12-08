<script lang="ts">
    let count = $state(0);
    const double = $derived(count * 2);
</script>

<button class="rounded px-4 py-2" onclick={() => count++}>
    {count} × 2 = {double}
</button>
