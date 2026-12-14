import { expect, test } from "bun:test";

test.skipIf(process.platform === "win32" || !Bun.which("python3"))("navigation and SIGINT clean up the terminal", () => {
  const script = String.raw`
import fcntl, os, pty, re, select, signal, struct, subprocess, sys, termios, time

master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 160, 0, 0))
before = termios.tcgetattr(slave)
proc = subprocess.Popen([sys.argv[1], 'src/main.ts', 'README.md'], stdin=slave, stdout=slave, stderr=slave)

def read_until(marker, timeout=5):
    output = b''
    deadline = time.monotonic() + timeout
    while marker not in output:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([master], [], [], remaining)[0]:
            raise AssertionError('timed out waiting for ' + repr(marker))
        output += os.read(master, 65536)
    return output

def drain():
    output = b''
    while select.select([master], [], [], 0.1)[0]:
        output += os.read(master, 65536)
    return output

try:
    read_until(b'_Gi=31')
    os.write(master, b'\x1b_Gi=31;OK\x1b\\')
    read_until(b'memview  zoom 1')
    drain()
    os.write(master, b'\x1b[F\x1b[B\x1b[6~')
    output = read_until(b'memview  zoom 1') + drain()
    last_screen = output.rsplit(b'\x1b[2J', 1)[-1]
    lines = re.findall(rb'\x1b\[\d+;82H([0-9a-f]{8})  ', last_screen)
    expected = max(0, (os.path.getsize('README.md') + 15) // 16 - 22) * 16
    assert len(lines) == 22, (len(lines), output[:200])
    assert int(lines[0], 16) == expected, (lines[0], expected)
    os.kill(proc.pid, signal.SIGINT)
    proc.wait(timeout=5)
    output = drain()
    assert proc.returncode == 130, proc.returncode
    assert b'\x1b[?25h' in output and b'\x1b[?1049l' in output
    assert termios.tcgetattr(slave) == before
finally:
    if proc.poll() is None:
        proc.kill()
        proc.wait()
    termios.tcsetattr(slave, termios.TCSANOW, before)
    os.close(master)
    os.close(slave)
`;
  const result = Bun.spawnSync({ cmd: ["python3", "-c", script, process.execPath], timeout: 10000, stderr: "pipe" });
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});
