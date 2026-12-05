// The resolved theme. Main sets nativeTheme.themeSource from the Appearance
// setting, which is what prefers-color-scheme reports here; this mirrors it
// onto <html data-theme>, where tokens.css picks it up.

const query = () => window.matchMedia('(prefers-color-scheme: dark)');

export const theme = $state({ resolved: 'dark' as 'dark' | 'light' });

function apply(dark: boolean) {
  theme.resolved = dark ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme.resolved;
}

export function initTheme() {
  const media = query();
  apply(media.matches);
  media.addEventListener('change', (event) => apply(event.matches));
}
