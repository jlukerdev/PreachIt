// Where a scripture reference leads: the Scriptures view's passage, book or
// chapter page. Every reference shown in the app links through these, so a
// reference anywhere opens the sermons on that passage (§3.4).

import { href } from './router.svelte';

type Extra = { sermon?: number | null };

/** A passage typed or cited ("Romans 8:28-30", "Psalm 51:2; Psalm 51:7") */
export function passageHref(reference: string, extra: Extra = {}): string {
  return href('/scriptures/passage', { q: reference, sermon: extra.sermon });
}

export function bookHref(bookId: number, extra: Extra = {}): string {
  return href(`/scriptures/${bookId}`, { sermon: extra.sermon });
}

export function chapterHref(bookId: number, chapter: number, extra: Extra = {}): string {
  return href(`/scriptures/${bookId}/${chapter}`, { sermon: extra.sermon });
}

/**
 * The page for parsed references: a whole book or chapter has its own page
 * (with the chapter strip and verse ribbon); anything else is a passage.
 * Whole books and chapters are recognised by their display ("Romans",
 * "Romans 8"), which is how the parser writes them.
 */
export function pageForRefs(refs: Array<{ bookId: number; book: string; chapterStart: number; display: string }>): string {
  if (refs.length === 1) {
    const [ref] = refs;
    if (ref.display === ref.book) return bookHref(ref.bookId);
    if (ref.display === `${ref.book} ${ref.chapterStart}`) return chapterHref(ref.bookId, ref.chapterStart);
  }
  return passageHref(refs.map((r) => r.display).join('; '));
}
