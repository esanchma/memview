import { openFile, openProcess } from "./source";
import { BYTES_PER_ROW, OVERVIEW_HEIGHT, OVERVIEW_PAGES, OVERVIEW_WIDTH, PAGE_ROWS, bitImage, formatRow, kittyImage, pageImage } from "./view";

const ESC = "\x1b";
const move = (row: number, column: number) => `${ESC}[${row};${column}H`;
const deleteImage = `${ESC}_Ga=d,d=I,i=424242,q=2;${ESC}\\`;

async function supportsGraphics(): Promise<boolean> {
  return new Promise(resolve => {
    let response = "";
    const finish = (supported: boolean) => {
      clearTimeout(timer);
      process.stdin.off("data", onData);
      resolve(supported);
    };
    const onData = (data: Buffer) => {
      response += data.toString("latin1");
      if (/\x1b_Gi=31;OK\x1b\\/.test(response)) finish(true);
      else if (/\x1b_Gi=31;[^\x1b]*\x1b\\/.test(response) || /\x1b\[\?[0-9;]*c/.test(response)) finish(false);
      else if (response.length > 4096) finish(false);
    };
    const timer = setTimeout(() => finish(false), 1500);
    process.stdin.on("data", onData);
    process.stdout.write(`${ESC}_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA${ESC}\\${ESC}[c`);
  });
}

export async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log("Usage: memview <file> | memview -p <pid>\n\nRead-only viewer. Process memory requires Linux. Requires a terminal supporting Kitty graphics.");
    return;
  }
  if (args.length !== 1 && !(args.length === 2 && args[0] === "-p")) {
    throw new Error("Usage: memview <file> | memview -p <pid>");
  }
  if (args[0] === "-p" && args.length !== 2) throw new Error("Usage: memview -p <pid>");
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("An interactive terminal is required.");

  const source = args[0] === "-p" ? openProcess(args[1]!) : openFile(args[0]!);
  let active = false;
  let raw = false;
  try {
    process.stdin.setRawMode(true);
    raw = true;
    process.stdin.resume();
    if (!await supportsGraphics()) throw new Error("Terminal did not respond to the Kitty graphics protocol query.");

    process.stdout.write(`${ESC}[?1049h${ESC}[?25l`);
    active = true;
    let startRow = 0n;
    let zoom = 1;
    let input = "";
    let refreshTimer: ReturnType<typeof setInterval> | undefined;
    const lastRow = () => source.rowCount > 0n ? source.rowCount - 1n : 0n;
    const lastScreen = (rows: number) => source.rowCount > BigInt(rows) ? source.rowCount - BigInt(rows) : 0n;

    const render = () => {
      const width = process.stdout.columns || 80;
      const height = process.stdout.rows || 24;
      const left = Math.floor(width / 2);
      const rows = Math.max(1, height - 2);
      const minRight = source.offsetWidth + 70;
      let output = `${deleteImage}${ESC}[2J${ESC}[H`;
      if (height < 3 || width - left - 1 < minRight) {
        output += `Terminal too small (need at least ${2 * minRight + 1} columns and 3 rows).`;
      } else {
        if (startRow > lastRow()) startRow = lastRow();
        const dataRows = source.readRows(startRow, rows);
        const bytes = Buffer.alloc(rows * BYTES_PER_ROW);
        const known = new Uint8Array(bytes.length).fill(1);
        const region = source.describe?.(startRow);
        output += move(1, 1) + `memview  zoom ${zoom}  ${source.title}${region ? `  ${region}` : ""}`.slice(0, width - 1);
        for (let row = 0; row < rows; row++) {
          output += move(row + 2, left + 1) + "|";
          const data = dataRows[row];
          if (!data) continue;
          bytes.set(data.bytes, row * BYTES_PER_ROW);
          if (data.known) known.set(data.known, row * BYTES_PER_ROW);
          output += move(row + 2, left + 2) + formatRow(data.bytes, data.address, source.offsetWidth, data.known);
        }
        const controls = `Up/Down: ${zoom ? "row" : "4K page"}  PgUp/PgDn  Home/End  +/-: zoom${source.jumpRegion ? "  [ ]: region" : ""}  q: quit`;
        output += move(height, 1) + controls.slice(0, width - 1);
        if (zoom === 0) {
          const page = startRow / BigInt(PAGE_ROWS);
          const groupStart = (page / BigInt(OVERVIEW_PAGES)) * BigInt(OVERVIEW_PAGES * PAGE_ROWS);
          const overview = source.readRows(groupStart, OVERVIEW_PAGES * PAGE_ROWS);
          const pixels = pageImage(overview, Number(page % BigInt(OVERVIEW_PAGES)));
          output += move(2, 1) + kittyImage(pixels, rows, left, OVERVIEW_WIDTH, OVERVIEW_HEIGHT, true);
        } else {
          output += move(2, 1) + kittyImage(bitImage(bytes, rows, known), rows, left);
        }
      }
      process.stdout.write(output);
    };

    const onData = (data: Buffer) => {
      input += data.toString("latin1");
      let changed = false;
      while (input.length) {
        let key = input[0]!;
        if (key === ESC) {
          if (input.length < 2) break;
          const match = input.match(/^\x1b(?:\[[0-9;]*[A-Za-z~]|O[A-Za-z])/);
          if (!match) {
            if (/^\x1b(?:\[[0-9;]*|O)?$/.test(input)) break;
            input = input.slice(1);
            continue;
          }
          key = match[0];
        }
        input = input.slice(key.length);
        if (key === "q" || key === "Q" || key === "\x03") { cleanup(); return; }
        const screenRows = Math.max(1, (process.stdout.rows || 24) - 2);
        const step = zoom === 0 ? BigInt(PAGE_ROWS) : 1n;
        const page = zoom === 0 ? BigInt(PAGE_ROWS * OVERVIEW_PAGES) : BigInt(screenRows);
        const max = lastRow();
        const previous = startRow;
        const previousZoom = zoom;
        if (key === "-") zoom = 0;
        else if (key === "+") zoom = 1;
        else if (key === `${ESC}[A` || key === `${ESC}OA`) startRow -= step;
        else if (key === `${ESC}[B` || key === `${ESC}OB` || key === `${ESC}[6~`) {
          const limit = zoom === 0 ? max : lastScreen(screenRows);
          const increment = key === `${ESC}[6~` ? page : step;
          if (startRow < limit) startRow = startRow + increment < limit ? startRow + increment : limit;
        }
        else if (key === `${ESC}[5~`) startRow -= page;
        else if (key === "[" && source.jumpRegion) startRow = source.jumpRegion(startRow, -1);
        else if (key === "]" && source.jumpRegion) startRow = source.jumpRegion(startRow, 1);
        else if ([`${ESC}[H`, `${ESC}OH`, `${ESC}[1~`, `${ESC}[7~`].includes(key)) startRow = 0n;
        else if ([`${ESC}[F`, `${ESC}OF`, `${ESC}[4~`, `${ESC}[8~`].includes(key)) {
          startRow = zoom === 0 ? (max / BigInt(PAGE_ROWS)) * BigInt(PAGE_ROWS) : lastScreen(screenRows);
        }
        if (startRow < 0n) startRow = 0n;
        if (startRow > max) startRow = max;
        changed ||= startRow !== previous || zoom !== previousZoom;
      }
      if (changed) {
        try { render(); } catch (error) { cleanup(); console.error(`memview: ${error instanceof Error ? error.message : error}`); process.exitCode = 1; }
      }
    };
    const onResize = () => {
      try { render(); } catch (error) { cleanup(); console.error(`memview: ${error instanceof Error ? error.message : error}`); process.exitCode = 1; }
    };
    const onInterrupt = () => { cleanup(); process.exitCode = 128 + 2; };
    const onTerminate = () => { cleanup(); process.exitCode = 128 + 15; };
    const cleanup = () => {
      process.stdin.off("data", onData);
      process.stdout.off("resize", onResize);
      process.off("SIGINT", onInterrupt);
      process.off("SIGTERM", onTerminate);
      if (refreshTimer) clearInterval(refreshTimer);
      if (active) { process.stdout.write(`${deleteImage}${ESC}[?25h${ESC}[?1049l`); active = false; }
      if (raw) { process.stdin.setRawMode(false); raw = false; }
      process.stdin.pause();
      source.close();
    };
    process.stdin.on("data", onData);
    process.stdout.on("resize", onResize);
    process.on("SIGINT", onInterrupt);
    process.on("SIGTERM", onTerminate);
    try { render(); } catch (error) { cleanup(); throw error; }
    if (source.refresh) {
      refreshTimer = setInterval(() => {
        try {
          startRow = source.refresh!(startRow);
          render();
        } catch (error) {
          cleanup();
          console.error(`memview: ${error instanceof Error ? error.message : error}`);
          process.exitCode = 1;
        }
      }, 1000);
    }
  } catch (error) {
    if (active) process.stdout.write(`${deleteImage}${ESC}[?25h${ESC}[?1049l`);
    if (raw) process.stdin.setRawMode(false);
    process.stdin.pause();
    // cleanup() closes the source if an error occurs after entering the viewer.
    try { source.close(); } catch { /* already closed */ }
    throw error;
  }
}

if (import.meta.main) {
  main().catch(error => { console.error(`memview: ${error instanceof Error ? error.message : error}`); process.exitCode = 1; });
}
