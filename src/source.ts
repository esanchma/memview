import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { BYTES_PER_ROW } from "./view";

const ROW = BigInt(BYTES_PER_ROW);

export interface DataRow {
  address: bigint;
  bytes: Buffer;
  known?: Uint8Array;
}

export interface Source {
  title: string;
  offsetWidth: number;
  rowCount: bigint;
  readRows(start: bigint, count: number): DataRow[];
  refresh?(start: bigint): bigint;
  jumpRegion?(start: bigint, direction: -1 | 1): bigint;
  describe?(start: bigint): string;
  close(): void;
}

export function openFile(path: string): Source {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("Expected a regular file.");
    const size = stat.size;
    if (!Number.isSafeInteger(size)) throw new Error("File is too large to address safely.");
    return {
      title: `${path.replace(/[^\x20-\x7e]/g, "?")}  (${size} bytes)`,
      offsetWidth: Math.max(8, Math.max(0, size - 1).toString(16).length),
      rowCount: (BigInt(size) + ROW - 1n) / ROW,
      readRows(start, count) {
        const offset = Number(start * ROW);
        const data = Buffer.alloc(Math.min(count * BYTES_PER_ROW, Math.max(0, size - offset)));
        let read = 0;
        while (read < data.length) {
          const n = readSync(fd, data, read, data.length - read, offset + read);
          if (!n) break;
          read += n;
        }
        const rows: DataRow[] = [];
        for (let i = 0; i < read; i += BYTES_PER_ROW) {
          rows.push({ address: BigInt(offset + i), bytes: data.subarray(i, Math.min(i + BYTES_PER_ROW, read)) });
        }
        return rows;
      },
      close: () => closeSync(fd),
    };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export interface MemoryMap {
  start: bigint;
  end: bigint;
  firstRow: bigint;
  rows: bigint;
  permissions: string;
  name: string;
}

export function parseMaps(text: string): MemoryMap[] {
  const maps: MemoryMap[] = [];
  let firstRow = 0n;
  for (const line of text.split("\n")) {
    const match = line.match(/^([\da-f]+)-([\da-f]+)\s+(r[-rwxps]{3})\s+[\da-f]+\s+\S+\s+\d+(?:\s+(.*))?$/i);
    if (!match) continue;
    const start = BigInt(`0x${match[1]}`);
    const end = BigInt(`0x${match[2]}`);
    if (end <= start) continue;
    const rows = (end - start + ROW - 1n) / ROW;
    maps.push({ start, end, firstRow, rows, permissions: match[3]!, name: (match[4] || "anonymous").replace(/[^\x20-\x7e]/g, "?") });
    firstRow += rows;
  }
  return maps;
}

function mapAtRow(maps: MemoryMap[], row: bigint): MemoryMap | undefined {
  let low = 0, high = maps.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (maps[mid]!.firstRow <= row) low = mid + 1;
    else high = mid;
  }
  const map = maps[low - 1];
  return map && row < map.firstRow + map.rows ? map : undefined;
}

export function openProcess(pid: string): Source {
  if (!/^[1-9]\d*$/.test(pid) || !Number.isSafeInteger(Number(pid)) || Number(pid) > 0x7fffffff) {
    throw new Error("PID must be a positive decimal integer.");
  }
  if (process.platform !== "linux") throw new Error("Process memory is supported on Linux only.");
  let mapsFd: number;
  let memFd: number;
  try {
    mapsFd = openSync(`/proc/${pid}/maps`, "r");
    try { memFd = openSync(`/proc/${pid}/mem`, "r"); }
    catch (error) { closeSync(mapsFd); throw error; }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot open process ${pid}: ${message}. Linux may restrict access via ptrace permissions or Yama.`);
  }

  function loadMaps(): MemoryMap[] {
    const chunks: Buffer[] = [];
    let position = 0;
    while (true) {
      const chunk = Buffer.alloc(64 * 1024);
      const count = readSync(mapsFd, chunk, 0, chunk.length, position);
      if (!count) break;
      chunks.push(chunk.subarray(0, count));
      position += count;
    }
    const result = parseMaps(Buffer.concat(chunks).toString("utf8"));
    if (!result.length) throw new Error(`Process ${pid} exited or has no readable memory mappings.`);
    return result;
  }

  try {
    let maps = loadMaps();
    const source: Source = {
      title: `PID ${pid}  (readable mappings; live, refresh 1s)`,
      offsetWidth: Math.max(8, (maps.at(-1)!.end - 1n).toString(16).length),
      rowCount: maps.at(-1)!.firstRow + maps.at(-1)!.rows,
      readRows(start, count) {
        const rows: DataRow[] = [];
        for (let i = 0; i < count; i++) {
          const row = start + BigInt(i);
          const map = mapAtRow(maps, row);
          if (!map) break;
          const address = map.start + (row - map.firstRow) * ROW;
          const length = Number(map.end - address < ROW ? map.end - address : ROW);
          const bytes = Buffer.alloc(length);
          const known = new Uint8Array(length);
          let read = 0;
          try {
            // Linux pread uses a signed 64-bit offset; larger addresses cannot be read this way.
            if (address <= 0x7fffffffffffffffn) {
              while (read < length) {
                const n = readSync(memFd, bytes, read, length - read, address + BigInt(read));
                if (!n) break;
                known.fill(1, read, read + n);
                read += n;
              }
            }
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== "EIO" && code !== "EFAULT" && code !== "ENXIO") throw error;
          }
          rows.push({ address, bytes, known });
        }
        return rows;
      },
      refresh(start) {
        const old = mapAtRow(maps, start);
        const address = old ? old.start + (start - old.firstRow) * ROW : 0n;
        maps = loadMaps();
        source.rowCount = maps.at(-1)!.firstRow + maps.at(-1)!.rows;
        source.offsetWidth = Math.max(8, (maps.at(-1)!.end - 1n).toString(16).length);
        for (const map of maps) {
          if (address < map.start) return map.firstRow;
          if (address < map.end) return map.firstRow + (address - map.start) / ROW;
        }
        return source.rowCount - 1n;
      },
      jumpRegion(start, direction) {
        const current = mapAtRow(maps, start);
        if (!current) return start;
        const index = maps.indexOf(current);
        if (direction === -1 && start > current.firstRow) return current.firstRow;
        return maps[Math.max(0, Math.min(maps.length - 1, index + direction))]!.firstRow;
      },
      describe(start) {
        const map = mapAtRow(maps, start);
        return map ? `${map.start.toString(16)}-${map.end.toString(16)} ${map.permissions} ${map.name}` : "";
      },
      close() { closeSync(memFd); closeSync(mapsFd); },
    };
    return source;
  } catch (error) {
    closeSync(memFd);
    closeSync(mapsFd);
    throw error;
  }
}
