// Series folders checklist (Settings → Library). A checked folder is a
// series: it gets a .library marker. Checking a folder checks its
// descendants; unchecking it unchecks its descendants and its ancestors (a
// series includes its subfolders). Relations come from the relative paths,
// not the list order.

import type { FolderEntry } from './types';

const parts = (folder: FolderEntry) => folder.relativePath.split(/[\\/]/).filter(Boolean);

/** Whether `inner` is inside `outer` (strictly) */
function isInside(inner: FolderEntry, outer: FolderEntry): boolean {
  const a = parts(inner);
  const b = parts(outer);
  return a.length > b.length && b.every((part, i) => a[i] === part);
}

function descendants(folders: FolderEntry[], index: number): number[] {
  return folders.flatMap((f, i) => (isInside(f, folders[index]) ? [i] : []));
}

function ancestors(folders: FolderEntry[], index: number): number[] {
  return folders.flatMap((f, i) => (isInside(folders[index], f) ? [i] : []));
}

/** The checked paths after toggling folders[index] */
export function toggleFolder(folders: FolderEntry[], checked: ReadonlySet<string>, index: number): Set<string> {
  const next = new Set(checked);
  const folder = folders[index];
  if (!folder) return next;
  if (!checked.has(folder.path)) {
    next.add(folder.path);
    for (const i of descendants(folders, index)) next.add(folders[i].path);
  } else {
    next.delete(folder.path);
    for (const i of descendants(folders, index)) next.delete(folders[i].path);
    for (const i of ancestors(folders, index)) next.delete(folders[i].path);
  }
  return next;
}

/** Markers to write and remove to go from `saved` to `checked` */
export function markerChanges(saved: readonly string[], checked: ReadonlySet<string>) {
  return {
    toAdd: [...checked].filter((p) => !saved.includes(p)),
    toRemove: saved.filter((p) => !checked.has(p)),
  };
}
