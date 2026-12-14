import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openFile, openProcess, parseMaps } from "./source";

describe("file source", () => {
  test("reads a regular file", () => {
    const dir = mkdtempSync(join(tmpdir(), "memview-"));
    const path = join(dir, "data");
    try {
      writeFileSync(path, Buffer.from([0x41, 0x42]));
      const source = openFile(path);
      try { expect([...source.readRows(0n, 1)[0]!.bytes]).toEqual([0x41, 0x42]); }
      finally { source.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test.skipIf(process.platform === "win32" || !Bun.which("mkfifo"))("rejects a FIFO without waiting for a writer", () => {
    const dir = mkdtempSync(join(tmpdir(), "memview-"));
    const path = join(dir, "pipe");
    try {
      expect(Bun.spawnSync(["mkfifo", path]).exitCode).toBe(0);
      const result = Bun.spawnSync({
        cmd: [process.execPath, "-e", `import { openFile } from "./src/source";
          try { openFile(process.argv[1]); process.exit(2); }
          catch (error) { if (!String(error).includes("Expected a regular file")) process.exit(3); }`, path],
        timeout: 2000,
        stderr: "pipe",
      });
      expect(result.exitCode).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

const mapsText = `00001000-00001020 r--p 00000000 00:00 0 /first
00002000-00003000 ---p 00000000 00:00 0
00005000-00005020 rw-p 00000000 00:00 0 /second
ffffffffff600000-ffffffffff601000 --xp 00000000 00:00 0 [vsyscall]
`;

describe("process memory", () => {
  test("indexes readable mappings and skips gaps and unreadable mappings", () => {
    const maps = parseMaps(mapsText);
    expect(maps).toEqual([
      { start: 0x1000n, end: 0x1020n, firstRow: 0n, rows: 2n, permissions: "r--p", name: "/first" },
      { start: 0x5000n, end: 0x5020n, firstRow: 2n, rows: 2n, permissions: "rw-p", name: "/second" },
    ]);
  });

  test("rejects invalid PIDs before opening procfs", () => {
    for (const pid of ["0", "-1", "12x", "", "99999999999999999999"]) {
      expect(() => openProcess(pid)).toThrow("PID must be a positive decimal integer");
    }
  });

  test("reads real bytes from a child process without changing them", async () => {
    const child = Bun.spawn(["/bin/sleep", "10"], { stdout: "ignore", stderr: "ignore" });
    try {
      await Bun.sleep(100);
      const source = openProcess(String(child.pid));
      try {
        const maps = parseMaps(readFileSync(`/proc/${child.pid}/maps`, "utf8"));
        const first = source.readRows(0n, 1)[0]!;
        expect(first.address).toBe(maps[0]!.start);
        expect([...first.bytes.subarray(0, 4)]).toEqual([0x7f, 0x45, 0x4c, 0x46]);
        expect([...first.known!]).toEqual(Array(16).fill(1));
        const next = source.jumpRegion!(0n, 1);
        expect(next).toBe(maps[1]!.firstRow);
        expect(source.readRows(next, 1)[0]!.address).toBe(maps[1]!.start);
        expect(source.jumpRegion!(next, -1)).toBe(0n);
        expect(source.describe!(0n)).toContain(maps[0]!.permissions);
        expect(source.refresh!(0n)).toBe(0n);
      } finally { source.close(); }
    } finally { child.kill(); await child.exited; }
  });
});
