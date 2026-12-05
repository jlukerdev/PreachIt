import type { Component } from 'svelte';

/** A Lucide icon component (@lucide/svelte/icons/*), as passed to Button, EmptyState, … */
export type IconComponent = Component<{ size?: number | string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
