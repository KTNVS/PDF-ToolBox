import { strToU8, zipSync, type Zippable } from "fflate";
import type { ListDef, ParagraphStyleDef, WordDocument } from "../doc.ts";
import { blocksXml, rPrXml, sectPrXml, tinyParagraph, type Defaults } from "./body.ts";
import { FONT_TABLE_TYPE, fontParts, OBFUSCATED_FONT_TYPE } from "./fonts.ts";
import { IdSource, MediaStore, PartContext } from "./parts.ts";
import { BODY_NAMESPACES, esc, fontHalfPt, NS, REL, twips, XML_HEADER } from "./xml.ts";

function stylesXml(styles: ParagraphStyleDef[], d: Defaults): string {
  const f = esc(d.font);
  const sz = fontHalfPt(d.size);
  let x =
    XML_HEADER +
    `<w:styles xmlns:w="${NS.w}">` +
    "<w:docDefaults>" +
    `<w:rPrDefault><w:rPr><w:rFonts w:ascii="${f}" w:eastAsia="${f}" w:hAnsi="${f}" w:cs="${f}"/>` +
    `<w:color w:val="${d.color}"/><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/><w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>` +
    '<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
    "</w:docDefaults>" +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
    '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>' +
    '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/>' +
    '<w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>' +
    '<w:style w:type="numbering" w:default="1" w:styleId="NoList"><w:name w:val="No List"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/></w:style>' +
    '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/></w:style>';
  for (const s of styles) {
    let pPr = "";
    if (s.spaceBefore !== undefined || s.spaceAfter !== undefined) {
      pPr += `<w:spacing w:before="${twips(s.spaceBefore ?? 0)}" w:after="${twips(s.spaceAfter ?? 0)}"/>`;
    }
    if (s.outlineLevel !== null) pPr += `<w:outlineLvl w:val="${s.outlineLevel}"/>`;
    const run = s.run;
    const rPr = rPrXml(
      {
        font: run.font ?? d.font,
        size: run.size ?? d.size,
        bold: run.bold ?? false,
        italic: run.italic ?? false,
        underline: "none",
        strike: false,
        color: run.color ?? d.color,
        shading: null,
        vertAlign: "baseline",
        charSpacing: 0,
        position: 0,
        smallCaps: false,
        scale: 100,
        rtl: false,
      },
      d,
    );
    x +=
      `<w:style w:type="paragraph" w:styleId="${esc(s.id)}"><w:name w:val="${esc(s.name)}"/>` +
      (s.basedOn ? `<w:basedOn w:val="${esc(s.basedOn)}"/>` : "") +
      (s.next ? `<w:next w:val="${esc(s.next)}"/>` : "") +
      '<w:uiPriority w:val="9"/><w:qFormat/>' +
      (pPr ? `<w:pPr>${pPr}</w:pPr>` : "") +
      rPr +
      "</w:style>";
  }
  return x + "</w:styles>";
}

function numberingXml(lists: ListDef[]): string {
  let abstracts = "";
  let nums = "";
  for (const list of lists) {
    const id = list.numId;
    abstracts += `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/>`;
    list.levels.forEach((lvl, i) => {
      let rPr = "";
      if (lvl.font) {
        const f = esc(lvl.font);
        rPr += `<w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:cs="${f}" w:hint="default"/>`;
      }
      if (lvl.bold) rPr += "<w:b/><w:bCs/>";
      if (lvl.color) rPr += `<w:color w:val="${lvl.color}"/>`;
      if (lvl.size) rPr += `<w:sz w:val="${fontHalfPt(lvl.size)}"/><w:szCs w:val="${fontHalfPt(lvl.size)}"/>`;
      abstracts +=
        `<w:lvl w:ilvl="${i}"><w:start w:val="${lvl.start}"/><w:numFmt w:val="${lvl.format}"/>` +
        `<w:lvlText w:val="${esc(lvl.text)}"/><w:lvlJc w:val="left"/>` +
        `<w:pPr><w:ind w:left="${twips(lvl.indent)}" w:hanging="${twips(lvl.hanging)}"/></w:pPr>` +
        (rPr ? `<w:rPr>${rPr}</w:rPr>` : "") +
        "</w:lvl>";
    });
    abstracts += "</w:abstractNum>";
    nums += `<w:num w:numId="${id}"><w:abstractNumId w:val="${id}"/></w:num>`;
  }
  return XML_HEADER + `<w:numbering xmlns:w="${NS.w}">${abstracts}${nums}</w:numbering>`;
}

function settingsXml(footnotes: boolean, embeddedFonts: boolean, evenAndOdd: boolean): string {
  return (
    XML_HEADER +
    `<w:settings xmlns:w="${NS.w}" xmlns:m="${NS.m}">` +
    '<w:zoom w:percent="100"/>' +
    // Keep the embedded fonts when Word saves the document again.
    (embeddedFonts ? "<w:embedTrueTypeFonts/><w:saveSubsetFonts/>" : "") +
    '<w:defaultTabStop w:val="720"/>' +
    (evenAndOdd ? "<w:evenAndOddHeaders/>" : "") +
    '<w:characterSpacingControl w:val="doNotCompress"/>' +
    (footnotes ? '<w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>' : "") +
    '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/>' +
    '<w:compatSetting w:name="overrideTableStyleFontSizeAndJustification" w:uri="http://schemas.microsoft.com/office/word" w:val="1"/>' +
    '<w:compatSetting w:name="enableOpenTypeFeatures" w:uri="http://schemas.microsoft.com/office/word" w:val="1"/>' +
    '<w:compatSetting w:name="doNotFlipMirrorIndents" w:uri="http://schemas.microsoft.com/office/word" w:val="1"/></w:compat>' +
    // Equation defaults: Cambria Math, display limits over/under n-ary operators, like TeX.
    '<m:mathPr><m:mathFont m:val="Cambria Math"/><m:brkBin m:val="before"/><m:brkBinSub m:val="--"/><m:smallFrac m:val="0"/><m:dispDef/>' +
    '<m:lMargin m:val="0"/><m:rMargin m:val="0"/><m:defJc m:val="centerGroup"/><m:wrapIndent m:val="1440"/><m:intLim m:val="subSup"/><m:naryLim m:val="undOvr"/></m:mathPr>' +
    "</w:settings>"
  );
}

function coreXml(props: WordDocument["properties"]): string {
  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const el = (tag: string, v: string | null) => (v ? `<${tag}>${esc(v)}</${tag}>` : "");
  return (
    XML_HEADER +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    el("dc:title", props.title) +
    el("dc:subject", props.subject) +
    el("dc:creator", props.author) +
    el("cp:keywords", props.keywords) +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>` +
    "</cp:coreProperties>"
  );
}

const CT = {
  document: "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
  styles: "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml",
  numbering: "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml",
  settings: "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml",
  header: "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml",
  footer: "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml",
  core: "application/vnd.openxmlformats-package.core-properties+xml",
};

/** Serialises a WordDocument into .docx bytes. */
export function writeDocx(doc: WordDocument): Uint8Array {
  const media = new MediaStore();
  const ids = new IdSource();
  const d: Defaults = doc.defaults;
  const files: Zippable = {};
  const overrides: [string, string][] = [];

  // Body.
  const main = new PartContext(media, ids);
  main.rel(REL.styles, "styles.xml");
  main.rel(REL.settings, "settings.xml");
  if (doc.lists.length > 0) main.rel(REL.numbering, "numbering.xml");
  let body = blocksXml(doc.body, main, d);
  const last = doc.body[doc.body.length - 1];
  if (last && last.type === "table") body += tinyParagraph();
  body += sectPrXml(doc.finalSection, main);
  files["word/document.xml"] = strToU8(`${XML_HEADER}<w:document ${BODY_NAMESPACES}><w:body>${body}</w:body></w:document>`);
  overrides.push(["/word/document.xml", CT.document]);

  // Headers and footers. sectPrXml registered their relationships on `main` already.
  for (const hf of doc.headersFooters) {
    const ctx = new PartContext(media, ids);
    let content = blocksXml(hf.blocks, ctx, d);
    const lastBlock = hf.blocks[hf.blocks.length - 1];
    if (!lastBlock || lastBlock.type === "table") content += tinyParagraph();
    const tag = hf.kind === "header" ? "w:hdr" : "w:ftr";
    files[`word/${hf.id}.xml`] = strToU8(`${XML_HEADER}<${tag} ${BODY_NAMESPACES}>${content}</${tag}>`);
    const rels = ctx.relsXml();
    if (rels) files[`word/_rels/${hf.id}.xml.rels`] = strToU8(rels);
    overrides.push([`/word/${hf.id}.xml`, hf.kind === "header" ? CT.header : CT.footer]);
  }

  files["word/styles.xml"] = strToU8(stylesXml(doc.styles, d));
  overrides.push(["/word/styles.xml", CT.styles]);
  const fonts = fontParts(doc.fonts);
  const sections = [...doc.body.flatMap((b) => (b.type === "p" && b.section ? [b.section] : [])), doc.finalSection];
  const evenAndOdd = sections.some((s) => s.evenHeaderId || s.evenFooterId);
  files["word/settings.xml"] = strToU8(settingsXml(doc.footnotes.length > 0, fonts !== null, evenAndOdd));
  if (fonts) {
    main.rel(REL.fontTable, "fontTable.xml");
    files["word/fontTable.xml"] = strToU8(fonts.table);
    files["word/_rels/fontTable.xml.rels"] = strToU8(fonts.rels);
    for (const [path, data] of fonts.files) files[`word/${path}`] = [data, { level: 6 }];
    overrides.push(["/word/fontTable.xml", FONT_TABLE_TYPE]);
  }
  if (doc.footnotes.length > 0) {
    const ctx = new PartContext(media, ids);
    const sep = (type: string, id: number, el: string) =>
      `<w:footnote w:type="${type}" w:id="${id}"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r>${el}</w:r></w:p></w:footnote>`;
    const notes = doc.footnotes.map((f) => `<w:footnote w:id="${f.id}">${blocksXml(f.blocks, ctx, d) || "<w:p/>"}</w:footnote>`).join("");
    files["word/footnotes.xml"] = strToU8(
      `${XML_HEADER}<w:footnotes ${BODY_NAMESPACES}>${sep("separator", -1, "<w:separator/>")}${sep("continuationSeparator", 0, "<w:continuationSeparator/>")}${notes}</w:footnotes>`,
    );
    const rels = ctx.relsXml();
    if (rels) files["word/_rels/footnotes.xml.rels"] = strToU8(rels);
    main.rel(REL.footnotes, "footnotes.xml");
    overrides.push(["/word/footnotes.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"]);
  }
  overrides.push(["/word/settings.xml", CT.settings]);
  if (doc.lists.length > 0) {
    files["word/numbering.xml"] = strToU8(numberingXml(doc.lists));
    overrides.push(["/word/numbering.xml", CT.numbering]);
  }
  files["word/_rels/document.xml.rels"] = strToU8(main.relsXml()!);

  for (const { path, data } of media.files.values()) files[`word/${path}`] = [data, { level: 0 }];

  files["docProps/core.xml"] = strToU8(coreXml(doc.properties));
  overrides.push(["/docProps/core.xml", CT.core]);

  files["_rels/.rels"] = strToU8(
    XML_HEADER +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="rId1" Type="${REL.officeDocument}" Target="word/document.xml"/>` +
      `<Relationship Id="rId2" Type="${REL.coreProps}" Target="docProps/core.xml"/>` +
      "</Relationships>",
  );
  files["[Content_Types].xml"] = strToU8(
    XML_HEADER +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Default Extension="png" ContentType="image/png"/>' +
      '<Default Extension="jpeg" ContentType="image/jpeg"/>' +
      (fonts ? `<Default Extension="odttf" ContentType="${OBFUSCATED_FONT_TYPE}"/>` : "") +
      overrides.map(([part, type]) => `<Override PartName="${part}" ContentType="${type}"/>`).join("") +
      "</Types>",
  );

  // [Content_Types].xml first, as Office writes it.
  const ordered: Zippable = { "[Content_Types].xml": files["[Content_Types].xml"]! };
  for (const [k, v] of Object.entries(files)) if (k !== "[Content_Types].xml") ordered[k] = v;
  return zipSync(ordered, { level: 6 });
}
