<script lang="ts">
	import { page } from '$app/state';
</script>

<svelte:head>
	<title>Mieterportal | mietkartei</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="narrow">
	<h1>Mieterportal</h1>
	<p>{page.error?.message || 'Diese Seite ist nicht verfügbar.'}</p>
	<p class="muted">
		Falls der Link abgelaufen oder gesperrt ist, wenden Sie sich bitte an Ihren Vermieter.
	</p>
</div>
