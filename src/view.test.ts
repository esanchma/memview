import { describe, expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { bitImage, formatRow, kittyImage, maxStartRow, OVERVIEW_HEIGHT, OVERVIEW_WIDTH, PAGE_ROWS, pageImage } from "./view";

describe("hexdump and bit image", () => {
  test("formats a complete row like hexdump -C", () => {
    const bytes = Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    expect(formatRow(bytes, 0)).toBe("00000000  00 01 02 03 04 05 06 07  08 09 0a 0b 0c 0d 0e 0f  |................|");
  });

  test("formats an incomplete row and escapes non-printable bytes", () => {
    expect(formatRow(Uint8Array.from([0x41, 0x1b, 0xff]), 16)).toBe(
      "00000010  41 1b ff                                          |A..|",
    );
  });

  test("marks unreadable bytes without presenting them as zero", () => {
    const bytes = Uint8Array.from([0x41, 0]);
    const known = Uint8Array.from([1, 0]);
    expect(formatRow(bytes, 0n, 8, known)).toContain("41 ??");
    expect(formatRow(bytes, 0n, 8, known)).toEndWith("|A?|");
    const image = bitImage(bytes, 1, known);
    expect([...image.subarray(8 * 3, 16 * 3)]).toEqual(Array(24).fill(96));
  });

  test("uses the same row order and most significant bit first", () => {
    const bytes = new Uint8Array(17);
    bytes[0] = 0x81;
    bytes[16] = 0x40;
    const image = bitImage(bytes, 2);
    const bit = (x: number, y: number) => image[(y * 128 + x) * 3];
    expect([bit(0, 0), bit(1, 0), bit(7, 0), bit(0, 1), bit(1, 1)]).toEqual([255, 0, 255, 0, 255]);
  });

  test("arranges bytes down columns in four 256x128 pages", () => {
    const rows = Array.from({ length: 2 * PAGE_ROWS + 1 }, (_, i) => ({ address: BigInt(i * 16), bytes: Buffer.alloc(16), known: new Uint8Array(16).fill(1) }));
    rows[0]!.bytes[0] = 0x80;
    rows[0]!.bytes[1] = 0x01;
    rows[8]!.bytes[0] = 0x80;
    rows[PAGE_ROWS]!.bytes[0] = 0x80;
    rows[2 * PAGE_ROWS]!.bytes[0] = 0x80;
    rows[0]!.known![2] = 0;
    const pixels = pageImage(rows, 0);
    const pixel = (x: number, y: number) => [...pixels.subarray((y * OVERVIEW_WIDTH + x) * 3, (y * OVERVIEW_WIDTH + x) * 3 + 3)];
    expect(pixel(2, 2)).toEqual([255, 255, 255]); // first byte, most significant bit
    expect(pixel(9, 3)).toEqual([255, 255, 255]); // next byte is below it
    expect(pixel(10, 2)).toEqual([255, 255, 255]); // byte 128 starts the next column
    expect(pixel(260, 2)).toEqual([255, 255, 255]); // page 1, upper right
    expect(pixel(2, 132)).toEqual([255, 255, 255]); // page 2, lower left
    expect(pixel(2, 4)).toEqual([96, 96, 96]); // unreadable byte
    expect(pixel(260, 132)).toEqual([24, 24, 24]); // absent page
    expect(pixel(1, 2)).toEqual([40, 190, 240]); // selected page border
    expect(pixels.length).toBe(OVERVIEW_WIDTH * OVERVIEW_HEIGHT * 3);
  });

  test("compresses overview pixels using the Kitty zlib option", () => {
    const pixels = pageImage([], 0);
    const command = kittyImage(pixels, 20, 80, OVERVIEW_WIDTH, OVERVIEW_HEIGHT, true);
    const chunks = [...command.matchAll(/\x1b_G([^;]*);([^\x1b]*)\x1b\\/g)];
    expect(chunks[0]![1]).toContain("s=518,v=262");
    expect(chunks[0]![1]).toContain("o=z");
    expect(inflateSync(Buffer.from(chunks.map(chunk => chunk[2]).join(""), "base64"))).toEqual(pixels);
  });

  test("bounds scrolling to the last full screen", () => {
    expect(maxStartRow(0, 10)).toBe(0);
    expect(maxStartRow(161, 10)).toBe(1);
    expect(maxStartRow(160, 10)).toBe(0);
  });

  test("splits kitty transmissions into at most 4096 base64 characters", () => {
    const command = kittyImage(bitImage(new Uint8Array(16 * 20), 20), 20, 80);
    const chunks = [...command.matchAll(/\x1b_G([^;]*);([^\x1b]*)\x1b\\/g)];
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every(chunk => chunk[2]!.length <= 4096)).toBe(true);
    expect(chunks[0]![1]).toContain("m=1");
    expect(chunks.at(-1)![1]).toBe("m=0");
  });
});
