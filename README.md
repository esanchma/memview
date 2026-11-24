# memview

An interactive, read-only viewer for files and process memory. It shows bits on the left and bytes in hexadecimal and ASCII on the right. The most significant bit appears first.

## Usage

Building requires [Bun](https://bun.sh/). Running the viewer requires a terminal that implements the Kitty graphics protocol, such as Ghostty. The viewer checks for support at startup. The window must have at least 157 columns for offsets up to 8 hexadecimal digits; longer addresses require more space.

```sh
bun run build
./memview path/to/file
./memview -p 1234
```

You can also run it without compiling: `bun run dev path/to/file`.

Press `-` to switch to zoom 0 and `+` to return to zoom 1, preserving the current position:

- **Zoom 1:** Each row of the graphic matches up to 16 bytes in the hexdump. The arrow keys move by one row; Page Up and Page Down move by one screen.
- **Zoom 0:** The graphic shows four 4 KiB pages in a 2 × 2 grid, in Z-order. Each page is 256 × 128 pixels: the bits of each byte run horizontally, and consecutive bytes descend in columns. The blue border marks the page containing the start of the hexdump; the hexadecimal view shows only the portion that fits on screen. The arrow keys move by one 4 KiB page; Page Up and Page Down move by four pages.

Home and End jump to the beginning and end. In process mode, `[` and `]` jump between regions, and the header shows the current region. Press `q` or Ctrl+C to quit.

In zoom 1, the image is stretched so its rows align with the text. In zoom 0, the grid is stretched to fit the panel. Only the visible range is read. The file size is captured when the file is opened; subsequent changes are not accounted for.

Reading process memory requires Linux and access to `/proc/<pid>/maps` and `/proc/<pid>/mem`. The system may deny access because of ptrace permissions, Yama, containers, or other restrictions, even between processes owned by the same user. Only regions marked as readable are shown, with gaps skipped. If an address cannot be read, it appears as `??` in hexadecimal, `?` in ASCII, and gray in the image. The maps and visible memory are refreshed every second. Reading does not stop the process, so it does not provide a consistent snapshot.

Run the tests with `bun test`.
