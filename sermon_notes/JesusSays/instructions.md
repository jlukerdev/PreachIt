# Sermon Notes — Generation Instructions

Transform a sermon transcript into polished, shareable notes for congregation use.

**Church:** Oak Grove Baptist Church in Grapeland, TX

**Pastor:** Josh Luker

**Outputs per sermon:**

1. Printable PDF — minimal, single page
2. Sermon notes HTML — modern, mobile-first
3. Updated series index (`index.html`)

---

Use a JSON file in the folder to track the sermons that have been handled: by Name, Number and Preached Date.

---

## Step 1 — Select Transcript

Connect to Otter.AI using the MCP Server. List all transcripts in the **Sermons** folder as a numbered list with title and date. Label unprocessed ones:

```
[RECOMMENDED] 3. Grace That Overcomes — May 18, 2026
```

Wait for the user to confirm before proceeding.

Ask the user to verify the Sermon Title and Preached Date.

---

## Step 2 — Collect YouTube Link

Fetch the playlist at:
`https://youtube.com/playlist?list=PLLg6RbbogBq0MkhpnnxnJu6zArZPJxJqP&si=qvRPuKB4w627AcI3`

If the specific video link cannot be determined automatically, ask the user to provide it. Do not proceed until you have it.

---

## Step 3 — Extract Content

Read the full transcript. Extract:

**A. Sermon Title** — as spoken, or inferred from the opening.

**B. Major Points (3-4 max)** — use the preacher's own language. Note which scriptures he associated with each point.

**C. Challenges** — direct calls to action or imperatives given to the congregation.

**D. Questions from the Message** — genuine pastoral questions the preacher directed at the listener to wrestle with or take home. Typically 2–4. Verbatim or near-verbatim.

**E. Any hard-hitting quote-lines.** At most 1 or 2. Use direct quotes. Include only in the HTML output, with emphasized quote formatting.

Exclude: rhetorical questions, questions the preacher immediately answered, questions directed at no one in particular.

---

## Output 1 — PDF

Single printed page. Letter size.

**Fonts:** Times-Roman 11pt body · Times-Bold 11pt point titles · Times-Italic 10pt scripture · Helvetica-Bold 9pt section headers · Helvetica 10pt date/church line

**Margins:** 0.6" left/right · 0.65" top/bottom

**Spacing:**
- Body leading: 15pt · `spaceAfter`: 6pt
- Bullets: 15pt leading · `spaceAfter`: 4pt
- Scripture lines: `spaceAfter`: 4pt
- Section headers: `spaceBefore`: 12pt · `spaceAfter`: 6pt
- Column subheads: `spaceAfter`: 5pt
- HR under header block: `spaceAfter`: 8pt
- HR above two-column section: `spaceBefore`: 6pt · `spaceAfter`: 8pt
- Bullets: `leftIndent=0` · `bulletIndent=0`

**Layout:**
```
[Series Name — Times-Italic, 11pt, muted gray]
[Sermon Title — Times-Bold, 20pt]
[Date · Church — Helvetica, 10pt, muted]
────────────────────────────────
SERMON POINTS

[Point Title — Times-Bold, 11pt]
[Scripture — Times-Italic, 10pt, accent red #8B2020]
[Description — Times-Roman, 11pt]

(× 3 points)

────────────────────────────────
CHALLENGES (left col)     QUESTIONS FROM THE MESSAGE (right col)
• ...                     • ...
```

Two columns separated by a light vertical rule. Both use `•` bullets, 11pt, 15pt leading, 4pt spaceAfter, no indent. Right column = only genuine pastoral questions from the preacher — no AI-generated questions.

No standalone Scripture References section. Scriptures appear only under each point title.

**Filename:** `[YYYYMMDD]-[SermonSlug].pdf`

---

## Output 2 — Sermon Notes HTML

**Design tokens:**
- Accent: `#8B2020` · Gold: `#b8972a` · BG: `#f9f7f4` · Surface: `#ffffff`
- Text: `#1a1a1a` · Muted: `#6b6b6b` · Border: `#e8e3dc`
- Fonts: DM Serif Display (headings) · DM Sans (body)
- Max content width: `720px` · Mobile-first responsive

**Layout:**
```
[Top nav: ← All Sermons (back link only — no church name)]

[Header card]
  [Series eyebrow: "Jesus Says" — DM Serif Display italic, muted, ~15px]
  [Sermon Title — DM Serif Display, large]
  [Date · Pastor name]
  [▶ Watch Sermon button | Full Playlist button]
  [link to open the PDF file]

SERMON POINTS
  [Point title — DM Serif Display, ~19px]
  [Scripture — gold pill tags]
  [Description]

CHALLENGES
  [→ prefixed list]

WHAT DOES THIS MEAN FOR ME?
  From the Message: [pastoral questions — DM Sans, gray left border]
  For Further Reflection: [up to 3 AI questions — DM Sans italic, gold left border]

[Footer: empty — no nav links]
```

**Rules:**
- No banner image on sermon notes page
- Top nav contains only the ← All Sermons back link — no church name
- Series eyebrow = "Jesus Says" only — no subtitle, no sermon number
- No standalone Scripture References section
- No "Point One / Two / Three" labels
- Reflection questions: DM Sans 16px / 400 weight / 1.6 line-height — never DM Serif Display
- Both YouTube video link and playlist link must be present
- Footer has no nav links (no "Back to All Sermons", no playlist link)

**Filename:** `[YYYYMMDD]-[SermonSlug].html`

---

## Output 3 — Series Index (`index.html`)

Overwrite on every sermon.

**Layout:**
```
[No top nav / header bar]

[Banner image: banner.png file — inside .content-wrap, content-width only]

[Tagline — muted body text ~14px, light bottom border:]
"A deep look at the direct teachings of Jesus Christ — the words He
spoke, what He commanded, and what they mean for how we live today."

[Sermon cards — earliest first]
  [Date — gold small caps]
  [Title — DM Serif Display, linked or grayed "Notes coming soon"]

[Footer: Watch Full Series on YouTube (link only — no church name)]
```

**Rules:**
- No top nav / header bar on the index page
- Below the banner: only the tagline — no series title, no church name, no card, no divider labels
- No sermon number labels on cards
- No PDF links
- Entire sermon card is clickable and navigates to the sermon notes HTML page
- Sermon cards are ordered **earliest first** (oldest sermon at top, newest at bottom)
- Footer contains only the YouTube playlist link — no church name text

**Filename:** `index.html`

---

## HTML Formatting Notes

These decisions were established in Sermon #1 and must be preserved in all future sermon notes HTML files for consistency.

**Button row (header card):**
- Primary button: `class="btn btn-primary"` — dark red (`var(--accent)`) background, white text, Watch Sermon
- Secondary button: `class="btn btn-secondary"` — transparent background, border, Full Playlist
- PDF link: plain text link directly below the btn-row, using class `pdf-link` — small (0.82rem), muted color, underlined, with a `↓` prefix. Example: `↓ Print / Save Notes (PDF)`

**Section labels** (`class="section-label"`): 0.7rem, Helvetica-Bold, uppercase, 0.12em letter-spacing, muted, with a bottom border — used above every major section.

**Sermon point titles** (`class="point-title"`): DM Serif Display, 1.2rem — NOT DM Sans.

**Scripture tags** (`class="scripture-tag"`): gold pill tags with `#fdf6e3` background, `#e6d595` border. Each reference gets its own tag.

**Challenge list** (`class="challenge-list"`): `→` arrow prefix in `var(--accent)` red, separated by light bottom borders.

**Pastoral questions** (From the Message): `class="pastoral-question"` — DM Sans 1rem, gray left border (`var(--border)`), white background card.

**Further reflection questions**: `class="further-question"` — DM Sans 1rem italic, muted text, gold left border (`var(--gold)`), white background card.

**Meta line format**: `[Date] · [Pastor Name] · [Church Name, City, TX]`

---

## Quality Checklist

- [ ] Scriptures only under each point — no standalone section
- [ ] No "Point One / Two / Three" labels
- [ ] No banner image on sermon notes HTML
- [ ] Series eyebrow = "Jesus Says" only
- [ ] Sermon doc top nav: back link only — no church name
- [ ] Sermon doc footer: empty — no nav links
- [ ] Index: no top nav bar
- [ ] Index: banner inside content column; tagline immediately below
- [ ] Index: no series title block, no church info, no divider labels
- [ ] Index: entire sermon card is clickable (navigates to sermon notes)
- [ ] Index: footer has YouTube playlist link only — no church name
- [ ] Reflection questions: DM Sans only
- [ ] PDF fits one page · margins 0.6"/0.65" · no bullet indentation
- [ ] PDF right column = only genuine pastoral questions
- [ ] YouTube video + playlist links present in HTML
- [ ] Mobile-responsive HTML
- [ ] Filenames: `[YYYYMMDD]-[slug]` convention

---

## File Organization

```
/SermonNotes/
  index.html
  banner.png
  [YYYYMMDD]-[slug].html
  [YYYYMMDD]-[slug].pdf
```

---

## Tone

Write for congregation members, not theologians. Clear, accessible, warm. Reflect the preacher's voice. Someone who missed it should feel oriented; someone who attended should feel equipped to reflect further.
