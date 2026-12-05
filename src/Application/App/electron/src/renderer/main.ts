import './styles/tokens.css';
import './styles/base.css';
import { mount } from 'svelte';
import { initTheme } from './lib/stores/theme.svelte';
import App from './App.svelte';

// Before the first render, so nothing paints in the wrong theme
initTheme();

const app = mount(App, { target: document.getElementById('app')! });

export default app;
