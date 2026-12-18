<script>
  // FluxPeer octagon mesh mark adapted to Titanium monochrome currentColor.
  let { size = 26 } = $props()
</script>

<svg width={size} height={size} viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <path d="M 32 9 L 48.3 15.7 L 55 32 L 48.3 48.3 L 32 55 L 15.7 48.3 L 9 32 L 15.7 15.7 Z" stroke="currentColor" stroke-width="2.3" stroke-linejoin="round" opacity="0.55" />
  <path d="M 32 9 L 32 55 M 48.3 15.7 L 15.7 48.3 M 55 32 L 9 32 M 48.3 48.3 L 15.7 15.7" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.35" />
  <circle cx="32" cy="9" r="3.6" fill="currentColor" />
  <circle cx="48.3" cy="15.7" r="3.6" fill="currentColor" />
  <circle cx="55" cy="32" r="3.6" fill="currentColor" />
  <circle cx="48.3" cy="48.3" r="3.6" fill="currentColor" />
  <circle cx="32" cy="55" r="3.6" fill="currentColor" />
  <circle cx="15.7" cy="48.3" r="3.6" fill="currentColor" />
  <circle cx="9" cy="32" r="3.6" fill="currentColor" />
  <circle cx="15.7" cy="15.7" r="3.6" fill="currentColor" />
  <circle cx="32" cy="32" r="5" fill="var(--rf-info, currentColor)" />
</svg>
