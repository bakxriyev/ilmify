/**
 * A tiny PDF writer: A4 pages with text (Helvetica / Helvetica-Bold), filled rectangles and lines.
 * Enough for a one-page result card without pulling a PDF library into the server. Text goes out in
 * WinAnsi, so Uzbek ʻ / ‘ / ’ become a plain apostrophe; anything else outside Latin-1 is dropped.
 */
import { deflateSync, inflateSync } from 'zlib';

type Op = string;

/** Uzbek names typed in Cyrillic would vanish from a Latin-1 PDF, so they are spelled in Latin. */
const CYR: Record<string, string> = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'x', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: "'", ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya', ў: "o'", қ: 'q', ғ: "g'", ҳ: 'h' };
const latin = (s: string) =>
  s.replace(/[\u0400-\u04FF]/g, (c) => {
    const l = CYR[c.toLowerCase()] ?? '';
    return c === c.toLowerCase() ? l : l.charAt(0).toUpperCase() + l.slice(1);
  });

const W = 595.28;
const H = 841.89;

const ascii = (s: string) =>
  latin(String(s ?? ''))
    .replace(/№/g, 'No')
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
  private images: PdfImage[] = [];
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

  /** A data-URL picture (PNG or JPEG) centred on `cx`, fitted into the box. Returns its height, 0 if unreadable. */
  image(dataUrl: string, cx: number, y: number, maxW: number, maxH: number) {
    const img = readImage(dataUrl);
    if (!img) return 0;
    const scale = Math.min(maxW / img.width, maxH / img.height);
    const w = img.width * scale;
    const h = img.height * scale;
    this.images.push(img);
    this.ops.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${(cx - w / 2).toFixed(2)} ${(this.height - y - h).toFixed(2)} cm /Im${this.images.length} Do Q`);
    return h;
  }

  text(s: string, x: number, y: number, o: { size?: number; bold?: boolean; mono?: boolean; color?: string; align?: 'left' | 'center' | 'right'; width?: number } = {}) {
    const size = o.size ?? 11;
    const bold = !!o.bold;
    let tx = x;
    if (o.align && o.align !== 'left') {
      const tw = o.mono ? ascii(s).length * size * 0.6 : textWidth(s, size, bold);
      const box = o.width ?? 0;
      tx = o.align === 'center' ? x + (box - tw) / 2 : x + box - tw;
    }
    // y is the top of the line box; PDF wants the baseline.
    const base = this.height - y - size * 0.8;
    this.ops.push(`BT /${o.mono ? (bold ? 'F4' : 'F3') : bold ? 'F2' : 'F1'} ${size} Tf ${rgb(o.color ?? '#0f172a')} rg ${tx.toFixed(2)} ${base.toFixed(2)} Td (${esc(s)}) Tj ET`);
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
    const f3 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>');
    const f4 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>');
    const stream = (dict: string, data: Buffer) => add(`<< ${dict} /Length ${data.length} >>\nstream\n${data.toString('latin1')}\nendstream`);
    const xobjects = this.images
      .map((img, i) => {
        const base = `/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /BitsPerComponent 8 /Filter /${img.filter}`;
        const mask = img.alpha ? ` /SMask ${stream(`/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, img.alpha)} 0 R` : '';
        return `/Im${i + 1} ${stream(`${base} /ColorSpace /${img.space}${mask}`, img.data)} 0 R`;
      })
      .join(' ');
    const kids: number[] = [];
    for (const ops of this.pages) {
      const body = ops.join('\n');
      const content = add(`<< /Length ${Buffer.byteLength(body, 'latin1')} >>\nstream\n${body}\nendstream`);
      kids.push(
        add(
          `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${this.width.toFixed(2)} ${this.height.toFixed(2)}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R /F3 ${f3} 0 R /F4 ${f4} 0 R >> /XObject << ${xobjects} >> >> /Contents ${content} 0 R >>`,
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

interface PdfImage {
  width: number;
  height: number;
  space: 'DeviceRGB' | 'DeviceGray';
  filter: 'DCTDecode' | 'FlateDecode';
  data: Buffer;
  alpha?: Buffer;
}

function readImage(dataUrl: string): PdfImage | null {
  try {
    const m = /^data:image\/[\w+.-]+;base64,(.+)$/s.exec(dataUrl);
    if (!m) return null;
    const buf = Buffer.from(m[1], 'base64');
    if (buf[0] === 0xff && buf[1] === 0xd8) return readJpeg(buf);
    if (buf.subarray(1, 4).toString() === 'PNG') return readPng(buf);
    return null;
  } catch {
    return null;
  }
}

function readJpeg(buf: Buffer): PdfImage | null {
  for (let i = 2; i + 9 < buf.length; ) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const comps = buf[i + 9];
      if (comps !== 1 && comps !== 3) return null;
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), space: comps === 1 ? 'DeviceGray' : 'DeviceRGB', filter: 'DCTDecode', data: buf };
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

/** Non-interlaced 8-bit PNG (and 1–8 bit palettes): unfiltered, then colour and transparency apart. */
function readPng(buf: Buffer): PdfImage | null {
  let width = 0, height = 0, depth = 0, type = 0, palette: Buffer | null = null, trns: Buffer | null = null;
  const idat: Buffer[] = [];
  for (let i = 8; i + 8 <= buf.length; ) {
    const len = buf.readUInt32BE(i);
    const name = buf.subarray(i + 4, i + 8).toString();
    const data = buf.subarray(i + 8, i + 8 + len);
    if (name === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      type = data[9];
      if (data[12]) return null;
    } else if (name === 'PLTE') palette = data;
    else if (name === 'tRNS') trns = data;
    else if (name === 'IDAT') idat.push(data);
    else if (name === 'IEND') break;
    i += 12 + len;
  }
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (!channels || !width || !height || width * height > 4_000_000 || (depth !== 8 && !(type === 3 && depth < 8))) return null;
  const stride = Math.ceil((width * channels * depth) / 8);
  const bpp = Math.max(1, (channels * depth) >> 3);
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * height });
  if (raw.length < (stride + 1) * height) return null;
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const a = x >= bpp ? px[at - bpp] : 0;
      const b = y ? px[at - stride] : 0;
      const c = x >= bpp && y ? px[at - stride - bpp] : 0;
      let v = raw[y * (stride + 1) + 1 + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[at] = v & 255;
    }
  }
  const gray = type === 0 || type === 4;
  const n = gray ? 1 : 3;
  const color = Buffer.alloc(width * height * n);
  const alpha = Buffer.alloc(width * height, 255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (type === 3) {
        const bit = x * depth;
        const index = (px[y * stride + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
        palette!.copy(color, i * 3, index * 3, index * 3 + 3);
        if (trns && index < trns.length) alpha[i] = trns[index];
      } else {
        const at = y * stride + x * channels;
        px.copy(color, i * n, at, at + n);
        if (channels === 2 || channels === 4) alpha[i] = px[at + n];
      }
    }
  }
  return {
    width,
    height,
    space: gray ? 'DeviceGray' : 'DeviceRGB',
    filter: 'FlateDecode',
    data: deflateSync(color),
    alpha: alpha.some((v) => v !== 255) ? deflateSync(alpha) : undefined,
  };
}
