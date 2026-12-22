// Choosing the library folder (Settings › Library and the first-run setup):
// a managed library is opened, an empty folder gets a new library once the
// user agrees, and any other folder is refused with the reason. An older
// library or a folder of sermons can be reorganized instead (`organize`).

import { bridge, db } from './api';
import { adoptConfig } from './stores/app.svelte';
import { confirm } from './stores/dialogs.svelte';
import { sentence } from './format';
import type { LibraryFolderInfo } from './types';

/** Why a folder can't be the library, or null if it can (kind 'library' or 'empty') */
export function folderProblem(info: LibraryFolderInfo): { title: string; message: string } | null {
  switch (info.kind) {
    case 'library':
    case 'empty':
      return null;
    case 'old-library':
      return {
        title: 'This library has the older structure',
        message:
          'Preach It now keeps libraries in a structure of its own. It can copy this one into a new folder in that structure, with everything it knows about your sermons. This folder isn’t changed.',
      };
    case 'unusable':
      return { title: 'The library in this folder can’t be opened', message: sentence(info.error ?? 'Its database can’t be read') };
    case 'incomplete':
      return {
        title: 'The library’s database isn’t here yet',
        message:
          'This looks like a Preach It library, but its database is missing. If the folder is synced, for example by OneDrive, wait until it has finished and choose it again.',
      };
    case 'inside':
      return { title: 'This folder is inside another library', message: `Choose ${info.parent} itself, or a folder outside it.` };
    case 'missing':
      return { title: 'This folder isn’t there', message: 'Choose another folder.' };
    case 'unreadable':
      return { title: 'This folder can’t be read', message: sentence(info.error ?? 'Choose another folder') };
    default:
      return {
        title: 'This folder isn’t a Preach It library',
        message: 'If it holds your sermons, Preach It can copy them into a new library in another folder. This folder isn’t changed.',
      };
  }
}

export type ChosenLibrary =
  | { kind: 'opened'; sermons: number }
  | { kind: 'created' }
  /** organize: the folder, when it can be reorganized */
  | { kind: 'refused'; title: string; message: string; organize?: string };

/** Ask for a folder, then open the library in it or make one. null: the user changed their mind */
export async function chooseLibraryFolder(): Promise<ChosenLibrary | null> {
  let creating = false;
  try {
    const folder = await bridge().selectFolder('Choose your library folder');
    if (!folder) return null;
    const info = await db.inspectLibraryFolder(folder);
    const problem = folderProblem(info);
    if (problem) {
      const organize = info.kind === 'old-library' || info.kind === 'other' ? folder : undefined;
      return { kind: 'refused', ...problem, organize };
    }
    if (info.kind === 'library') {
      await adoptConfig(await db.openLibrary(folder));
      return { kind: 'opened', sermons: info.sermons ?? 0 };
    }
    const ok = await confirm({
      title: 'Create a new library here?',
      message: `${folder} is empty. Preach It will put a library database and an Inbox folder in it. If you expected your library to be here, cancel: it may not have finished syncing.`,
      confirmLabel: 'Create library',
    });
    if (!ok) return null;
    creating = true;
    await adoptConfig(await db.createLibrary(folder));
    return { kind: 'created' };
  } catch (e) {
    return {
      kind: 'refused',
      title: creating ? 'The library couldn’t be created' : 'The library couldn’t be opened',
      message: sentence((e as Error).message),
    };
  }
}
