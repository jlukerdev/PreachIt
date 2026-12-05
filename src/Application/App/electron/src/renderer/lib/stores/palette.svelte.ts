// The ⌘K search palette: open from anywhere (the shortcut, the top bar's
// search button). App.svelte renders it.

export const palette = $state({ open: false });

export function openPalette() {
  palette.open = true;
}

export function closePalette() {
  palette.open = false;
}
