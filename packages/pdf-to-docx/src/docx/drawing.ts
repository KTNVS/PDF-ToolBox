import type { Drawing, GroupDrawing, PictureChild, PictureDrawing, Placement, ShapeDrawing, ShapeStyle, TextBoxDrawing } from "../doc.ts";
import { paragraphXml, type Defaults } from "./body.ts";
import type { PartContext } from "./parts.ts";
import { emu, esc } from "./xml.ts";

const URI_PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const URI_WPS = "http://schemas.microsoft.com/office/word/2010/wordprocessingShape";
const URI_WPG = "http://schemas.microsoft.com/office/word/2010/wordprocessingGroup";

/** Smallest frame Word handles well; zero-size frames are dropped by some readers. */
const MIN_EMU = 1270;

function ext(pt: number): number {
  return Math.max(MIN_EMU, emu(pt));
}

function colorXml(color: string, alpha: number): string {
  const a = alpha < 0.999 ? `<a:alpha val="${Math.round(Math.max(0, alpha) * 100000)}"/>` : "";
  return `<a:srgbClr val="${color}">${a}</a:srgbClr>`;
}

function styleXml(style: ShapeStyle): string {
  let x = style.fill ? `<a:solidFill>${colorXml(style.fill.color, style.fill.alpha)}</a:solidFill>` : "<a:noFill/>";
  if (style.stroke) {
    const s = style.stroke;
    const cap = s.cap === "round" ? "rnd" : s.cap === "square" ? "sq" : "flat";
    const join = s.join === "round" ? "<a:round/>" : s.join === "bevel" ? "<a:bevel/>" : '<a:miter lim="800000"/>';
    let dash = `<a:prstDash val="${s.dash}"/>`;
    if (s.custom && s.custom.length >= 2) {
      // Dash and space lengths in 1000ths of a percent of the line width.
      const pct = (v: number) => Math.max(1, Math.round((v / Math.max(0.01, s.width)) * 100000));
      let ds = "";
      for (let i = 0; i + 1 < s.custom.length; i += 2) ds += `<a:ds d="${pct(s.custom[i]!)}" sp="${pct(s.custom[i + 1]!)}"/>`;
      dash = `<a:custDash>${ds}</a:custDash>`;
    }
    x += `<a:ln w="${Math.min(20116800, Math.max(1, emu(s.width)))}" cap="${cap}"><a:solidFill>${colorXml(s.color, s.alpha)}</a:solidFill>${dash}${join}</a:ln>`;
  } else {
    x += "<a:ln><a:noFill/></a:ln>";
  }
  return x;
}

function xfrm(x: number, y: number, w: number, h: number, rot = 0, flipH = false, flipV = false): string {
  const deg = ((rot % 360) + 360) % 360;
  const attrs =
    (deg ? ` rot="${Math.round(deg * 60000)}"` : "") + (flipH ? ' flipH="1"' : "") + (flipV ? ' flipV="1"' : "");
  return `<a:xfrm${attrs}><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${ext(w)}" cy="${ext(h)}"/></a:xfrm>`;
}

function geometryXml(shape: ShapeDrawing): string {
  const w = ext(shape.width);
  const h = ext(shape.height);
  const pt = (x: number, y: number) => `<a:pt x="${Math.min(w, Math.max(0, emu(x)))}" y="${Math.min(h, Math.max(0, emu(y)))}"/>`;
  let path = "";
  for (const s of shape.geometry.segs) {
    if (s.op === "M") path += `<a:moveTo>${pt(s.x, s.y)}</a:moveTo>`;
    else if (s.op === "L") path += `<a:lnTo>${pt(s.x, s.y)}</a:lnTo>`;
    else if (s.op === "C") path += `<a:cubicBezTo>${pt(s.x1, s.y1)}${pt(s.x2, s.y2)}${pt(s.x, s.y)}</a:cubicBezTo>`;
    else path += "<a:close/>";
  }
  const fillAttr = shape.style.fill ? "" : ' fill="none"';
  return (
    '<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/>' +
    `<a:pathLst><a:path w="${w}" h="${h}"${fillAttr}>${path}</a:path></a:pathLst></a:custGeom>`
  );
}

function shapeXml(shape: ShapeDrawing, inGroup: boolean, ctx: PartContext, ox: number, oy: number): string {
  const id = ctx.ids.nextDrawing();
  return (
    "<wps:wsp>" +
    (inGroup ? `<wps:cNvPr id="${id}" name="Shape ${id}"/>` : "") +
    "<wps:cNvSpPr/>" +
    `<wps:spPr>${xfrm(shape.x - ox, shape.y - oy, shape.width, shape.height)}${geometryXml(shape)}${styleXml(shape.style)}</wps:spPr>` +
    '<wps:bodyPr rot="0" vert="horz" wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t" anchorCtr="0" upright="1"><a:noAutofit/></wps:bodyPr>' +
    "</wps:wsp>"
  );
}

function textBoxXml(box: TextBoxDrawing, inGroup: boolean, ctx: PartContext, d: Defaults, ox: number, oy: number): string {
  const id = ctx.ids.nextDrawing();
  const fill = box.fill ? `<a:solidFill><a:srgbClr val="${box.fill}"/></a:solidFill>` : "<a:noFill/>";
  const line = box.border
    ? `<a:ln w="${Math.min(20116800, Math.max(1, emu(box.border.width)))}"><a:solidFill><a:srgbClr val="${box.border.color}"/></a:solidFill></a:ln>`
    : "<a:ln><a:noFill/></a:ln>";
  // Text boxes can't hold section breaks or further drawings.
  const content =
    box.blocks
      .map((p) => paragraphXml({ ...p, section: null, inlines: p.inlines.filter((i) => i.type !== "drawing") }, ctx, d))
      .join("") || "<w:p/>";
  return (
    "<wps:wsp>" +
    (inGroup ? `<wps:cNvPr id="${id}" name="Text Box ${id}"/>` : "") +
    '<wps:cNvSpPr txBox="1"/>' +
    `<wps:spPr>${xfrm(box.x - ox, box.y - oy, box.width, box.height, box.rotation)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}${line}</wps:spPr>` +
    `<wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx>` +
    `<wps:bodyPr rot="0" vert="${box.vertical}" wrap="${box.wrap ? "square" : "none"}" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t" anchorCtr="0" upright="1"><a:noAutofit/></wps:bodyPr>` +
    "</wps:wsp>"
  );
}

function picXml(pic: PictureDrawing | PictureChild, ctx: PartContext, x: number, y: number): string {
  const rid = ctx.image(pic.image);
  const id = ctx.ids.nextDrawing();
  let crop = "";
  if (pic.crop) {
    const c = pic.crop;
    const v = (f: number) => Math.round(Math.max(0, Math.min(1, f)) * 100000);
    if (c.left + c.top + c.right + c.bottom > 0.0005) crop = `<a:srcRect l="${v(c.left)}" t="${v(c.top)}" r="${v(c.right)}" b="${v(c.bottom)}"/>`;
  }
  return (
    `<pic:pic xmlns:pic="${URI_PIC}">` +
    `<pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}" descr="${esc(pic.description)}"/><pic:cNvPicPr><a:picLocks noChangeAspect="1"/></pic:cNvPicPr></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rid}"/>${crop}<a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr>${xfrm(x, y, pic.width, pic.height, pic.rotation, pic.flipH, pic.flipV)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    "</pic:pic>"
  );
}

function groupXml(group: GroupDrawing, ctx: PartContext, d: Defaults): string {
  const ox = group.x;
  const oy = group.y;
  const w = ext(group.width);
  const h = ext(group.height);
  const children = group.children
    .map((c) => {
      if (c.kind === "shape") return shapeXml(c, true, ctx, ox, oy);
      if (c.kind === "textbox") return textBoxXml(c, true, ctx, d, ox, oy);
      return picXml(c, ctx, c.x - ox, c.y - oy);
    })
    .join("");
  return (
    "<wpg:wgp><wpg:cNvGrpSpPr/>" +
    `<wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w}" cy="${h}"/><a:chOff x="0" y="0"/><a:chExt cx="${w}" cy="${h}"/></a:xfrm></wpg:grpSpPr>` +
    children +
    "</wpg:wgp>"
  );
}

function frame(placement: Placement, width: number, height: number, name: string, descr: string, graphic: string, ctx: PartContext, lockAspect: boolean): string {
  const id = ctx.ids.nextDrawing();
  const cx = ext(width);
  const cy = ext(height);
  const docPr = `<wp:docPr id="${id}" name="${esc(name)} ${id}"${descr ? ` descr="${esc(descr)}"` : ""}/>`;
  const gfp = lockAspect ? '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>' : "<wp:cNvGraphicFramePr/>";
  if (placement.kind === "inline") {
    return (
      '<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
      `<wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>${docPr}${gfp}${graphic}` +
      "</wp:inline></w:drawing>"
    );
  }
  const side = placement.wrapSide === "left" ? "left" : placement.wrapSide === "right" ? "right" : "bothSides";
  const wrap = placement.wrap === "square" ? `<wp:wrapSquare wrapText="${side}"/>` : placement.wrap === "topAndBottom" ? "<wp:wrapTopAndBottom/>" : "<wp:wrapNone/>";
  // Distances from the text (unsigned EMU).
  const dist = (v: number | undefined) => Math.max(0, emu(v ?? 0));
  const wd = placement.wrapDist;
  return (
    `<w:drawing><wp:anchor distT="${dist(wd?.top)}" distB="${dist(wd?.bottom)}" distL="${dist(wd?.left)}" distR="${dist(wd?.right)}" simplePos="0" relativeHeight="${Math.max(1, Math.round(placement.z))}" behindDoc="${placement.behindText ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1">` +
    '<wp:simplePos x="0" y="0"/>' +
    `<wp:positionH relativeFrom="page"><wp:posOffset>${emu(placement.x)}</wp:posOffset></wp:positionH>` +
    `<wp:positionV relativeFrom="${placement.yFrom ?? "page"}"><wp:posOffset>${emu(placement.y)}</wp:posOffset></wp:positionV>` +
    `<wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>${wrap}${docPr}${gfp}${graphic}` +
    "</wp:anchor></w:drawing>"
  );
}

const graphic = (uri: string, body: string) => `<a:graphic><a:graphicData uri="${uri}">${body}</a:graphicData></a:graphic>`;

/** Shapes and groups are Word 2010 features; wrapping them tells older readers to skip them. */
const alternate = (requires: "wps" | "wpg", drawing: string) =>
  `<mc:AlternateContent><mc:Choice Requires="${requires}">${drawing}</mc:Choice><mc:Fallback/></mc:AlternateContent>`;

export function drawingXml(drawing: Drawing, ctx: PartContext, d: Defaults): string {
  switch (drawing.kind) {
    case "picture":
      return frame(drawing.placement, drawing.width, drawing.height, "Picture", drawing.description, graphic(URI_PIC, picXml(drawing, ctx, 0, 0)), ctx, true);
    case "shape":
      return alternate("wps", frame(drawing.placement, drawing.width, drawing.height, "Shape", "", graphic(URI_WPS, shapeXml(drawing, false, ctx, drawing.x, drawing.y)), ctx, false));
    case "textbox":
      return alternate("wps", frame(drawing.placement, drawing.width, drawing.height, "Text Box", "", graphic(URI_WPS, textBoxXml(drawing, false, ctx, d, drawing.x, drawing.y)), ctx, false));
    case "group":
      return alternate("wpg", frame(drawing.placement, drawing.width, drawing.height, "Group", "", graphic(URI_WPG, groupXml(drawing, ctx, d)), ctx, false));
  }
}
