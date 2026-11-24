import { deflateSync } from "node:zlib";
import type { DataRow } from "./source";

export const BYTES_PER_ROW = 16;
export const PAGE_BYTES = 4096;
export const PAGE_ROWS = PAGE_BYTES / BYTES_PER_ROW;
export const OVERVIEW_PAGES = 4;
export const OVERVIEW_WIDTH = 518;
export const OVERVIEW_HEIGHT = 262;

export function formatRow(bytes: Uint8Array, offset: number | bigint, offsetWidth = 8, known?: Uint8Array): string {
  const hex = Array.from({ length: BYTES_PER_ROW }, (_, i) =>
    i >= bytes.length ? "  " : known && !known[i] ? "??" : bytes[i]!.toString(16).padStart(2, "0"),
  );
  const ascii = Array.from(bytes, (byte, i) => known && !known[i] ? "?" : byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ".").join("");
  return `${offset.toString(16).padStart(offsetWidth, "0")}  ${hex.slice(0, 8).join(" ")}  ${hex.slice(8).join(" ")}  |${ascii}|`;
}

// One source pixel per bit, most significant bit first. Rows match the hexdump.
export function bitImage(bytes: Uint8Array, rows: number, known?: Uint8Array): Buffer {
  const pixels = Buffer.alloc(128 * rows * 3);
  for (let i = 0; i < bytes.length; i++) {
    for (let bit = 0; bit < 8; bit++) {
      const color = known && !known[i] ? 96 : bytes[i]! & (0x80 >> bit) ? 255 : 0;
      if (color) {
        const pixel = (i * 8 + bit) * 3;
        pixels.fill(color, pixel, pixel + 3);
      }
    }
  }
  return pixels;
}

// Four 4 KiB pages in a 2x2 Z-order tile. A byte occupies eight horizontal
// pixels; successive bytes run down each 128-byte column, as in core.
export function pageImage(rows: DataRow[], selectedPage: number): Buffer {
  const pixels = Buffer.alloc(OVERVIEW_WIDTH * OVERVIEW_HEIGHT * 3, 24);
  const setPixel = (x: number, y: number, r: number, g = r, b = r) => {
    const pos = (y * OVERVIEW_WIDTH + x) * 3;
    pixels[pos] = r;
    pixels[pos + 1] = g;
    pixels[pos + 2] = b;
  };
  for (let page = 0; page < OVERVIEW_PAGES; page++) {
    const x0 = 2 + (page % 2) * 258;
    const y0 = 2 + Math.floor(page / 2) * 130;
    if (page === selectedPage && rows[page * PAGE_ROWS]) {
      for (let x = x0 - 1; x <= x0 + 256; x++) {
        setPixel(x, y0 - 1, 40, 190, 240);
        setPixel(x, y0 + 128, 40, 190, 240);
      }
      for (let y = y0; y < y0 + 128; y++) {
        setPixel(x0 - 1, y, 40, 190, 240);
        setPixel(x0 + 256, y, 40, 190, 240);
      }
    }
    for (let row = 0; row < PAGE_ROWS; row++) {
      const data = rows[page * PAGE_ROWS + row];
      if (!data) break;
      for (let i = 0; i < data.bytes.length; i++) {
        const index = row * BYTES_PER_ROW + i;
        const x = x0 + Math.floor(index / 128) * 8;
        const y = y0 + index % 128;
        for (let bit = 0; bit < 8; bit++) {
          const color = data.known && !data.known[i] ? 96 : data.bytes[i]! & (0x80 >> bit) ? 255 : 0;
          setPixel(x + bit, y, color);
        }
      }
    }
  }
  return pixels;
}

export function maxStartRow(size: number, visibleRows: number): number {
  return Math.max(0, Math.ceil(size / BYTES_PER_ROW) - visibleRows);
}

export function kittyImage(pixels: Buffer, rows: number, columns: number, pixelWidth = 128, pixelHeight = rows, compress = false): string {
  const data = (compress ? deflateSync(pixels) : pixels).toString("base64");
  let output = "";
  for (let i = 0; i < data.length; i += 4096) {
    const more = i + 4096 < data.length ? 1 : 0;
    const options = i === 0 ? `a=T,f=24,s=${pixelWidth},v=${pixelHeight},c=${columns},r=${rows},i=424242,C=1,q=2,${compress ? "o=z," : ""}` : "";
    output += `\x1b_G${options}m=${more};${data.slice(i, i + 4096)}\x1b\\`;
  }
  return output;
}
