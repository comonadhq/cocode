import { IMAGE_DIMENSIONS_HEADER_BYTES } from "@cocode/shared/imageDimensions";
import { notebookOutputGroups, notebookStreamText } from "@cocode/shared/notebookOutput";
import { type RtfDecoder, rtfCodePageDecoder, rtfFontDecoder } from "@cocode/shared/rtfEncoding";
import { decodeHTMLAttribute } from "entities";
import type JSZip from "jszip";
import { terminalOutputPlainText } from "@cocode/shared/terminalOutput";

import { type OfficeWorkerResult, type NotebookCell } from "./officePreviewProtocol";
import { isPreviewError, PreviewError } from "./previewFailure";
import { officeXmlDecoder } from "./officeArchive";
import {
  archivePath,
  escape,
  find,
  imageFits,
  parseXml,
  repeat,
  text,
  type XmlNode,
} from "./documentPreviewXml";

const TABLE_PREVIEW_MAX_ROWS = 500;
const TABLE_PREVIEW_MAX_COLUMNS = 50;
const NOTEBOOK_OSC_PATTERN =
  // oxlint-disable-next-line no-control-regex -- Saved output can contain OSC controls ending in BEL or ST.
  /(?:\u001b\]|\u009d)[^\u0007\u001b\u009c\u009d]*(?:\u0007|\u001b\\|\u009c)/gu;
const notebookPlainText = (text: string) =>
  terminalOutputPlainText(text.replaceAll(NOTEBOOK_OSC_PATTERN, ""));

function base64ImageFits(base64: string) {
  return (
    /^[a-z\d+/]*={0,2}$/i.test(base64) &&
    base64.length % 4 !== 1 &&
    (!base64.endsWith("=") || base64.length % 4 === 0) &&
    imageFits(
      Uint8Array.from(
        atob(base64.slice(0, 4 * Math.ceil(IMAGE_DIMENSIONS_HEADER_BYTES / 3))),
        (char) => char.charCodeAt(0),
      ),
    )
  );
}
function htmlImagesFit(html: string) {
  // HTML attribute entities can obscure a data URL until the client parses it.
  for (const match of decodeHTMLAttribute(html).matchAll(
    /(?<=[\t\n\f\r "'/])src[\t\n\f\r ]*=[\t\n\f\r ]*(["'])[\t\n\f\r ]*data:image\/(?:png|jpeg|gif|webp);base64,([a-z\d+/\t\n\f\r ]*(?:=[\t\n\f\r ]*){0,2})\1|data:image\/(?:png|jpeg|gif|webp);base64,([a-z\d+/]*={0,2})/gi,
  ))
    if (!base64ImageFits(match[2]?.replaceAll(/[\t\n\f\r ]/g, "") ?? match[3]!)) return false;
  return true;
}
async function imageData(archive: JSZip, path: string | null): Promise<string> {
  if (!path) return "";
  const mime = (
    { png: "png", jpg: "jpeg", jpeg: "jpeg", gif: "gif", webp: "webp" } as Record<string, string>
  )[path.split(".").at(-1)?.toLowerCase() ?? ""];
  const entry = archive.file(path);
  if (!mime || !entry) return "";
  const bytes = await entry.async("uint8array");
  if (bytes.length > 4 * 1024 * 1024 || !imageFits(bytes)) return "";
  reserveMarkup(4 * Math.ceil(bytes.length / 3) + 100);
  return `data:image/${mime};base64,${await entry.async("base64")}`;
}
let markupBytes = 0;
const odfNotes: string[] = [];
function reserveMarkup(size: number) {
  markupBytes += size;
  if (markupBytes > 16 * 1024 * 1024) throw new PreviewError({ code: "rendered-too-large" });
}
function boundedMarkup(value: string): string {
  reserveMarkup(value.length);
  return value;
}
function odfListStart(node: XmlNode | undefined): number | undefined {
  const start = node?.attrs["text:start-value"]?.trim();
  if (!start || !/^[+-]?\d+$/.test(start)) return undefined;
  const value = Number(start);
  return value >= 0 && value <= 2_147_483_647 ? value : undefined;
}
function odfListWrapper(item: XmlNode) {
  return (
    item.name === "text:list-item" &&
    item.children.some((child) => child.name === "text:list") &&
    !item.children.some((child) => child.name === "text:p" || child.name === "text:h")
  );
}
// Writer hides text whose character style sets text:display="none"; a style without it inherits from its
// parent style, and a span whose styles set nothing inherits from the enclosing span.
// ODF 1.3 Part 3 §19.510: parent-style-name names a common style, never an automatic one.
// Paragraph styles hide their paragraph's text the same way, within the paragraph family.
function odfStyle(
  styles: Map<string, XmlNode>,
  family: "text" | "paragraph" | "graphic" | "presentation",
  name = "",
) {
  if (!name) return undefined;
  const found: Partial<Record<string, string>> = {};
  let style = styles.get(`auto\n${family}\n${name}`) ?? styles.get(`common\n${family}\n${name}`);
  for (const seen = new Set<XmlNode>(); style && !seen.has(style);) {
    seen.add(style);
    const properties =
      style.children.find((child) => child.name === "style:text-properties")?.attrs ?? {};
    for (const key of [
      "text:display",
      "fo:font-weight",
      "fo:font-style",
      "style:text-underline-style",
      "style:text-line-through-style",
      "style:text-position",
    ]) {
      const value = properties[key]?.trim();
      if (value) found[key] ??= value;
    }
    style = styles.get(`common\n${family}\n${style.attrs["style:parent-style-name"] ?? ""}`);
  }
  const on = (value: string | undefined) =>
    value === undefined ? undefined : value !== "none" && value !== "normal";
  const position = found["style:text-position"]?.split(/\s+/, 1)[0];
  const offset =
    position === "super" ? 1 : position === "sub" ? -1 : Number.parseFloat(position ?? "");
  const script: "sup" | "sub" | null | undefined =
    position === undefined ? undefined : offset > 0 ? "sup" : offset < 0 ? "sub" : null;
  const weight = found["fo:font-weight"];
  return {
    bold: weight === undefined ? undefined : /^(?:bold|[6-9]00)$/.test(weight),
    italic: on(found["fo:font-style"]),
    hidden: found["text:display"] === undefined ? undefined : found["text:display"] === "none",
    underline: on(found["style:text-underline-style"]),
    strike: on(found["style:text-line-through-style"]),
    script,
    normalWeight: /^(?:normal|400)$/.test(weight ?? ""),
    normalStyle: found["fo:font-style"] === "normal",
  };
}
// Writer recomputes hidden-text and hidden-paragraph fields from text:condition on load and ignores
// the saved text:is-hidden, so only a literal condition can be decided here; others stay undecided.
function odfFieldHidden(field: XmlNode): boolean | undefined {
  const condition = (field.attrs["text:condition"] ?? "")
    .trim()
    .replace(/^ooow:/, "")
    .trim();
  if (!condition || /^false$/i.test(condition)) return false;
  if (/^true$/i.test(condition)) return true;
  return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(condition) ? Number(condition) !== 0 : undefined;
}
interface OdfStyles {
  readonly definitions: Map<string, XmlNode>;
  readonly hiddenLayers: ReadonlySet<string>;
}
function containsOdfDrawing(node: XmlNode): boolean {
  return (
    node.name.startsWith("draw:") ||
    ((node.name === "text:span" || node.name === "text:a") &&
      node.children.some(containsOdfDrawing))
  );
}
interface OdfDecorations {
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline: boolean;
  readonly strike: boolean;
  readonly script: "sup" | "sub" | null;
}
const noDecorations: OdfDecorations = { underline: false, strike: false, script: null };
async function odfHtml(
  node: XmlNode,
  archive: JSZip,
  styles: OdfStyles,
  imageAlt = "",
  inRepeatedRow = false,
  list: [string, number] = ["", 0],
  parentNumberFormat?: string,
  listEnds = new Map<string, number>(),
  hidden = false,
  decorations = noDecorations,
): Promise<string> {
  if (styles.hiddenLayers.has(node.attrs["draw:layer"] ?? "")) return "";
  if (
    hidden &&
    ["#text", "text:s", "text:tab", "text:line-break", "text:note", "draw:image"].includes(
      node.name,
    )
  )
    return "";
  const decorate = (value: string) => {
    if (!value) return "";
    const { strike, underline, script } = decorations;
    const struck = strike ? `<s>${value}</s>` : value;
    const content = underline ? `<u>${struck}</u>` : struck;
    return boundedMarkup(script ? `<${script}>${content}</${script}>` : content);
  };
  if (node.name === "#text") return decorate(escape(node.text));
  if (node.name === "text:s" || node.name === "text:tab") {
    const whitespace = node.name === "text:tab" ? "&#9;" : text(node);
    return whitespace ? decorate(`<span data-odf-whitespace>${whitespace}</span>`) : "";
  }
  if (node.name === "text:line-break") return boundedMarkup("<br>");
  if (node.name === "text:hidden-text") {
    const value = node.attrs["text:string-value"];
    const fieldHidden = odfFieldHidden(node);
    if (fieldHidden) return "";
    if (fieldHidden === false && value !== undefined) return hidden ? "" : decorate(escape(value));
  }
  if (node.name === "text:p" || node.name === "text:h") {
    // A frame or note anchored here holds its own paragraphs, whose fields do not hide this one.
    const ownFields = (parent: XmlNode): XmlNode[] =>
      parent.children.flatMap((child) =>
        child.name === "text:hidden-paragraph"
          ? [child]
          : child.name === "text:p" || child.name === "text:h"
            ? []
            : ownFields(child),
      );
    const fields = ownFields(node);
    if (fields.length && fields.every((field) => odfFieldHidden(field))) return "";
  }
  if (node.name === "text:note") {
    const mark = `<sup>${escape(find(node, "text:note-citation", "text:note-body").map(text).join(""))}</sup>`;
    const [body] = find(node, "text:note-body");
    const html = body ? (await odfHtml(body, archive, styles)).trimStart() : "";
    const open = /^<p(?:\s[^>]*)?>/.exec(html);
    odfNotes.push(
      open
        ? `${open[0]}${boundedMarkup(mark)}${html.slice(open[0].length)}`
        : `${boundedMarkup(`<p>${mark}</p>`)}${html}`,
    );
    return decorate(mark);
  }
  if (node.name === "draw:image") {
    const src = await imageData(
      archive,
      archivePath("content.xml", node.attrs["xlink:href"] ?? ""),
    );
    return src ? `<img src="${src}" alt="${boundedMarkup(escape(imageAlt))}">` : "";
  }
  if (
    [
      "office:annotation",
      "presentation:notes",
      "svg:title",
      "svg:desc",
      "text:tracked-changes",
      "office:scripts",
      "draw:object",
      "draw:object-ole",
      "text:table-of-content-source",
      "text:illustration-index-source",
      "text:table-index-source",
      "text:object-index-source",
      "text:user-index-source",
      "text:alphabetical-index-source",
      "text:bibliography-source",
      "table:covered-table-cell",
    ].includes(node.name) ||
    (node.name === "text:section" && node.attrs["text:display"]?.trim() === "none") ||
    // LibreOffice marks objects hidden on screen "none", or "printer" when they still print.
    ["none", "printer"].includes(node.attrs["drawooo:display"]?.trim() ?? "")
  )
    return "";
  const childImageAlt =
    node.name === "draw:frame"
      ? ["svg:title", "svg:desc"]
          .map((name) => node.children.find((child) => child.name === name))
          .map((child) => (child ? text(child).trim() : ""))
          .filter(Boolean)
          .join(" ")
      : "";
  const paragraph = node.name === "text:p" || node.name === "text:h";
  const drawing = node.name.startsWith("draw:");
  const inline = node.name === "text:span" || paragraph;
  const resolvedStyle = inline
    ? odfStyle(styles.definitions, paragraph ? "paragraph" : "text", node.attrs["text:style-name"])
    : drawing && node.attrs["draw:style-name"]
      ? odfStyle(styles.definitions, "graphic", node.attrs["draw:style-name"])
      : drawing
        ? odfStyle(styles.definitions, "presentation", node.attrs["presentation:style-name"])
        : undefined;
  const childHidden = resolvedStyle?.hidden ?? hidden;
  const style = node.name === "text:h" ? undefined : resolvedStyle;
  const inherited = drawing && node.name !== "draw:text-box" ? noDecorations : decorations;
  const childDecorations = {
    underline: style?.underline ?? inherited.underline,
    strike: style?.strike ?? inherited.strike,
    script: style?.script === undefined ? inherited.script : style.script,
  };
  const repeatedRow =
    node.name === "table:table-row"
      ? Number(node.attrs["table:number-rows-repeated"]) > 1
      : inRepeatedRow;
  // Sub-lists nest directly in list items; a list in a table cell, frame or note restarts at level 1.
  const nextList: [string, number] =
    node.name === "text:list"
      ? [node.attrs["text:style-name"] || list[0], list[1] + 1]
      : node.name === "text:list-item" || node.name === "text:list-header"
        ? list
        : ["", 0];
  const numberStyle =
    node.name === "text:list"
      ? styles.definitions
          .get(nextList[0])
          ?.children.find(
            (level) =>
              level.name === "text:list-level-style-number" &&
              level.attrs["text:level"] === String(nextList[1]),
          )
      : undefined;
  const format = numberStyle?.attrs["style:num-format"];
  const numberingLevel = format ? numberStyle : undefined;
  const bold = style?.bold ?? inherited.bold ?? false;
  const italic = style?.italic ?? inherited.italic ?? false;
  const wrap = (run: string) => {
    if (!run || (!bold && !italic) || (node.name === "text:span" && childHidden)) return run;
    const emphasis = italic ? `<em>${run}</em>` : run;
    const marked = bold ? `<strong>${emphasis}</strong>` : emphasis;
    reserveMarkup(marked.length - run.length);
    return marked;
  };
  let content = "";
  let run = "";
  const children = inline
    ? node.children.flatMap((item) => (item.name === "text:a" ? item.children : [item]))
    : node.children;
  for (const child of children) {
    const split = inline && (bold || italic) && containsOdfDrawing(child);
    const html = await odfHtml(
      child,
      archive,
      styles,
      childImageAlt,
      repeatedRow,
      nextList,
      format,
      listEnds,
      childHidden,
      split && child.name === "text:span"
        ? { ...childDecorations, bold, italic }
        : childDecorations,
    );
    if (split && html) {
      content += wrap(run) + html;
      run = "";
    } else run += html;
  }
  content += wrap(run);
  if (paragraph && childHidden && !content) return "";
  if (odfListWrapper(node) || (node.name === "text:list-item" && parentNumberFormat === ""))
    return content;
  const tags: Record<string, string> = {
    "text:p": "p",
    "text:h": "h2",
    "text:span": "span",
    "text:list": numberingLevel ? "ol" : "ul",
    "text:list-item": "li",
    "table:table": "table",
    "table:table-row": "tr",
    "table:table-cell": "td",
    "text:ruby": "ruby",
    "text:ruby-text": "rt",
  };
  const level = node.name === "text:h" ? Number(node.attrs["text:outline-level"]) : NaN;
  const tag =
    Number.isSafeInteger(level) && level >= 1 ? `h${Math.min(level, 6)}` : tags[node.name];
  if (!tag || (tag === "span" && childHidden)) return content;
  const count =
    tag === "tr"
      ? repeat(node.attrs["table:number-rows-repeated"], TABLE_PREVIEW_MAX_ROWS)
      : tag === "td"
        ? repeat(node.attrs["table:number-columns-repeated"], TABLE_PREVIEW_MAX_COLUMNS)
        : 1;
  // A list split by a paragraph continues the one it names, or the last one in its style and level.
  const styleKey = `${nextList[0]}\n${nextList[1]}`;
  const continueKey =
    node.attrs["text:continue-list"] ??
    (node.attrs["text:continue-numbering"] === "true" ? styleKey : undefined);
  const continuedFrom = numberingLevel && continueKey ? listEnds.get(continueKey) : undefined;
  let start =
    continuedFrom === undefined
      ? odfListStart(tag === "li" && parentNumberFormat ? node : numberingLevel)
      : continuedFrom + 1;
  if (numberingLevel) {
    const first = node.children.find((item) => item.name === "text:list-item");
    if (continuedFrom === undefined && first && odfListWrapper(first)) start = (start ?? 1) + 1;
    let last = (start ?? 1) - 1;
    for (const item of node.children)
      if (item.name === "text:list-item" && !odfListWrapper(item))
        last = odfListStart(item) ?? last + 1;
    listEnds.set(styleKey, last);
    if (node.attrs["xml:id"]) listEnds.set(node.attrs["xml:id"], last);
  }
  let attributes = start === undefined ? "" : ` ${tag === "ol" ? "start" : "value"}="${start}"`;
  if (style?.normalWeight) attributes += " data-odf-normal-weight";
  if (style?.normalStyle) attributes += " data-odf-normal-style";
  if (format && /^[aAiI]$/.test(format)) attributes += ` type="${format}"`;
  // Spans on repeated cells or rows would multiply past the preview's table limits.
  if (tag === "td" && count === 1)
    for (const [name, attr, max] of [
      ["colspan", "table:number-columns-spanned", TABLE_PREVIEW_MAX_COLUMNS],
      ["rowspan", "table:number-rows-spanned", repeatedRow ? 1 : TABLE_PREVIEW_MAX_ROWS],
    ] as const) {
      const span = Number(node.attrs[attr]);
      if (max > 1 && Number.isSafeInteger(span) && span > 1)
        attributes += ` ${name}="${Math.min(span, max)}"`;
    }
  const markup = `<${tag}${attributes}>${content}</${tag}>`;
  reserveMarkup(count * markup.length - content.length);
  return markup.repeat(count);
}
// A drawing can contain paragraphs of its own, even when anchored inside cell text.
function withoutOdsDrawings(node: XmlNode): XmlNode | undefined {
  if (node.name.startsWith("draw:")) return undefined;
  let children: XmlNode[] | undefined;
  for (const [index, child] of node.children.entries()) {
    const content = withoutOdsDrawings(child);
    if (content !== child) children ??= node.children.slice(0, index);
    if (content) children?.push(content);
  }
  return children ? { ...node, children } : node;
}
function odsCellText(cell: XmlNode): string {
  const paragraphs = cell.children
    .filter((child) => child.name !== "office:annotation")
    .map(withoutOdsDrawings)
    .flatMap((child) => (!child ? [] : child.name === "text:p" ? [child] : find(child, "text:p")))
    .map(text);
  return paragraphs.some(Boolean) ? paragraphs.join("\n") : "";
}
function odsColumnRunEnd(node: XmlNode, start: number): number {
  const end = start + repeat(node.attrs["table:number-columns-repeated"], Number.MAX_SAFE_INTEGER);
  if (!Number.isSafeInteger(end)) throw new PreviewError({ code: "repeated-content-invalid" });
  return end;
}
export async function openDocument(
  archive: JSZip,
  kind: "odt" | "ods" | "odp",
): Promise<OfficeWorkerResult> {
  markupBytes = 0;
  odfNotes.length = 0;
  const content = await archive.file("content.xml")?.async("uint8array");
  if (!content?.length) throw new PreviewError({ code: "odf-no-content" });
  const root = parseXml(officeXmlDecoder(content).decode(content));
  if (kind === "ods") {
    const tables = find(root, "table:table");
    if (!tables.length || tables.length > 100) throw new PreviewError({ code: "ods-sheet-count" });
    const hidden = new Set<string>();
    for (const style of find(root, "style:style", "office:body"))
      if (style.attrs["style:family"] === "table" && style.attrs["style:name"])
        if (find(style, "style:table-properties")[0]?.attrs["table:display"]?.trim() === "false")
          hidden.add(style.attrs["style:name"]);
    const visible = tables.filter((table) => !hidden.has(table.attrs["table:style-name"] ?? ""));
    if (!visible.length) throw new PreviewError({ code: "ods-sheet-count" });
    let cellBytes = 0;
    return {
      type: "ods",
      sheets: visible.map((table) => {
        const rows: string[][] = [];
        const rowIndexes: number[] = [];
        let truncated = false;
        const pendingEmptyRows: number[] = [];
        // Calc hides rows and columns whose table:visibility is collapse or filter. The preview drops
        // them and labels the rest with their real positions, so addresses still match Calc.
        const shown = (node: XmlNode) =>
          !["collapse", "filter"].includes(node.attrs["table:visibility"]?.trim() ?? "");
        const columnIndexes: number[] = [];
        const omittedColumns: { start: number; end: number }[] = [];
        const addVisibleColumns = (start: number, end: number) => {
          while (start < end && columnIndexes.length < TABLE_PREVIEW_MAX_COLUMNS)
            columnIndexes.push(start++);
          if (start < end) omittedColumns.push({ start, end });
        };
        // Skip hidden runs without expanding them into individual columns.
        let sourceColumn = 0;
        let hidesColumns = false;
        for (const column of find(table, "table:table-column")) {
          const end = odsColumnRunEnd(column, sourceColumn);
          if (shown(column)) addVisibleColumns(sourceColumn, end);
          else hidesColumns = true;
          sourceColumn = end;
        }
        addVisibleColumns(sourceColumn, Number.MAX_SAFE_INTEGER);
        let sourceRow = 0;
        let hidesRows = false;
        for (const row of find(table, "table:table-row")) {
          const firstRow = sourceRow;
          sourceRow += repeat(row.attrs["table:number-rows-repeated"], Number.MAX_SAFE_INTEGER);
          if (!shown(row)) {
            hidesRows = true;
            continue;
          }
          const cells: string[] = [];
          let column = 0;
          for (const cell of row.children.filter((child) =>
            ["table:table-cell", "table:covered-table-cell"].includes(child.name),
          )) {
            const value =
              cell.name === "table:covered-table-cell"
                ? ""
                : odsCellText(cell) ||
                  cell.attrs["office:value"] ||
                  cell.attrs["office:date-value"] ||
                  cell.attrs["office:time-value"] ||
                  cell.attrs["office:boolean-value"] ||
                  cell.attrs["office:string-value"] ||
                  "";
            const end = odsColumnRunEnd(cell, column);
            if ((columnIndexes[cells.length] ?? Infinity) < end && value.length > 10_000)
              throw new PreviewError({ code: "ods-cell-too-large" });
            while ((columnIndexes[cells.length] ?? Infinity) < end) cells.push(value);
            if (value && !truncated) {
              // Find the first omitted range whose exclusive end is after this run starts.
              let lower = 0;
              let upper = omittedColumns.length;
              while (lower < upper) {
                const middle = Math.floor((lower + upper) / 2);
                if (omittedColumns[middle]!.end <= column) lower = middle + 1;
                else upper = middle;
              }
              truncated = (omittedColumns[lower]?.start ?? Infinity) < end;
            }
            column = end;
          }
          while (cells.at(-1) === "") cells.pop();
          const count = Math.min(sourceRow - firstRow, TABLE_PREVIEW_MAX_ROWS + 1);
          if (!cells.length) {
            for (let i = 0; i < count && pendingEmptyRows.length <= TABLE_PREVIEW_MAX_ROWS; i++)
              pendingEmptyRows.push(firstRow + i);
            continue;
          }
          for (const index of pendingEmptyRows) {
            if (rows.length >= TABLE_PREVIEW_MAX_ROWS) break;
            rows.push([]);
            rowIndexes.push(index);
          }
          pendingEmptyRows.length = 0;
          if (rows.length + count > TABLE_PREVIEW_MAX_ROWS) truncated = true;
          if (rows.length >= TABLE_PREVIEW_MAX_ROWS) break;
          for (let i = 0; i < count && rows.length < TABLE_PREVIEW_MAX_ROWS; i++) {
            cellBytes += cells.reduce((size, cell) => size + cell.length, 0);
            if (cellBytes > 8 * 1024 * 1024) throw new PreviewError({ code: "ods-too-much-text" });
            rows.push(cells);
            rowIndexes.push(firstRow + i);
          }
        }
        return {
          name: table.attrs["table:name"]?.trim() ? table.attrs["table:name"] : undefined,
          rows,
          rowCount: rows.length,
          columns: rows.length && rows.reduce((columns, row) => Math.max(columns, row.length), 1),
          truncated,
          rowIndexes: hidesRows ? rowIndexes : undefined,
          columnIndexes: hidesColumns ? columnIndexes : undefined,
        };
      }),
    };
  }
  const pages = kind === "odp" ? find(root, "draw:page") : find(root, "office:text");
  if (!pages.length || pages.length > 500) throw new PreviewError({ code: "odf-page-count" });
  const definitions = new Map<string, XmlNode>();
  const hiddenLayers = new Set<string>();
  let named: XmlNode[] = [];
  const styles = await archive.file("styles.xml")?.async("uint8array");
  try {
    if (styles?.length) {
      const styleRoot = parseXml(officeXmlDecoder(styles).decode(styles));
      named = find(styleRoot, "office:styles");
      if (kind === "odp")
        for (const layer of find(styleRoot, "draw:layer")) {
          const name = layer.attrs["draw:name"];
          if (name && ["none", "printer"].includes(layer.attrs["draw:display"]?.trim() ?? ""))
            hiddenLayers.add(name);
        }
    }
  } catch (cause) {
    if (!isPreviewError(cause) && !(cause instanceof RangeError)) throw cause;
  }
  const collectStyles = (part: XmlNode, prefix: "common" | "auto") => {
    for (const style of find(part, "text:list-style", "office:body"))
      if (style.attrs["style:name"]) definitions.set(style.attrs["style:name"], style);
    for (const style of find(part, "style:style", "office:body")) {
      const family = style.attrs["style:family"];
      const name = style.attrs["style:name"];
      if (
        name &&
        (family === "text" ||
          family === "paragraph" ||
          (kind === "odp" && (family === "graphic" || family === "presentation")))
      )
        definitions.set(`${prefix}\n${family}\n${name}`, style);
    }
  };
  for (const part of named) collectStyles(part, "common");
  collectStyles(root, "auto");
  const rendered = [];
  for (const page of pages) {
    const html = await odfHtml(page, archive, { definitions, hiddenLayers });
    rendered.push({
      title: page.attrs["draw:name"]?.trim() ? page.attrs["draw:name"] : undefined,
      html: odfNotes.length
        ? `${html}${boundedMarkup("<hr>")}${odfNotes.splice(0).join("")}`
        : html,
    });
  }
  return { type: "document", navigation: kind === "odp" ? "slide" : "page", pages: rendered };
}
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function notebookText(value: unknown, limit = 256_000): string {
  const result =
    typeof value === "string"
      ? value
      : Array.isArray(value)
        ? value.filter((part) => typeof part === "string").join("")
        : "";
  if (result.length > limit) throw new PreviewError({ code: "notebook-cell-too-large" });
  return result;
}
// IPython traceback frames carry ANSI SGR colors and may omit a final newline.
function tracebackLines(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const frames = value
    .filter((frame): frame is string => typeof frame === "string")
    .map(notebookPlainText);
  return frames.map((frame, index) =>
    index && !frames[index - 1]!.endsWith("\n") ? `\n${frame}` : frame,
  );
}
export function openNotebook(bytes: ArrayBuffer): OfficeWorkerResult {
  const notebook = record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  if (notebook.nbformat !== 4 || !Array.isArray(notebook.cells) || notebook.cells.length > 500)
    throw new PreviewError({ code: "notebook-unsupported" });
  const metadata = record(notebook.metadata);
  const kernelspec = record(metadata.kernelspec);
  const explicitLanguage = [record(metadata.language_info).name, kernelspec.language].find(
    (value): value is string => typeof value === "string" && value !== "",
  );
  const kernelName = typeof kernelspec.name === "string" ? kernelspec.name.toLowerCase() : "";
  // ipykernel names its kernel "python3"; IJulia writes "julia-<spec>-<debug>-<major>.<minor>".
  const language =
    (
      explicitLanguage ??
      (kernelName === "python3" ? "python" : /^julia(?:-|$)/.test(kernelName) ? "julia" : "")
    )
      .replaceAll(/[^a-z\d+#-]/gi, "")
      .slice(0, 40) || "text";
  const cells: NotebookCell[] = notebook.cells.map((value) => {
    const cell = record(value);
    // Count outputs as shown: consecutive stream records of one name join into one block.
    const groups = Array.from(
      notebookOutputGroups(Array.isArray(cell.outputs) ? cell.outputs : [], notebookText),
    );
    if (groups.length > 100) throw new PreviewError({ code: "notebook-too-many-outputs" });
    return {
      kind: cell.cell_type === "markdown" ? "markdown" : cell.cell_type === "code" ? "code" : "raw",
      source: notebookText(cell.source),
      outputs: Array.from(groups, (group) => {
        if (group.kind === "stream") {
          return {
            kind: "text" as const,
            text: notebookStreamText(group.text, notebookPlainText),
          };
        }
        const output = record(group.output);
        const data = record(output.data);
        for (const mime of ["image/png", "image/jpeg", "image/gif", "image/webp"]) {
          if (data[mime]) {
            const base64 = notebookText(data[mime], 4 * 1024 * 1024).replaceAll(/\s/g, "");
            if (base64ImageFits(base64))
              return { kind: "image" as const, text: `data:${mime};base64,${base64}` };
          }
        }
        const html = notebookText(data["text/html"]);
        if (html.trim() && htmlImagesFit(html)) return { kind: "html" as const, text: html };
        // Jupyter writes an empty or control-only text/plain beside the Markdown it renders.
        const plainIsBlank = !notebookPlainText(notebookText(data["text/plain"])).trim();
        const raw = notebookText(
          output.text ??
            (plainIsBlank ? undefined : data["text/plain"]) ??
            data["text/markdown"] ??
            tracebackLines(output.traceback),
        );
        const text =
          output.output_type === "stream"
            ? notebookStreamText(raw, notebookPlainText)
            : notebookPlainText(raw);
        if (text.trim() || output.output_type !== "error") return { kind: "text" as const, text };
        const summary = [output.ename, output.evalue]
          .filter((part) => typeof part === "string")
          .map((part) => notebookPlainText(notebookText(part)))
          .filter((part) => part.trim().length > 0)
          .join(": ");
        return { kind: "text" as const, text: summary };
      }).filter((output) => output.text.trim().length > 0),
    };
  });
  return { type: "notebook", language, cells };
}

// Characters RTF writes as control symbols (`\~`) and control words (`\emspace`).
const RTF_CHARACTERS = new Map([
  ["~", "\u00a0"],
  ["_", "\u2011"],
  ["-", "\u00ad"],
  ["tab", "\t"],
  ["endash", "–"],
  // oxlint-disable-next-line cocode/no-em-dash-copy -- Preserve the RTF document's punctuation.
  ["emdash", "—"],
  ["bullet", "•"],
  ["lquote", "‘"],
  ["rquote", "’"],
  ["ldblquote", "“"],
  ["rdblquote", "”"],
  ["enspace", "\u2002"],
  ["emspace", "\u2003"],
  ["qmspace", "\u2005"],
  ["zwbo", "\u200b"],
  ["zwnbo", "\u2060"],
  ["zwnj", "\u200c"],
  ["zwj", "\u200d"],
  ["ltrmark", "\u200e"],
  ["rtlmark", "\u200f"],
]);

const RTF_UNDERLINE_WORD =
  /^(?:ul|uld|uldash|uldashd|uldashdd|uldb|ulhair|ulhwave|ulldash|ulth|ulthd|ulthdash|ulthdashd|ulthdashdd|ulthldash|ululdbwave|ulw|ulwave)$/;

export function openRtf(bytes: ArrayBuffer): OfficeWorkerResult {
  // Keep byte offsets intact for binary destinations and multibyte code pages.
  const input = new Uint8Array(bytes);
  let source = "";
  for (let offset = 0; offset < input.length; offset += 8192)
    source += String.fromCharCode(...input.subarray(offset, offset + 8192));
  if (!source.startsWith("{\\rtf")) throw new PreviewError({ code: "rtf-invalid" });
  const ansiDecoder: RtfDecoder = new TextDecoder("windows-1252");
  let state = {
    skip: false,
    nestedTableProperties: false,
    deleted: false,
    hiddenText: false,
    inTable: false,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    script: null as "sup" | "sub" | null,
    uc: 1,
    font: 0,
    fontTable: false,
    fontFile: false,
    decoder: ansiDecoder,
  };
  // A font's \cpg, else its \fcharset, encodes the bytes written in that font. A \cpg inside
  // \fontfile encodes the font's file name instead.
  const fonts = new Map<number, RtfDecoder>();
  let defaultFont = 0;
  const stack: (typeof state)[] = [];
  let html = "";
  const pages: { title: undefined; html: string }[] = [];
  let completedLength = 0;
  // Footnotes follow the page text, as in ODT previews; noteDepth marks the open footnote group.
  let notes = "";
  let noteCount = 0;
  let noteDepth: number | undefined;
  let noteParent = "";
  const finishPage = () => {
    if (pages.length >= 500) throw new PreviewError({ code: "rtf-too-many-pages" });
    pages.push({
      title: undefined,
      html: `<p data-rtf-whitespace>${html}</p>${notes && `<hr>${notes}`}`,
    });
    completedLength += html.length;
    html = notes = "";
    nestedRowEnd = -1;
  };
  let nestedRowEnd = -1;
  let run = "";
  let fallback = 0;
  const hidden = () => state.skip || state.deleted || state.hiddenText;
  // A table cell's lines share its column, so the row stays on one line.
  const lineBreak = () => (state.inTable ? " " : "<br>");
  const encoded = new Uint8Array(bytes.byteLength);
  let encodedLength = 0;
  const decodeBytes = () => {
    if (!encodedLength) return;
    run += escape(
      (fonts.get(state.font) ?? state.decoder).decode(encoded.subarray(0, encodedLength)),
    );
    encodedLength = 0;
  };
  const flush = () => {
    decodeBytes();
    if (completedLength + html.length + run.length > 8 * 1024 * 1024)
      throw new PreviewError({ code: "rtf-too-much-content" });
    if (!run) return;
    let span = run;
    if (state.bold) span = `<strong>${span}</strong>`;
    if (state.italic) span = `<em>${span}</em>`;
    if (state.underline) span = `<u>${span}</u>`;
    if (state.strike) span = `<s>${span}</s>`;
    if (state.script) span = `<${state.script}>${span}</${state.script}>`;
    html += span;
    run = "";
  };
  const emit = (value: string, skip = hidden()) => {
    if (fallback > 0) {
      fallback--;
      return;
    }
    if (skip) return;
    decodeBytes();
    run += escape(value);
    if (completedLength + html.length + run.length > 8 * 1024 * 1024)
      throw new PreviewError({ code: "rtf-too-much-content" });
  };
  const emitByte = (value: number) => {
    if (fallback > 0) fallback--;
    else if (!hidden()) encoded[encodedLength++] = value;
  };
  const nestedTablePropertiesHeader = /[\r\n]*\\\*[\r\n]*\\nesttableprops(?![A-Za-z])/y;
  const keptOptionalDestination = /\*[\r\n]*\\(?:shpinst|footnote)(?![A-Za-z])/y;
  for (let i = 0; i < source.length;) {
    const char = source[i++];
    if (char === "{") {
      flush();
      fallback = 0;
      if (stack.length > 100) throw new PreviewError({ code: "rtf-too-deep" });
      stack.push({ ...state });
      // Only this destination's own row marker can render while its contents are skipped.
      nestedTablePropertiesHeader.lastIndex = i;
      state.nestedTableProperties = !state.skip && nestedTablePropertiesHeader.test(source);
    } else if (char === "}") {
      flush();
      fallback = 0;
      if (noteDepth === stack.length) {
        notes += `<p data-rtf-whitespace>${html}</p>`;
        completedLength += html.length;
        html = noteParent;
        noteDepth = undefined;
      }
      const parent = stack.pop();
      if (!parent) throw new PreviewError({ code: "rtf-damaged" });
      state = parent;
    } else if (char === "\\") {
      const next = source[i];
      if (next === "'") {
        const hex = source.slice(i + 1, i + 3);
        if (!/^[\da-f]{2}$/i.test(hex)) throw new PreviewError({ code: "rtf-byte-escape" });
        i += 3;
        emitByte(Number.parseInt(hex, 16));
        continue;
      }
      // \u, \uc and skipped fallbacks change no formatting, so a character written as two \u
      // words stays in one run.
      if (fallback === 0 && !/^uc?-?\d/.test(source.slice(i, i + 4))) flush();
      if (next === "\\" || next === "{" || next === "}") {
        i++;
        emit(next);
        continue;
      }
      if (next === "*") {
        // Shape instructions are an optional destination, but a text box keeps its text there.
        keptOptionalDestination.lastIndex = i;
        if (!keptOptionalDestination.test(source)) state.skip = true;
        i++;
        continue;
      }
      const match = /^([a-z]+)(-?\d+)? ?/i.exec(source.slice(i));
      if (!match) {
        const character = RTF_CHARACTERS.get(next!);
        if (character) emit(character);
        // A backslash before a line break is \par; TextEdit ends paragraphs this way.
        else if (next === "\n" || next === "\r") {
          if (fallback > 0) fallback--;
          else if (!hidden()) html += lineBreak();
        }
        i++;
        continue;
      }
      i += match[0].length;
      const word = match[1];
      const arg = match[2] === undefined ? 1 : Number(match[2]);
      if (word === "bin") {
        if (!Number.isSafeInteger(arg) || arg < 0 || arg > source.length - i)
          throw new PreviewError({ code: "rtf-binary-data" });
        i += arg;
      }
      if (fallback > 0) {
        fallback--;
        continue;
      }
      if (word === "fonttbl") {
        state.fontTable = true;
        state.skip = true;
      } else if (word === "deff") state.font = defaultFont = arg;
      else if (word === "f") state.font = arg;
      else if (word === "fcharset" && state.fontTable) {
        const decoder = rtfFontDecoder(arg);
        if (arg === 1) fonts.delete(state.font);
        else if (decoder) fonts.set(state.font, decoder);
      } else if (word === "fontfile") state.fontFile = true;
      else if (word === "cpg" && state.fontTable && !state.fontFile) {
        const decoder = rtfCodePageDecoder(arg);
        if (decoder) fonts.set(state.font, decoder);
      } else if (
        [
          "colortbl",
          "stylesheet",
          "info",
          "pict",
          "object",
          "fldinst",
          // Shape properties, and the drawing that repeats a shape for older readers.
          "sp",
          "shprslt",
          "nonesttables",
          "header",
          "headerl",
          "headerr",
          "headerf",
          "footer",
          "footerl",
          "footerr",
          "footerf",
          "filetbl",
          "datastore",
          "themedata",
        ].includes(word!)
      )
        state.skip = true;
      else if (word === "mac") state.decoder = new TextDecoder("macintosh");
      else if (word === "ansicpg") {
        const decoder = rtfCodePageDecoder(arg);
        if (!decoder) throw new PreviewError({ code: "rtf-code-page" });
        state.decoder = decoder;
      } else if (word === "b") state.bold = arg !== 0;
      else if (word === "i") state.italic = arg !== 0;
      else if (RTF_UNDERLINE_WORD.test(word!)) state.underline = arg !== 0;
      else if (word === "ulnone") state.underline = false;
      else if (word === "strike" || word === "striked") state.strike = arg !== 0;
      else if (word === "super") state.script = "sup";
      else if (word === "sub") state.script = "sub";
      else if (word === "nosupersub") state.script = null;
      else if (word === "deleted") state.deleted = arg !== 0;
      else if (word === "v") state.hiddenText = arg !== 0;
      // \intbl is a paragraph property, so it lasts until \pard resets the paragraph.
      else if (word === "intbl" || word === "pard") state.inTable = word === "intbl";
      else if (word === "plain")
        state = {
          ...state,
          deleted: false,
          hiddenText: false,
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          script: null,
          font: defaultFont,
        };
      else if (word === "uc") state.uc = Math.max(0, Math.min(10, arg));
      else if (word === "u") {
        fallback = 0;
        // TextEdit writes a soft line break as U+2028, where Chromium does not break the line.
        if (arg !== 0x2028) emit(String.fromCharCode(arg < 0 ? arg + 65536 : arg));
        else if (!hidden()) {
          flush();
          html += lineBreak();
        }
        fallback = state.uc;
      } else if (word === "footnote") {
        if (hidden() || noteDepth !== undefined) state.skip = true;
        else [noteDepth, noteParent, html] = [stack.length, html, ""];
      } else if (word === "chftn" && !hidden())
        html += `<sup>${noteDepth === undefined ? ++noteCount : noteCount}</sup>`;
      else if (!hidden() && word === "page") finishPage();
      else if (word === "cell" || word === "nestcell") emit("\t", state.skip);
      else if (word === "nestrow" && (!state.skip || state.nestedTableProperties)) {
        html += "<br>";
        nestedRowEnd = html.length;
      } else if (!state.skip && word === "row") {
        // A cell holding only a nested table ends after the nested row's break; skip its empty line.
        if (nestedRowEnd >= 0 && /^\t*$/.test(html.slice(nestedRowEnd)))
          html = html.slice(0, nestedRowEnd);
        else html += "<br>";
        nestedRowEnd = -1;
      } else if (!hidden() && (word === "par" || word === "line")) html += lineBreak();
      // Writers usually end the paragraph before these breaks; a second break would add a blank line.
      else if (!hidden() && (word === "sect" || word === "column")) {
        if (html && !html.endsWith("<br>")) html += "<br>";
      } else {
        const character = RTF_CHARACTERS.get(word!);
        if (character) emit(character);
      }
    } else if (char !== "\r" && char !== "\n" && char) emitByte(char.charCodeAt(0));
  }
  if (stack.length) throw new PreviewError({ code: "rtf-damaged" });
  flush();
  if (html || !pages.length) finishPage();
  return { type: "document", navigation: "page", pages };
}
