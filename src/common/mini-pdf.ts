/**
 * A tiny PDF writer: A4 pages with text (Helvetica / Helvetica-Bold), filled rectangles and lines.
 * Enough for a one-page result card without pulling a PDF library into the server. Text goes out in
 * WinAnsi, so Uzbek ʻ / ‘ / ’ become a plain apostrophe; anything else outside Latin-1 is dropped.
 */
type Op = string;

const W = 595.28;
const H = 841.89;

const ascii = (s: string) =>
  String(s ?? '')
    .replace(/[ʻʼ‘’`´]/g, "'")
    .replace(/[“”«»]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
const esc = (s: string) => ascii(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
const rgb = (hex: string) => {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map((v) => v.toFixed(3)).join(' ');
};

/** Helvetica advance widths (per 1000 em) for printable ASCII, enough to centre and right-align. */
const HW = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const HBW = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

export function textWidth(s: string, size: number, bold = false) {
  const t = ascii(s);
  let w = 0;
  for (const ch of t) {
    const c = ch.charCodeAt(0);
    w += (c >= 32 && c <= 126 ? (bold ? HBW : HW)[c - 32] : 556) || 556;
  }
  return (w * size) / 1000;
}

export class MiniPdf {
  private pages: Op[][] = [[]];
  private get ops() {
    return this.pages[this.pages.length - 1];
  }
  readonly width: number;
  readonly height: number;

  /** A4 by default; a receipt passes its own size in points (80 mm = 226.77 pt). */
  constructor(width = W, height = H) {
    this.width = width;
    this.height = height;
  }

  addPage() {
    this.pages.push([]);
  }

  /** Top-left origin, like a screen. */
  rect(x: number, y: number, w: number, h: number, fill: string) {
    this.ops.push(`${rgb(fill)} rg ${x.toFixed(2)} ${(this.height - y - h).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  }

  line(x1: number, y1: number, x2: number, y2: number, color = '#e2e8f0', width = 1) {
    this.ops.push(`${rgb(color)} RG ${width} w ${x1.toFixed(2)} ${(this.height - y1).toFixed(2)} m ${x2.toFixed(2)} ${(this.height - y2).toFixed(2)} l S`);
  }

  text(s: string, x: number, y: number, o: { size?: number; bold?: boolean; color?: string; align?: 'left' | 'center' | 'right'; width?: number } = {}) {
    const size = o.size ?? 11;
    const bold = !!o.bold;
    let tx = x;
    if (o.align && o.align !== 'left') {
      const tw = textWidth(s, size, bold);
      const box = o.width ?? 0;
      tx = o.align === 'center' ? x + (box - tw) / 2 : x + box - tw;
    }
    // y is the top of the line box; PDF wants the baseline.
    const base = this.height - y - size * 0.8;
    this.ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${rgb(o.color ?? '#0f172a')} rg ${tx.toFixed(2)} ${base.toFixed(2)} Td (${esc(s)}) Tj ET`);
  }

  /** Wraps on spaces inside `width`; returns the y under the last line. */
  paragraph(s: string, x: number, y: number, width: number, o: { size?: number; bold?: boolean; color?: string; leading?: number } = {}) {
    const size = o.size ?? 11;
    const lead = o.leading ?? size * 1.4;
    for (const para of ascii(s).split(/\n/)) {
      let line = '';
      for (const word of para.split(/\s+/)) {
        const next = line ? `${line} ${word}` : word;
        if (textWidth(next, size, o.bold) > width && line) {
          this.text(line, x, y, o);
          y += lead;
          line = word;
        } else line = next;
      }
      if (line) {
        this.text(line, x, y, o);
        y += lead;
      }
    }
    return y;
  }

  toBuffer(meta: { title?: string } = {}): Buffer {
    const objs: string[] = [];
    const add = (s: string) => objs.push(s) && objs.length;
    const catalog = add('');
    const pagesObj = add('');
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids: number[] = [];
    for (const ops of this.pages) {
      const body = ops.join('\n');
      const content = add(`<< /Length ${Buffer.byteLength(body, 'latin1')} >>\nstream\n${body}\nendstream`);
      kids.push(
        add(
          `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${this.width.toFixed(2)} ${this.height.toFixed(2)}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`,
        ),
      );
    }
    objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
    objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
    const info = add(`<< /Title (${esc(meta.title || 'Ilmify')}) /Producer (Ilmify) >>`);

    let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
    const offsets: number[] = [];
    objs.forEach((o, i) => {
      offsets.push(Buffer.byteLength(out, 'latin1'));
      out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}
