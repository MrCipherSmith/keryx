---
name: folio
description: |
  Use when the user wants a folio (фолио): a beautiful self-contained HTML page made to be read,
  shared or exported to PDF, such as a report, comparison, explainer, plan, brief or data summary.
  Writes one offline .html file with its own typefaces, light and dark themes and print styles,
  against generic AI design (не нейрослоп), and checks the render and the PDF.
  NOT for: screens or components of the product (ui-craft), a visual concept saved in DESIGN.md
  (ui-direction), or Markdown documentation (autodoc-writer).
triggers:
  - "folio"
  - "фолио"
  - "html report"
  - "shareable html"
  - "красивая html страница"
  - "отчёт в html"
  - "/folio"
metadata:
  author: "MrCipherSmith"
  version: "1.0.0"
  origin: "authored"
  category: "quality"
  compatible_harnesses: "cursor,codex,zed,opencode,claude"
license: "MIT"
---

# Folio — one page, made for its reader

A folio is a single HTML file somebody opens, reads and passes on. It has no project styling to
hide behind, so without a decision it comes out as the average page. Read
`.metaproject/rules/core/ui-anti-slop.mdc` first: its tells and thresholds apply here. This skill adds what a
folio needs on top.

## Limits of the viewer

- Path: `.keryx/folios/<short-slug>.html` in the project, one UTF-8 file, at most 8 MiB.
  `<title>` is its name in the list.
- No network: styles, scripts, images and fonts are inside the file. No CDN, `fetch`, iframes,
  workers, `eval`.
- Sandboxed: browser storage and cookies throw; dialogs, popups, downloads and form submits do
  nothing. State lives in memory. External links do not open, so print the address as text.
- It opens in a side panel: about 360 px wide up to a full window, light and dark.
- The PDF is the printed page, A4 and always light. Its text is about 680 px wide, so write phone
  rules as `@media screen and (max-width: …)`, or paper gets the phone layout. What sits behind a tab, an accordion or a hover is lost there.

Start from `references/base.css` (next to this file). It covers theme, print and overflow, and it
has no look on purpose.

## 1. Decide before code

Write these six lines as an HTML comment inside `<head>`. Later edits keep to them.

| Line | Decide |
|---|---|
| Reader | who opens it, and the one question they come with |
| Answer | that answer in one sentence; it goes on the first screen, in the largest type or drawing |
| Model | a real printed or physical thing from this subject's world that already solves this reading problem: a timetable, a parts list, a tide table, a score sheet, a seed packet. Take its **structure**, not its costume: no fake paper, stamps or torn edges |
| Type | one or two families, and the property of this text that asks for them |
| Colour | where the colour comes from in the subject, and the **area** it covers: a coloured ground, a full-width field behind the Big thing, or filled shapes in the drawing. One hue leads; others only when each names a thing in the data |
| Big thing | the one element that takes a third of the first screen or more. When the subject has a structure, a sequence or quantities, it is a drawing of them, made for this page |

Order of authority: the look the user named, then `DESIGN.md` when the folio speaks for that
product, then your own decision. Previous folios in the folder show what not to repeat.

If the lines would fit a page on another subject, the Model line is too general. Change it.

## 2. The defaults to refuse

Pages made without this skill came out interchangeable. Each row is something they did.

| Default | Instead |
|---|---|
| System sans, because fonts cannot load | Embed real ones (section 3) |
| A barely tinted off-white ground (`#F7F6F2`, `#F7F7F4`) with a deep green or teal accent | A ground whose colour a person would name, or true white |
| True white, black text, and one accent used only for small labels and lines. Correct, and dry | Keep it for a reference page people scan daily. Elsewhere give the colour an area |
| A full-width coloured band with the title, then a white page below it | Fine once. If an earlier folio here opens that way, let the colour be the whole ground, a column, or the drawing itself |
| Numbers with a before and an after left in table cells | Draw the change at its real scale, and keep the exact figures beside it |
| Every item in a bordered rounded box, boxes inside boxes | Type, alignment, space and one rule separate things. A box means "this is a separate object" |
| Every section has the same heading, the same gap and the same weight | The answer gets several times the space of a footnote. Minor facts become one compact list |
| One narrow column at 1280 px with empty sides | Use the width: notes, figures or labels beside the text. Reading text stays at 60–75 characters |
| The same fact in a summary, a diagram, a table and a closing section | Each fact once, in the form that shows it best |
| A row of boxes with arrows for a two-step process | A sentence |
| Ten text sizes a pixel apart | At most five, clearly different; the largest at least 3× body on wide screens |
| On a phone, a comparison table becomes a stack that repeats every option name under every criterion | Keep the table in its own scroller with a fixed first column, or regroup it by option |
| A monospace line "version · date · product" above the title | A normal sentence, or leave it out |

Refusing a default does not license the next one: cream with a high-contrast serif and
terracotta, near-black with one neon, or a fake newspaper.

## 3. Typefaces

```bash
bun <this skill>/scripts/embed-fonts.mjs page.html "Family:wght@400;700" "Other Family:wght@400"
```

Each argument is a Google Fonts css2 `family=` value. The script puts only the subsets the page
needs into the file, and refuses a family that lacks the page's letters, which is common for
Cyrillic. Run it again after the text changes. If there is no network, choose a named system stack
and say so in the report.

- Pick for the text's own need: narrow figures for a dense table, a sturdy book face for long
  reading, distinct `0 O l 1` for commands. Not Inter, Space Grotesk, Playfair Display, Fraunces
  or Instrument Serif out of habit.
- The embedded block is thousands of characters of base64. Never print it: read the page with
  `cut -c1-300`, and edit by replacing text.

## 4. Content

- Only facts from the user or a source you read. Name the source on the page, with its date if it has one. A gap
  is written as a gap ("not measured"), not filled.
- Headings say the finding ("Hub needs a server"), not the topic ("Requirements").
- The page speaks to its reader. Nothing about how it was made, which limits it met, that it works
  offline, or what the user asked you for.
- A status dot or badge only where the status can differ.
- It will be shared: no secrets, personal data or paths from the user's machine unless they are
  the subject.
- Write in the reader's language, set `lang`, and use its typography (Russian: « », dashes, a
  no-break space after short prepositions and before units).

## 5. Charts, interaction, motion

- Draw a chart only when its shape says more than the number. Label the data directly, start bars
  at zero, and complete the chart without hover. Text in a scaled SVG shrinks with it: at 360 px
  use HTML bars or a second drawing.
- Interaction only when the reader changes something: filters, sorts, enters their own number. The
  first state is already useful, and the printed page shows it whole. For the states of such a
  control use `ux-guidelines`.
- No entrance or scroll animation. The page is complete when it opens, because the PDF is taken then.

## 6. Verification

```bash
bun <this skill>/scripts/check-folio.mjs page.html --out <temporary dir>
```

It opens the page under the viewer's limits, measures it at 360 and 1280 px in both themes, and
saves the PDF and screenshots, long pages in numbered parts. `ERROR` lines are fixed. `LOOK` lines are read and either
fixed or kept for a reason.

Then open every screenshot and the PDF pages (`pdftoppm -r 60 -png` if you cannot open a PDF), and answer from the picture, not from the code:

1. Covering the text, is it clear what this page is about? If it could be about anything, the
   Model and Big thing lines did not reach the page. Rework the composition, not the colours.
2. Does the eye land on the answer first, at both widths?
3. What is on the page only because it looked empty? Remove it.
4. Does the PDF read as a document: no heading left at a page foot, no split row, no last page
   with only a few lines?

At most three rounds of fixes, then report what remains.

Done when the check has no `ERROR`, the four questions have good answers, and the slop score is at
most 3. Then call `folio_show` with `path` if that tool exists; otherwise give the file's path.
Report in a few lines: the path, the idea in one sentence, any sample content or gaps, and every
check that did not run. If no browser was found, say the page was not seen.
