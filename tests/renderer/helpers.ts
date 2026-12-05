// Paths shared by the renderer tests.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const APP = path.join(REPO, 'src/Application/App/electron');
export const RENDERER = path.join(APP, 'src/renderer');
