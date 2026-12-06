import type { Block, HeaderFooter, ListDef, Paragraph, Section, WordDocument } from "../doc.ts";
import { esc } from "../docx/xml.ts";
import { EXPORT_MIME } from "../mime.ts";
import { plainStyle } from "../slides/common.ts";
import { blocksXml, namedStyle, textProps, type BlockOptions } from "./body.ts";
import { dashesXml, embedFonts, fontDeclsXml, metaXml, ODF_NS, ODF_VERSION, OdtPackage, XML_DECL, zipOdf, type OdtContext } from "./package.ts";
import { color, pt, StyleSet } from "./styles.ts";

/**
 * OpenDocument text writer. It reads the same document model as the DOCX writer: each Word section
 * becomes a master page (page size, margins, header and footer), and multi-column sections become
 * text:section elements with columns.
 */

/**
 * Writer settings that make LibreOffice lay text out as Word does, which the layout was fitted to.
 * They are the compatibility options LibreOffice itself turns on for an imported DOCX (tab
 * positions excepted: the body writes them relative to the indent, ODF's default).
 */
const WORD_COMPAT: Record<string, boolean> = {
  AddExternalLeading: true,
  AddFrameOffsets: false,
  AddParaLineSpacingToTableCells: true,
  AddParaSpacingToTableCells: true,
  AddParaTableSpacing: false,
  AddParaTableSpacingAtStart: true,
  AddVerticalFrameOffsets: true,
  ApplyParagraphMarkFormatToEmptyLineAtEndOfParagraph: true,
  ApplyParagraphMarkFormatToNumbering: true,
  BackgroundParaOverDrawings: true,
  ClippedPictures: true,
  CollapseEmptyCellPara: true,
  ConsiderTextWrapOnObjPos: true,
  DisableOffPagePositioning: true,
  DoNotCaptureDrawObjsOnPage: true,
  FootnoteInColumnToPageEnd: true,
  HeaderSpacingBelowLastPara: true,
  IgnoreFirstLineIndentInNumbering: false,
  IgnoreTabsAndBlanksForLineCalculation: true,
  InvertBorderSpacing: true,
  JustifyLinesWithShrinking: true,
  MathBaselineAlignment: true,
  MinRowHeightInclBorder: true,
  MsWordCompMinLineHeightByFly: false,
  MsWordCompTrailingBlanks: true,
  NoGapAfterNoteNumber: true,
  PropLineSpacingShrinksFirstLine: true,
  SurroundTextWrapSmall: true,
  TabAtLeftIndentForParagraphsInList: true,
  TabOverMargin: false,
  TabOverSpacing: true,
  TabOverflow: true,
  TableRowKeep: true,
  TreatSingleColumnBreakAsPageBreak: true,
  UnbreakableNumberings: true,
  UseFormerLineSpacing: false,
  UseFormerObjectPositioning: false,
  UseFormerTextWrapping: false,
  // Keep the embedded fonts when the file is saved again.
  EmbedFonts: true,
};

const SETTINGS =
  XML_DECL +
  `<office:document-settings xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0" office:version="${ODF_VERSION}">` +
  '<office:settings><config:config-item-set config:name="ooo:configuration-settings">' +
  Object.entries(WORD_COMPAT)
    .map(([name, v]) => `<config:config-item config:name="${name}" config:type="boolean">${v}</config:config-item>`)
    .join("") +
  // Without it LibreOffice measures text against printer metrics, as for old documents.
  '<config:config-item config:name="PrinterIndependentLayout" config:type="string">high-resolution</config:config-item>' +
  "</config:config-item-set></office:settings></office:document-settings>";

interface MasterPage {
  name: string;
  layout: string;
  section: Section;
}

/** Body blocks split into sections: a paragraph carrying `section` ends one. */
function sections(doc: WordDocument): { section: Section; blocks: Block[] }[] {
  const out: { section: Section; blocks: Block[] }[] = [];
  let cur: Block[] = [];
  for (const b of doc.body) {
    cur.push(b);
    if (b.type === "p" && b.section) {
      out.push({ section: b.section, blocks: cur });
      cur = [];
    }
  }
  if (cur.length > 0 || out.length === 0) out.push({ section: doc.finalSection, blocks: cur });
  return out;
}

/** Every paragraph, wherever it is (for list indents). */
function* allParagraphs(blocks: Block[]): Generator<Paragraph> {
  for (const b of blocks) {
    if (b.type === "p") {
      yield b;
      for (const i of b.inlines) {
        if (i.type !== "drawing") continue;
        const d = i.drawing;
        if (d.kind === "textbox") yield* allParagraphs(d.blocks);
        else if (d.kind === "group") for (const c of d.children) if (c.kind === "textbox") yield* allParagraphs(c.blocks);
      }
    } else {
      for (const r of b.rows) for (const c of r.cells) yield* allParagraphs(c.blocks);
    }
  }
}

function listIndents(doc: WordDocument): Map<string, { left: number; first: number }> {
  const out = new Map<string, { left: number; first: number }>();
  const visit = (blocks: Block[]) => {
    for (const p of allParagraphs(blocks)) {
      if (!p.numbering) continue;
      const key = `${p.numbering.numId}|${p.numbering.level}`;
      if (!out.has(key)) out.set(key, { left: p.indentLeft, first: p.firstLine });
    }
  };
  visit(doc.body);
  for (const h of doc.headersFooters) visit(h.blocks);
  for (const n of doc.footnotes) visit(n.blocks);
  // Levels never used directly fall back to the list definition.
  return out;
}

function masterKey(s: Section): string {
  return JSON.stringify([s.pageWidth, s.pageHeight, s.margins, s.headerId, s.footerId, s.firstHeaderId ?? null, s.firstFooterId ?? null, s.evenHeaderId ?? null, s.evenFooterId ?? null]);
}

function pageLayoutXml(name: string, s: Section, hasHeader: boolean, hasFooter: boolean): string {
  const m = s.margins;
  // With a header, the page margin is the header's distance and the header area reaches the body.
  const top = hasHeader ? m.header : m.top;
  const bottom = hasFooter ? m.footer : m.bottom;
  let x =
    `<style:page-layout style:name="${name}"><style:page-layout-properties fo:page-width="${pt(s.pageWidth)}" fo:page-height="${pt(s.pageHeight)}"` +
    ` style:print-orientation="${s.pageWidth > s.pageHeight ? "landscape" : "portrait"}" fo:margin-top="${pt(top)}" fo:margin-bottom="${pt(bottom)}"` +
    ` fo:margin-left="${pt(m.left)}" fo:margin-right="${pt(m.right)}" style:writing-mode="lr-tb">` +
    '<style:footnote-sep style:width="0.5pt" style:distance-before-sep="4pt" style:distance-after-sep="4pt" style:line-style="solid" style:adjustment="left" style:rel-width="33%" style:color="#000000"/>' +
    "</style:page-layout-properties>";
  x += hasHeader
    ? `<style:header-style><style:header-footer-properties fo:min-height="${pt(Math.max(0, m.top - m.header))}" fo:margin-bottom="0pt" style:dynamic-spacing="true"/></style:header-style>`
    : "<style:header-style/>";
  // The footer's content starts at its own top, the space above it up to the text area kept as its
  // margin (LibreOffice sets the content at the top of the footer area). Dynamic spacing would let
  // the text, and the footnotes at its foot, run down into that margin.
  const footerTop = Math.max(m.footer, Math.min(m.bottom, m.footerTop ?? m.bottom));
  const gap = Math.max(0, m.bottom - footerTop);
  x += hasFooter
    ? `<style:footer-style><style:header-footer-properties fo:min-height="${pt(footerTop - m.footer)}" fo:margin-top="${pt(gap)}" style:dynamic-spacing="${gap > 0 ? "false" : "true"}"/></style:footer-style>`
    : "<style:footer-style/>";
  return x + "</style:page-layout>";
}

function sectionStyle(columns: { width: number; space: number }[], styles: StyleSet): string {
  let cols = "";
  columns.forEach((c, i) => {
    const start = i > 0 ? columns[i - 1]!.space / 2 : 0;
    const end = i < columns.length - 1 ? c.space / 2 : 0;
    cols += `<style:column style:rel-width="${Math.max(1, Math.round((c.width + start + end) * 100))}*" fo:start-indent="${pt(start)}" fo:end-indent="${pt(end)}"/>`;
  });
  const gap = columns.length > 1 ? columns[0]!.space : 0;
  return styles.style(
    "section",
    "Sect",
    "",
    `<style:section-properties text:dont-balance-text-columns="false" style:editable="false"><style:columns fo:column-count="${columns.length}" fo:column-gap="${pt(gap)}">${cols}</style:columns></style:section-properties>`,
  );
}

function namedStylesXml(doc: WordDocument, ctx: OdtContext): string {
  const d = doc.defaults;
  let x = "";
  for (const s of doc.styles) {
    const name = namedStyle(s.id);
    if (name === "Standard") continue;
    const run = { ...plainStyle(d), ...s.run, underline: "none" as const, strike: false };
    const tp = textProps(run, ctx);
    let pp = "";
    if (s.spaceBefore !== undefined) pp += ` fo:margin-top="${pt(s.spaceBefore)}"`;
    if (s.spaceAfter !== undefined) pp += ` fo:margin-bottom="${pt(s.spaceAfter)}"`;
    const parent = s.basedOn ? namedStyle(s.basedOn) : "Standard";
    x +=
      `<style:style style:name="${name}" style:display-name="${esc(s.name)}" style:family="paragraph" style:parent-style-name="${parent}"` +
      (s.next ? ` style:next-style-name="${namedStyle(s.next)}"` : "") +
      (s.outlineLevel !== null ? ` style:default-outline-level="${Math.min(10, s.outlineLevel + 1)}"` : "") +
      ' style:class="text">' +
      (pp ? `<style:paragraph-properties${pp}/>` : "") +
      (tp ? `<style:text-properties${tp}/>` : "") +
      "</style:style>";
  }
  return x;
}

/** Writes an OpenDocument text file (.odt) from the Word document model. */
export function writeOdt(doc: WordDocument): Uint8Array {
  const pkg = new OdtPackage();
  const d = doc.defaults;
  pkg.font(d.font);
  const lists = new Map<number, ListDef>(doc.lists.map((l) => [l.numId, l]));
  const indents = listIndents(doc);
  const notes = new Map(doc.footnotes.map((n) => [n.id, n]));
  const contentStyles = new StyleSet("");
  const masterStyles = new StyleSet("M");
  const body: OdtContext = { pkg, styles: contentStyles, d, lists, listIndents: indents, notes, inShape: false };
  const inMaster: OdtContext = { ...body, styles: masterStyles, notes: null };
  const parts = new Map<string, HeaderFooter>(doc.headersFooters.map((h) => [h.id, h]));

  // Master pages, one per distinct section look.
  const masters = new Map<string, MasterPage>();
  const masterFor = (s: Section): MasterPage => {
    const key = masterKey(s);
    let mp = masters.get(key);
    if (!mp) {
      const n = masters.size + 1;
      mp = { name: n === 1 ? "Standard" : `MP${n}`, layout: `Mpm${n}`, section: s };
      masters.set(key, mp);
    }
    return mp;
  };

  // Body.
  let text = "";
  let prev: MasterPage | null = null;
  sections(doc).forEach((run, i) => {
    const mp = masterFor(run.section);
    const opts: BlockOptions = {};
    if (i === 0 || run.section.breakType === "nextPage" || mp !== prev) opts.master = mp.name;
    if (opts.master && run.section.pageNumberStart !== undefined) opts.pageNumber = Math.max(1, Math.round(run.section.pageNumberStart));
    prev = mp;
    let inner = blocksXml(run.blocks, body, opts);
    if (!inner && opts.master) {
      const style = contentStyles.style("paragraph", "P", ` style:parent-style-name="Standard" style:master-page-name="${opts.master}"`, `<style:paragraph-properties style:page-number="${opts.pageNumber ?? "auto"}"/>`);
      inner = `<text:p text:style-name="${style}"/>`;
    }
    const cols = run.section.columns;
    if (cols && cols.length > 1) {
      const n = pkg.next("section");
      inner = `<text:section text:style-name="${sectionStyle(cols, contentStyles)}" text:name="Section${n}">${inner || "<text:p/>"}</text:section>`;
    }
    text += inner;
  });

  // Master pages with their headers and footers (their content's styles live in styles.xml).
  const hf = (tag: string, id: string | null | undefined): string => {
    const part = id ? parts.get(id) : undefined;
    if (!part) return "";
    return `<style:${tag}>${blocksXml(part.blocks, inMaster) || "<text:p/>"}</style:${tag}>`;
  };
  const flip = (sections(doc)[0]?.section.pageNumberStart ?? 1) % 2 === 0;
  let layouts = "";
  let masterXml = "";
  for (const mp of masters.values()) {
    const s = mp.section;
    const has = (...ids: (string | null | undefined)[]) => ids.some((id) => id && parts.has(id));
    const hasHeader = has(s.headerId, s.firstHeaderId, s.evenHeaderId);
    const hasFooter = has(s.footerId, s.firstFooterId, s.evenFooterId);
    layouts += pageLayoutXml(mp.layout, s, hasHeader, hasFooter);
    // Right and left pages: LibreOffice counts them by physical page, so when numbering starts on
    // an even number its right pages are the even-numbered ones.
    const sides = (odd: string | null, even: string | null | undefined) => (flip && even ? [even, odd] : [odd, even]);
    const [header, headerLeft] = sides(s.headerId, s.evenHeaderId);
    const [footer, footerLeft] = sides(s.footerId, s.evenFooterId);
    let inner = "";
    if (hasHeader) inner += hf("header", header) || "<style:header><text:p/></style:header>";
    if (headerLeft && headerLeft !== header) inner += hf("header-left", headerLeft) || "<style:header-left><text:p/></style:header-left>";
    if (s.firstHeaderId) inner += hf("header-first", s.firstHeaderId);
    if (hasFooter) inner += hf("footer", footer) || "<style:footer><text:p/></style:footer>";
    if (footerLeft && footerLeft !== footer) inner += hf("footer-left", footerLeft) || "<style:footer-left><text:p/></style:footer-left>";
    if (s.firstFooterId) inner += hf("footer-first", s.firstFooterId);
    masterXml += `<style:master-page style:name="${mp.name}" style:page-layout-name="${mp.layout}">${inner}</style:master-page>`;
  }

  const named = namedStylesXml(doc, body);
  const embedded = embedFonts(pkg, doc.fonts);
  for (const f of doc.fonts) pkg.font(f.family);
  const fonts = fontDeclsXml(pkg, embedded);
  const f = esc(d.font);
  const sz = pt(d.size);

  const styles =
    XML_DECL +
    `<office:document-styles ${ODF_NS} office:version="${ODF_VERSION}">` +
    fonts +
    "<office:styles>" +
    `<style:default-style style:family="paragraph"><style:paragraph-properties fo:orphans="2" fo:widows="2" fo:hyphenation-ladder-count="no-limit" style:tab-stop-distance="36pt" style:writing-mode="page"/>` +
    `<style:text-properties style:font-name="${f}" style:font-name-asian="${f}" style:font-name-complex="${f}" fo:font-size="${sz}" style:font-size-asian="${sz}" style:font-size-complex="${sz}" fo:color="${color(d.color)}" fo:language="en" fo:country="US" style:letter-kerning="false" fo:hyphenate="false"/></style:default-style>` +
    '<style:default-style style:family="graphic"><style:graphic-properties draw:shadow="hidden" style:flow-with-text="false"/></style:default-style>' +
    '<style:default-style style:family="table"><style:table-properties table:border-model="collapsing"/></style:default-style>' +
    '<style:style style:name="Standard" style:family="paragraph" style:class="text"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:line-height="100%" loext:paragraph-composer="false"/></style:style>' +
    named +
    '<style:style style:name="Graphics" style:family="graphic"><style:graphic-properties text:anchor-type="paragraph" svg:x="0pt" svg:y="0pt" style:wrap="none" style:vertical-pos="top" style:vertical-rel="paragraph" style:horizontal-pos="center" style:horizontal-rel="paragraph"/></style:style>' +
    '<style:style style:name="Frame" style:family="graphic"><style:graphic-properties text:anchor-type="paragraph" svg:x="0pt" svg:y="0pt" style:wrap="none" style:vertical-pos="top" style:vertical-rel="paragraph-content" style:horizontal-pos="center" style:horizontal-rel="paragraph-content"/></style:style>' +
    '<style:style style:name="Formula" style:family="graphic"><style:graphic-properties text:anchor-type="as-char" svg:y="0pt" style:vertical-pos="top" style:vertical-rel="baseline" style:horizontal-pos="center" style:horizontal-rel="paragraph-content"/></style:style>' +
    dashesXml(pkg) +
    '<text:notes-configuration text:note-class="footnote" style:num-format="1" text:start-value="0" text:footnotes-position="page" text:start-numbering-at="document"/>' +
    "</office:styles>" +
    `<office:automatic-styles>${layouts}${masterStyles.xml()}</office:automatic-styles>` +
    `<office:master-styles>${masterXml}</office:master-styles>` +
    "</office:document-styles>";

  const content =
    XML_DECL +
    `<office:document-content ${ODF_NS} office:version="${ODF_VERSION}">` +
    fonts +
    `<office:automatic-styles>${contentStyles.xml()}</office:automatic-styles>` +
    `<office:body><office:text>${text}</office:text></office:body>` +
    "</office:document-content>";

  return zipOdf(EXPORT_MIME.odt!, pkg, { "content.xml": content, "styles.xml": styles, "meta.xml": metaXml(doc.properties), "settings.xml": SETTINGS });
}
