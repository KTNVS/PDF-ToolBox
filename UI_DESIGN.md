# UI Design

How PDF ToolBox should look, and why. Read this before adding a component, a colour or an icon. If something you need isn't covered here, extend this file in the same change instead of inventing a one-off.

## Character

A quiet, dark workbench for documents. The PDF page is the only bright thing on screen, so everything around it stays low-contrast, flat and out of the way. The serif type gives the tool a bookish feel that fits its subject. Nothing should look like a generic SaaS dashboard.

Principles, in priority order:

1. **The document is the hero.** Chrome is dark grey and recedes. Only the page is white.
2. **One accent, used sparingly.** Gold means "selected", "focused" or "the primary action". It is never decoration. Purple is reserved for negative states: errors and destructive actions.
3. **Flat and quiet.** Separate areas with 1px borders and small steps in surface lightness. Shadows only appear on things that float (popovers, modal, pages).
4. **Every element earns its place.** No ornamental icons, badges, gradients or illustrations.

## Tokens

All values live as CSS custom properties in [src/index.css](src/index.css), in two layers:

1. **Palette:** a fixed set of colours, listed below. These are the only colour literals in the app.
2. **Roles:** tokens such as `--surface` or `--accent` that each point at a palette colour.

**Component CSS uses role tokens only.** It never uses palette tokens or raw hex. For a translucent version of a colour (hover tints, the resizer, the drop frame), use `color-mix(in srgb, var(--role) N%, transparent)`. The only other literal allowed is plain black at an alpha, for scrims and shadows.

**The palette is closed.** If nothing fits, map a role onto an existing palette colour. Adding a palette colour is a design decision: record it in this file, with the reason, in the same change.

### Palette

| Token | Value | Notes |
|---|---|---|
| `--gray-0` | `#121212` | Background, wells |
| `--gray-1` | `#1a1a1a` | Panels |
| `--gray-2` | `#242424` | Raised items, subtle edges |
| `--gray-3` | `#333333` | Borders, hover fill |
| `--gray-4` | `#9c9c9c` | Muted text, input borders (at 70%) |
| `--gray-5` | `#e5e5e5` | All primary text |
| `--gold-300` | `#dfc46c` | Hover for the primary button |
| `--gold-500` | `#d4af37` | **Main.** Accent on dark (selection, focus, resizer, info icons) and primary button fill |
| `--gold-700` | `#8b711e` | Edit marks drawn on the white page |
| `--purple-300` | `#b492e8` | Error text and border on dark |
| `--purple-500` | `#7637d4` | **Negative.** Fill for the delete handle |
| `--purple-700` | `#5924a8` | Hover for the delete handle |
| `--paper` | `#ffffff` | The PDF page, and icons on solid purple |

There are six greys because a dark UI needs three surface levels (background, panel, raised), plus a border, muted text and body text. Gold `#D4AF37` and purple `#7637D4` are the two brand colours. They share the same saturation and lightness, on roughly opposite hues. Their 300 and 700 steps keep that hue and saturation and change only lightness, so each step is the brand colour adjusted to pass contrast where it is used. Don't use 500 where the table says 300 or 700: the plain brand value fails contrast there (see Accessibility).

### Roles

| Token | Palette | Use |
|---|---|---|
| `--bg` | gray-0 | App background, and wells inside panels (inputs, thumbnail frames, info cards) |
| `--surface` | gray-1 | Panels: sidebars, toolbar, modal |
| `--surface-raised` | gray-2 | Things on a panel: cards, buttons, menus, error banner |
| `--surface-hover` | gray-3 | Hover fill. Hover always lightens the fill one step and never changes the border. |
| `--border-subtle` | gray-2 | Panel edges, dividers |
| `--border` | gray-3 | Controls, cards, dashed "create" tiles |
| `--border-input` | gray-4 at 70% | Fields you type into (page number, zoom %). Also the outer border of a segmented control that contains one. |
| `--text` | gray-5 | All primary text, headings included (hierarchy comes from size and weight, not colour) |
| `--text-muted` | gray-4 | Read-only values, counts, separators, carets, idle "add" icons |
| `--accent` | gold-500 | Selection border, focus ring, resizer, info icons |
| `--accent-solid` / `-hover` | gold-500 / gold-300 | The single primary button |
| `--on-accent` | gray-0 | Text on gold. **Never white:** white on gold is 2.1:1. |
| `--edit` | gold-700 | Edit-mode marks drawn on the white page |
| `--page` | paper | PDF page surfaces (`.viewer-page`, `.edit-mask`, `.edit-text-input`) and the resize-handle ring |
| `--danger` | purple-300 | Error banner text, border and dismiss button |
| `--danger-solid` / `-hover` | purple-500 / purple-700 | The edit-mode delete handle |
| `--on-danger` | paper | Icon on the delete handle |

Surfaces get lighter as they come forward: `--bg` → `--surface` → `--surface-raised` → `--surface-hover`. Wells inside a panel go back down to `--bg`.

### Typography

- Fonts are self-hosted through `@fontsource` and imported in [src/main.tsx](src/main.tsx). Don't load fonts from Google or any other CDN. The app promises that nothing leaves the browser.
- **UI font: IBM Plex Sans** (`--font-ui`). Used for everything that isn't a heading: controls, labels, lists, status text.
  - It's crisp at 12–13px, has true tabular figures, and its slightly engineered shapes suit a tool.
  - History: Crimson Text was too ornate, and Literata everywhere was tiring to read in a dense UI.
  - Weights: 400 for body and controls, 500 for the primary button, 600 for emphasis.
- **Heading font: Literata** (`--font-heading`). Used only for:
  - modal titles
  - card titles
  - the document title in the toolbar
  - the drop overlay's headline
  - Weights: 500 for the document title, 600 for headings. If something new isn't a heading, it uses the UI font.
- **Page font: Helvetica** (`--font-page`). This is used only inside the edit overlay, because edited text is written back into the PDF as Helvetica (see `applyPageEditsToPdf`). The preview must match the output, so never switch this to the UI font.
- Size scale:
  - `--text-xs` 12px: small labels, card names, menu items
  - `--text-sm` 13px: default UI text
  - `--text-md` 14px: banners, status, larger buttons
  - `--text-lg` 20px: overlay headline and dialog titles
  - The help page title is 24px and card titles are 17px. Both are Literata.
  - Nothing in the UI goes below 12px.
- Form controls inherit the font (`font: inherit` in `index.css`). Don't set `font-family` on individual controls.

### Shape and spacing

- Radius: `--radius-sm` 4px for controls (buttons, inputs, small chips), `--radius-md` 6px for cards, tiles, menus and banners, `--radius-lg` 12px for the modal and the full-screen drop frame. Nothing is round: there are no circles or pills. All buttons are controls, so they use `--radius-sm` regardless of size (tool sidebar buttons included). Only a shape nested inside another uses less, matching the outer curve (the switch knob is 2px inside its 4px track).
- Control height: `--control-height` 28px for every toolbar button and input. Icon-only buttons are square at that size.
- Spacing follows a 4px rhythm: 4, 6, 8, 12 or 16px. Use 6px gaps between controls in a group, 12px between groups or cards, and 16px as the outer padding of the viewer.
- Shadows: `--shadow-popover` (dropdowns), `--shadow-modal`, `--shadow-page` (PDF pages). Nothing else gets a shadow.

### Card sizes

Cards come in seven fixed sizes (tokens in `index.css`, classes in `App.css`). **A card is always exactly one of these.** Content never stretches or shrinks a card: choose a size and write content to fit it.

| Size | Class | Width × height | Use |
|---|---|---|---|
| Mini | `.card-mini` | 240 × 112 | Short anchored popovers: a one-line title and two buttons (page delete confirm) |
| Mini wide | `.card-mini-wide` | 360 × 112 | Mini height, 1.5 × mini width. A popover that names a file and adds one note (PDF remove confirm) |
| Small | `.card-sm` | 112 × 96 | Icon + one word. Too small for any controls. The export dialog's format and choice cards |
| Medium | `.card-md` | 256 × 224 | Help page cards |
| Large | `.card-lg` | 608 × 320 | Width is exactly five small cards plus four gaps |
| Tall | `.card-tall` | 256 × 320 | Medium width, large height |
| Wide | `.card-wide` | 608 × 224 | Large width, medium height. The export dialog's format panel |

**There are exactly seven sizes.** If something doesn't fit any of them, change its content or layout. Never give one element a custom size. New sizes are added only when the user asks for one: mini and mini wide were added that way. The values can be retuned together, as long as these relationships hold:
- large width = 5 × small width + 4 × gap
- tall = medium width × large height
- wide = large width × medium height
- mini wide = 1.5 × mini width × mini height

- Rows of cards use `.card-row` with a 12px `--card-gap`, and wrap on narrow screens instead of resizing.
- A container holding cards is sized from the card tokens (for example five small cards plus four gaps), not from the viewport.
- **Panels and popovers count as cards.** Anything card-like whose content changes (a settings panel, a tab body) uses one of the seven sizes, chosen to fit the most it ever shows. It may restyle the surface, but never the size. Toggling an option must never resize or move it.
- **Switching a tab or a choice never changes a container's size.** A dialog whose content depends on a choice keeps that content in a fixed card-size region (the export dialog's panel is a wide card), so the dialog stays the same size for every choice. Rows that only some choices have go in fixed slots, so the rows that stay never move.
- Exception: the sidebar's PDF thumbnails are list items, not cards. They follow the sidebar width, which the user resizes.

## Icons

- **Every icon is an SVG file in [design/icons/](design/icons/).** Render it with `<Icon name="…" />` from [src/components/Icon.tsx](src/components/Icon.tsx), which inlines the file so the icon inherits `currentColor`.
- **Never use text glyphs as UI controls.** That means no `+ − × < > ‹ › …` as button content. Arrows and symbols are fine inside running prose, but not as key labels: font glyphs like ← → render tiny and inconsistent, so use the icons.
- To add an icon:
  1. Create `design/icons/<kebab-name>.svg`.
  2. Add the name to the `IconName` union in `Icon.tsx`.
- File format, which every icon must match:
  - `viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`
  - `stroke-width="2"`, `stroke-linecap="round"`, `stroke-linejoin="round"`
  - no hard-coded colours, no fills, no width/height attributes
  - simple geometric strokes, in the same family as Lucide/Feather
- Sizing is done in CSS on the `.icon` wrapper, which is 1em by default:
  - 16px inside `.viewer-btn`
  - 20px in the tool sidebar
  - 44px for the drop overlay
  - container-scaled in the "add" tiles
- To change stroke weight for one context, override `stroke-width` in CSS (the help card icons use 1.75). Don't edit the file to do it.
- **Prefer an icon to a description.** If a choice needs a line of text to say what it is, give it an icon and a short name instead.
- Icons are always `aria-hidden`. The button that holds them carries the `aria-label` (and a `title` where hover help is useful).

## Accessibility

Colour pairs must meet **WCAG 2.2 AA contrast**:
- **4.5:1** for text
- **3:1** for icons, focus rings, selection borders, and anything else needed to see or use a control

These are the measured values for the pairs in use:

| Pair | Ratio |
|---|---|
| `--text` on any surface | 10.0–14.9 |
| `--text-muted` on any surface | 4.6–6.8 |
| `--border-input` against panel / menu | 3.7 / 3.3 |
| Gold-500 accent on any surface | 7.4–8.9 |
| `--on-accent` on gold-500 / gold-300 | 8.9 / 10.9 |
| Gold-700 edit marks on the page | 4.7 |
| Purple-300 error text on raised / hover | 6.1 / 4.9 |
| Paper icon on purple-500 / purple-700 | 6.4 / 9.4 |

Gold and purple also differ strongly in lightness, so they stay distinct for the common forms of colour blindness. Error banners still label themselves in text ("Storage error:"), so colour is never the only signal.

Plain 1px borders on buttons and cards (`--border`, about 1.4:1) are decorative. Buttons are identified by their label or icon, so WCAG doesn't require their edge to contrast. A field whose edge *is* how you find it must use `--border-input`.

To check a new pair, compute the ratio with the WCAG relative-luminance formula, or use any contrast checker. Don't eyeball it.

## Components and states

Reuse these patterns. Don't restyle them per screen.

| Pattern | Look |
|---|---|
| Default button (`.viewer-btn`, `.tool-button`) | `--surface-raised` fill, `--border`, `--text`. Hover → `--surface-hover` fill; border unchanged. |
| Danger button (`.viewer-btn-danger`) | `--danger-solid` fill, `--on-danger` text, `--danger-solid-hover` on hover. Only for confirming a destructive action. |
| Primary button (`.viewer-btn-primary`) | `--accent-solid` fill. **At most one per view.** Used for the committing action (Apply, Got it). |
| Selected | Border turns `--accent`. No fill change, no glow. |
| Focused (keyboard) | Buttons get a 2px `--accent` outline with a 2px offset (global `:focus-visible` rule). Inputs show focus by switching the border to `--accent` instead. |
| Disabled | `opacity: 0.45`, `cursor: not-allowed`. A busy (pending) state uses `opacity: 0.6`, `cursor: wait`. |
| "Create something" affordance | Dashed `--border`, transparent fill, `--text-muted` plus icon. Hover → `--accent` border and `--text`, the same for the sidebar tile and the add-page tile. Used by the sidebar add tile and the add-page placeholder. |
| Document tiles | **PDF cards in the sidebar and pages in the viewer are the same pattern.** Tiles are **square-cornered** (radius 0), like the paper they stand for: sidebar PDF cards, the sidebar add tile, pages and the add-page tile. Thumbnails are square-cornered too. They sit in a 3:4 slot with a transparent background and no frame, so a landscape or odd-sized page shows on the card itself with no letterbox bars. Each is a list of document tiles, each closable with a `.tile-remove` × (a `--surface-raised` chip with a `--border` edge and a `--text` × at 60% of the chip, filling with `--danger-solid` and an `--on-danger` × on hover and keyboard focus, so the delete colour appears only at the moment of deleting). The × straddles the tile's top-right corner, about 18% of it hanging outside. It's 18px in the sidebar, where it sits on the **thumbnail page's own corner**, not the card's (`.pdf-thumb` shrink-wraps the image), so landscape and square pages get it in the right place too. On pages it scales at 3.5% of the page width, clamped to 16–26px. Keep it small: it's a secondary control. Purple at rest, solid and then outlined, was tried and dropped as too loud. Purple on hover only is the rule, and the list ends with a dashed "create" tile with a plus. A change to one (remove button, add tile, selection) applies to both. Removal always asks first through the confirm dialog. Page removal is disabled while there are unapplied edits. A PDF can never have zero pages: removing the last page replaces it with a blank page of the same size. |
| Segmented control (`.viewer-page-nav`) | Related controls share **one** box: the group has the `--border-input` border and radius, segments inside are borderless and split by 1px `--border` dividers. Focus turns the group border `--accent`. Inside, an editable value is `--text` and a fixed value beside it is `--text-muted` ("**1** / 4"). Use this instead of placing separate boxes side by side.
| Option choice (`.segmented`) | Same one-box pattern for picking one of 2–4 short options (resolution, a file type such as DOCX / ODT, pages). Uses real radio inputs, visually hidden. The selected segment gets `--surface-hover` fill, `--text` and a 1px inset `--accent` ring; the others are `--text-muted`. The `title` names what a short code stands for. |
| Settings row (`.download-row`) | One option per 28px row: muted label on the left, filling the space, with the control pinned right. Extra controls that belong to a setting (such as dpi when Flatten is on) sit between the label and the switch. No text under rows. |
| Switch (`.switch`) | On/off settings. Never use a bare checkbox. The track is 32 × 18 with `--radius-sm` corners (not a pill) and a `--border-input` border. On, it fills with `--accent-solid` and the thumb turns `--on-accent`. It's a real checkbox with `role="switch"`. |
| Field error | No hint text under fields. An invalid field turns its border `--danger`. Its short error ("This PDF has 4 pages") shows in the status line beside the action button, and the button is disabled. The input format goes in the placeholder (`1-3, 5`) and the `title`. |
| Card header | Icon (32px, `--accent`, stroke 1.75) beside a Literata title, closed by a **2px `--border` rule** (`.info-card-header`). Every titled card uses it. |
| Key list (`.info-keys`) | One row per shortcut, 30px tall, split by **1px `--border-subtle` rules**. Every key combo sits in the same fixed-width (128px) box, so the actions line up. Keys are `kbd` chips 22px tall. Arrow keys use the `arrow-left` / `arrow-right` icons, and combos join with a 12px muted `plus` icon, never a typed `+`. |
| Modal | `.modal-backdrop` scrim, `--surface` panel, `--radius-lg`, `--shadow-modal`. Closes on Escape and on a backdrop click. Its width comes from the cards inside it. |
| Confirm card (`useConfirm`) | **Every destructive action asks first,** in an anchored card that opens beside the control that asked: to its right when there's room, otherwise to its left. There's no scrim, and the trigger keeps its hover (purple) state while the card is open. The card is a **mini** with just a Literata title (16px, one line) naming exactly what goes ("Delete page 3?"), then Cancel and a purple `.viewer-btn-danger` labelled with the verb. No "can't be undone" lines and no notes about side effects. The one exception is removing a PDF: it uses **mini wide** to fit the file name, plus the note that the original file isn't affected. Long names are shortened in the middle (`middleTruncate`, 24 characters, so the start and `.pdf` stay visible), with the full name in the tooltip. Cancel has focus, so a stray Enter never deletes. Escape or a click outside cancels. |
| Choice card (`.export-tile`) | A **small** card that is itself a radio option: a 28px icon (stroke 1.75, `--text-muted`) over one word. Hover fills `--surface-hover`; selected turns the border and the icon `--accent`; keyboard focus gets the 2px `--accent` outline. When a choice has a caveat (Editable: an approximation; Print: can't be edited), it goes in one 12px muted note beside the cards, for the selected one only. The caveat is not filler: it's the one thing that tells the user what they lose. |
| Export modal (`.export-modal`) | A centred modal for an action that isn't tied to one spot on screen: `--surface` panel, `--radius-lg`, `--shadow-modal`, 24px padding, a Literata title (`--text-lg`). A row of five small choice cards for the format (Document, Slides, PDF, Text, ZIP: exactly the large width), then one **wide** card as a `--bg` well holding everything that depends on the format: the same skeleton for every format: its choice cards (Editable / Print; TXT / MD / JSON; JPG / PNG / WEBP / SVG), the note on the selected one on a single line under them (always in the same place; an image type's note reads "strength, but cost"), and its settings rows below in a 2 × 2 grid filled in one fixed order (Pages, Format, Optimise size, Strip metadata, Resolution, Quality), leaving out rows the format doesn't have, so there are never holes. Rows that come and go with an option (Resolution with Print and raster images, Quality with JPG and WebP: 50, 75, 90, and 100 for JPG or Lossless for WebP) are last, so the rows that stay never move. Labels share one 96px width and each control follows its label. Then the footer (status line, Cancel, one primary button). It is the same size for every format and every option. Closes on Escape, on a backdrop click and on Cancel. |
| Anchored card (`.confirm-card`) | A fixed-size card opened by a control (a ×). Use it instead of a modal whenever the action belongs to one specific control. It sits beside the button, top-aligned and kept on screen, with `--shadow-popover`, and the button gets an `--accent` border while it's open. It closes on Escape or a click outside. Settings rows go on top, a footer at the bottom holds a status line and one primary button. |
| Progress | Shown in the status line as a count only ("3 / 10"), and the primary button reads "Preparing…". Controls are disabled while it runs. |
| Popover / menu | `--surface-raised`, `--border`, `--radius-md`, `--shadow-popover`, 4px inner padding. |
| Error banner | `--surface-raised` fill with `--danger` border and text, plus a Dismiss button. |
| Edit mode on page | Dashed `--edit` on hover, solid `--edit` when selected. Delete is the same `.tile-remove` × chip used on PDFs and pages (grey, purple on hover), straddling the box's top-right corner. |

Transitions are short (≈120ms, `ease`) and only for state feedback, such as the caret rotating. Motion that loops is limited to the drop overlay's arrow, which is a prompt to act.

## Copy

- **Sentence case** for buttons, headings and labels ("Saved locally", "Add blank page"). The only title-case words are the product name "PDF ToolBox" and proper nouns.
- Be short, plain and specific: "Drop PDFs to import", not "Drop your files here!".
- **No filler text.** Every visible word must carry information the user doesn't already have. Cut:
  - labels that restate what a control obviously is ("Include" above a page picker)
  - instructions for standard controls ("Pages and ranges, separated by commas"). Use a placeholder (`1-3, 5`) instead.
  - descriptions under titles when an icon or the title already says it ("One image per page")
  - summaries of the current state that the control already shows ("All 12 pages" under a selected "All")

  If a detail is genuinely useful but not essential, put it in a `title` tooltip. Errors are never filler.
- No exclamation marks, no emoji, no marketing tone.
- Use a real ellipsis `…` for in-progress states ("Applying…", "Loading…"), never `...`.
- Use plural "PDFs", never "PDF's".
- Error copy states what failed and, if useful, which file. It doesn't apologise.

## Things to avoid

These are the habits that make a UI look generated rather than designed:

- gradients, glassmorphism, neon glows or coloured shadows
- more than one accent hue, or a new colour for a single component
- emoji or text glyphs as icons, and icons from mixed sets or stroke weights
- pill-shaped buttons, oversized radii, or radii that differ between sibling controls
- decorative icons next to every heading or label
- uppercase letter-spaced eyebrow labels, badges and "New!" chips
- centred-everything layouts and hero-style empty states
- extra fonts, Literata for anything that isn't a heading, or system sans for UI text
- cards sized by their content, a card size outside the seven defined ones, or a dialog that grows or shrinks when you switch tabs
- helper text, captions and descriptions that restate the obvious (see Copy)
- bare checkboxes for on/off settings (use a switch)
- raw hex values, palette tokens or magic numbers in component CSS (use role tokens)
- new greys, or tints of gold or purple, outside the palette
- purple anywhere that isn't an error or a destructive action
