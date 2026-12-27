#!/usr/bin/env python3
"""Patcher & flasher for the 8BitDo Ultimate 2 Wireless 2.4G Dongle (PID 0x6013, v1.06).

Fixes stock v1.06's Switch Pro USB 0x30 report throttling (62.5 Hz -> 125 Hz):
  - Stock's main loop (0x1bba) already calls switch_usb_task() (0xa170) every
    8.000 ms (125 Hz) and increments ms_counter (0x00843278) by +8.
  - Inside switch_usb_task() at 0xa1f4 (payload offset 0x51f4), stock checks
    `if (last_tx_ms + 10 > ms_counter) return;` (`b1 0a` = `tadds r1, #10`).
  - Because ms_counter steps by +8, every odd tick fails (8 < 10) and is
    skipped, dropping Switch mode to 16.0 ms (62.5 Hz).
  - Changing that single byte from `0x0a` (#10) to `0x08` (#8) unlocks exact
    125 Hz (8.000 ms) Switch Pro polling (native wired Pro Controller cadence).

Safety:
  - Dry-run by default; pass --execute to write flash.
  - Verifies logical PID 0x6013, pinned bootloader SHA-256, and stock v1.06
    image before writing.
  - Refuses to write while an official update is staged, or when the installed
    app is not v1.06 (stock or patched by this tool) unless --force is given.
  - Never touches the bootloader (0x0000..0x4fff), the stock staging backup
    slot (0x12000..0x1ce00), or device settings/pairing (0x1e000..0x1ffff).
  - Only erases/writes sectors that actually differ from flash, and verifies
    every written sector by read-back.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import select
import struct
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import u2w_boot as ub  # noqa: E402

try:
    import hid
except ImportError:
    hid = None  # type: ignore[assignment]

VID = 0x2DC8
APP_PID = 0x6013
BOOT_PID = 0x3208
LOGICAL_PID = 0x6013
VERSION = 106

APP_START = 0x5000
IMAGE_SIZE = 0x9E00
APP_END = APP_START + IMAGE_SIZE
STAGING_START = 0x13000
METADATA_START = 0x12000
SECTOR_SIZE = 0x1000
ERASE_END = (APP_END + SECTOR_SIZE - 1) & -SECTOR_SIZE  # 0x0F000

STOCK_BOOTLOADER_SHA256 = (
    "20b9904986708ffae77491630faa24a5fb98ef073cdb557488a82be05e9ce5e7"
)
STOCK_IMAGE_SHA256 = (
    "e5bc101ea9b9f1c970a7fbffe4a92261400ad49cbdb58d4190d08a6fd404b3fe"
)

# 0xa1f4 in flash = 0x51f4 in payload: `b1 0a` (tadds r1, #10) -> `b1 08` (tadds r1, #8)
PATCH_OFF = 0x51F4
STOCK_INSN = bytes((0x0A, 0xB1))  # little-endian 0xb10a: tadds r1, #10
PATCH_125HZ_INSN = bytes((0x08, 0xB1))  # little-endian 0xb108: tadds r1, #8

APP_REPORT_OUT = 0x81
APP_REPORT_IN = 0x02

# Verified from dongle app 0xc1a0..0xc1c8: writes 0x5a to analog reg 0x3c and reboots to 2dc8:3208
JUMP_BOOT_PKT = bytes((0x81, 0x05, 0x00, 0x51, 0x00)).ljust(64, b"\x00")


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def telink_crc32_no_xor(buf: bytes) -> int:
    crc = 0xFFFFFFFF
    for b in buf:
        crc ^= b
        for _ in range(8):
            crc = (crc >> 1) ^ (0xEDB88320 if (crc & 1) else 0)
    return crc


def fix_dongle_checksums(buf: bytearray) -> bytes:
    if len(buf) != IMAGE_SIZE:
        raise ValueError(f"image size {len(buf):#x} != {IMAGE_SIZE:#x}")
    if buf[0x08:0x0C] != b"KNLT":
        raise ValueError("missing KNLT magic at +0x08")
    pid = struct.unpack_from("<H", buf, 0x1C)[0]
    if pid != LOGICAL_PID:
        raise ValueError(f"PID {pid:#06x} != {LOGICAL_PID:#06x}")
    sz = struct.unpack_from("<I", buf, 0x18)[0]
    if sz != 0x9D74:
        raise ValueError(f"unexpected Telink size {sz:#x} (expected 0x9d74)")

    crc = telink_crc32_no_xor(bytes(buf[: sz - 4]))
    struct.pack_into("<I", buf, sz - 4, crc)
    byte_sum = sum(buf[: sz - 4]) & 0xFFFFFFFF
    struct.pack_into("<I", buf, sz, byte_sum)
    return bytes(buf)


def build_125hz_image(stock: bytes) -> bytes:
    if sha256(stock) != STOCK_IMAGE_SHA256:
        raise ValueError(
            f"stock image SHA-256 {sha256(stock)} != expected {STOCK_IMAGE_SHA256}"
        )
    if stock[PATCH_OFF : PATCH_OFF + 2] != STOCK_INSN:
        raise ValueError(
            f"unexpected bytes at +0x{PATCH_OFF:x}: {stock[PATCH_OFF:PATCH_OFF+2].hex()}"
        )
    buf = bytearray(stock)
    buf[PATCH_OFF : PATCH_OFF + 2] = PATCH_125HZ_INSN
    return fix_dongle_checksums(buf)


def load_stock_from_file(path: Path) -> bytes:
    raw = path.read_bytes()
    if len(raw) == IMAGE_SIZE:
        img = raw
    elif len(raw) == IMAGE_SIZE + 28:
        img = raw[28:]
    elif len(raw) == 0x20000:
        img = raw[STAGING_START : STAGING_START + IMAGE_SIZE]
        if sha256(img) != STOCK_IMAGE_SHA256:
            img = raw[APP_START : APP_START + IMAGE_SIZE]
    else:
        raise ValueError(f"unrecognized stock file size: {len(raw)} bytes ({path})")
    if sha256(img) != STOCK_IMAGE_SHA256:
        raise ValueError(f"{path} does not match stock v1.06 SHA-256")
    return img


def find_hidraw_for_pid(vid: int, pid: int) -> str | None:
    target = f"{vid:08X}:{pid:08X}"
    sys_hidraw = Path("/sys/class/hidraw")
    if not sys_hidraw.exists():
        return None
    for entry in sorted(sys_hidraw.iterdir()):
        uevent = (entry / "device" / "uevent").read_text(errors="ignore").upper()
        if target in uevent:
            return f"/dev/{entry.name}"
    return None


def app_read_identify(fd: int) -> int:
    pkt = (
        bytes((APP_REPORT_OUT,))
        + struct.pack("<BHHHHII", ub.CLASS, ub.CMD_IDENTIFY, 0, 0, 0, 0, 0).ljust(
            63, b"\x00"
        )
    )
    os.write(fd, pkt)
    r, _, _ = select.select([fd], [], [], 1.0)
    if not r:
        raise RuntimeError("timeout waiting for app CMD_IDENTIFY reply")
    resp = os.read(fd, 64)
    if resp[0] != APP_REPORT_IN or resp[1] != ub.CLASS:
        raise RuntimeError(f"unexpected app reply: {resp[:10].hex()}")
    return struct.unpack_from("<H", resp, 18)[0]


def try_find_boot_device() -> dict | None:
    if hid is None:
        return None
    devs = [d for d in hid.enumerate(VID) if d["product_id"] == BOOT_PID]
    if len(devs) > 1:
        raise RuntimeError(f"multiple 2dc8:3208 bootloaders found ({len(devs)}); disconnect other 8BitDo devices")
    return devs[0] if devs else None


def enter_bootloader_from_app(hidraw_path: str, wait_s: float = 8.0) -> None:
    fd = os.open(hidraw_path, os.O_RDWR)
    try:
        pid = app_read_identify(fd)
        if pid != LOGICAL_PID:
            raise RuntimeError(
                f"refusing to reboot unexpected logical PID {pid:#06x} (expected {LOGICAL_PID:#06x})"
            )
        print(f"Verified dongle app (PID {pid:#06x}) on {hidraw_path}; jumping to 2dc8:3208 bootloader...")
        os.write(fd, JUMP_BOOT_PKT)
    finally:
        os.close(fd)

    deadline = time.monotonic() + wait_s
    while time.monotonic() < deadline:
        if try_find_boot_device() is not None:
            time.sleep(0.25)
            return
        time.sleep(0.15)
    raise RuntimeError("timed out waiting for 2dc8:3208 bootloader to enumerate")


def open_boot_dongle(auto_enter: bool) -> ub.BootPad:
    dev_info = try_find_boot_device()
    if dev_info is None:
        if not auto_enter:
            raise RuntimeError(
                "2dc8:3208 bootloader not found (pass --execute while dongle is plugged in as 2dc8:6013)"
            )
        hidraw_path = find_hidraw_for_pid(VID, APP_PID)
        if hidraw_path is None:
            raise RuntimeError(
                "neither 2dc8:3208 bootloader nor 2dc8:6013 idle dongle found. "
                "Turn off the controller so the dongle is in idle 2dc8:6013 mode."
            )
        enter_bootloader_from_app(hidraw_path)
        dev_info = try_find_boot_device()
        if dev_info is None:
            raise RuntimeError("2dc8:3208 bootloader disappeared")

    pad = ub.BootPad(dev_info)
    try:
        pid = pad.identify()
        if pid != LOGICAL_PID:
            raise RuntimeError(
                f"wrong device in bootloader: logical PID {pid:#06x} != {LOGICAL_PID:#06x}"
            )
        boot = pad.read_range(0, 0x5000)
        if sha256(boot) != STOCK_BOOTLOADER_SHA256:
            raise RuntimeError(
                f"bootloader SHA-256 {sha256(boot)} != expected {STOCK_BOOTLOADER_SHA256}"
            )
        return pad
    except Exception:
        pad.close()
        raise


def check_installed_app(app: bytes, stock: bytes, force: bool) -> None:
    """Refuse to replace anything but v1.06 (stock or 125 Hz) unless forced."""
    if app in (stock, build_125hz_image(stock)):
        return
    msg = f"installed app (SHA-256 {sha256(app)}) is not stock or patched v1.06"
    if not force:
        raise RuntimeError(
            f"{msg}; nothing written. If the dongle runs a different official version, flashing would "
            "downgrade it. To replace it anyway (e.g. after an interrupted flash), rerun with --force."
        )
    print(f"WARNING: {msg}; replacing it because of --force.")


def write_sector_data(pad: ub.BootPad, addr: int, data: bytes) -> None:
    if not (APP_START <= addr and addr + len(data) <= ERASE_END):
        raise ValueError(f"refusing to write out-of-bounds range [{addr:#x}, {addr+len(data):#x})")
    off = 0
    while off < len(data):
        chunk = data[off : off + ub.WRITE_CHUNK]
        pad.write_chunk(addr + off, chunk)
        off += len(chunk)


def expected_sector(image: bytes, addr: int) -> bytes:
    off = addr - APP_START
    prog_len = min(SECTOR_SIZE, len(image) - off)
    return image[off : off + prog_len] + b"\xff" * (SECTOR_SIZE - prog_len)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description="Patch & flash 8BitDo Ultimate 2 Wireless 2.4G Dongle (0x6013, v1.06) for 125 Hz Switch mode."
    )
    ap.add_argument(
        "--stock",
        type=Path,
        default=None,
        help="Path to stock v1.06 .dat, 40448-byte image, or 128 KiB flash dump (default: auto-detect or read from dongle staging slot)",
    )
    ap.add_argument(
        "--restore",
        action="store_true",
        help="Restore stock v1.06 (62.5 Hz Switch mode) instead of flashing 125 Hz patch",
    )
    ap.add_argument(
        "--execute",
        action="store_true",
        help="Actually enter bootloader, erase/write changed sectors, verify, and reboot (default is dry-run)",
    )
    ap.add_argument(
        "--out",
        type=Path,
        default=None,
        help="Optional path to write the target 40448-byte image",
    )
    ap.add_argument(
        "--force",
        action="store_true",
        help="Replace the installed app even if it is not v1.06 (recovery after an interrupted flash)",
    )
    args = ap.parse_args(argv)

    if args.stock is not None and not args.stock.is_file():
        raise SystemExit(f"--stock file not found: {args.stock}")
    if args.execute and hid is None:
        # Check before touching the dongle: without hidapi it would be left in its bootloader.
        raise SystemExit("--execute needs the Python 'hid' module: pip install hidapi")

    # Locate stock v1.06 image
    stock_candidates = [
        args.stock,
        Path("backups/u2w-dongle-v1.06-full.bin"),
        Path("backups/u2w-dongle-v1.06-stock.bin"),
    ]
    stock: bytes | None = None
    stock_src: str = ""
    for c in stock_candidates:
        if c is not None and c.is_file():
            try:
                stock = load_stock_from_file(c)
                stock_src = str(c)
                break
            except ValueError:
                if c == args.stock:
                    raise

    if stock is None and not args.execute:
        if args.out:
            raise SystemExit("--out without --execute needs a local stock v1.06 image: pass --stock <path>")
        print("No local stock v1.06 image found (pass --stock <path> to preview the byte changes).")
        print("--execute reads and verifies stock v1.06 from the dongle's own staging slot (0x13000).")

    if stock is not None:
        target = stock if args.restore else build_125hz_image(stock)
        mode_label = "stock v1.06 (62.5 Hz)" if args.restore else "patched v1.06 (125 Hz Switch)"
        print(f"Stock source : {stock_src}")
        print(f"Target image : {mode_label}")
        print(f"Target SHA256: {sha256(target)}")
        diff_offs = [i for i in range(IMAGE_SIZE) if target[i] != stock[i]]
        print(f"Diff vs stock: {len(diff_offs)} bytes")
        for i in diff_offs:
            print(f"  +0x{i:04x} (flash 0x{APP_START+i:05x}): 0x{stock[i]:02x} -> 0x{target[i]:02x}")
        if args.out:
            args.out.write_bytes(target)
            print(f"Wrote image to {args.out}")

    if not args.execute:
        hidraw_path = find_hidraw_for_pid(VID, APP_PID)
        boot_dev = try_find_boot_device()
        print("\nDry-run only (no flash written).")
        print(f"  Idle dongle (2dc8:6013): {hidraw_path or 'not found'}")
        print(f"  Bootloader  (2dc8:3208): {'found' if boot_dev else 'not found'}")
        print("Re-run with --execute to flash.")
        return 0

    pad = open_boot_dongle(auto_enter=True)
    try:
        ub.validate_update_metadata(
            pad.read_range(METADATA_START, ub.METADATA_LEN), METADATA_START
        )
        if stock is None:
            print("Reading stock v1.06 from staging slot (0x13000)...")
            stock = pad.read_range(STAGING_START, IMAGE_SIZE)
            if sha256(stock) != STOCK_IMAGE_SHA256:
                raise RuntimeError("staging slot 0x13000 does not match stock v1.06")
            backup_path = Path("backups/u2w-dongle-v1.06-stock.bin")
            backup_path.parent.mkdir(parents=True, exist_ok=True)
            backup_path.write_bytes(stock)
            target = stock if args.restore else build_125hz_image(stock)
            if args.out:
                args.out.write_bytes(target)
                print(f"Wrote image to {args.out}")

        installed = pad.read_range(APP_START, ERASE_END - APP_START)
        check_installed_app(installed[:IMAGE_SIZE], stock, args.force)

        # Compare each sector in 0x5000..0xF000 against current flash; only touch dirty sectors
        dirty_sectors: list[tuple[int, bytes]] = []
        for addr in range(APP_START, ERASE_END, SECTOR_SIZE):
            want = expected_sector(target, addr)
            off = addr - APP_START
            if installed[off : off + SECTOR_SIZE] != want:
                dirty_sectors.append((addr, want))

        if not dirty_sectors:
            print("Flash already matches target image; nothing to write.")
        else:
            print(f"Updating {len(dirty_sectors)} changed sector(s): {[hex(a) for a, _ in dirty_sectors]}")
            for addr, want in dirty_sectors:
                print(f"  Erasing  0x{addr:05x}...", flush=True)
                pad.erase_sector(addr)
                # Write only up to last non-0xFF byte in sector
                end = len(want)
                while end > 0 and want[end - 1] == 0xFF:
                    end -= 1
                print(f"  Writing  0x{addr:05x} ({end} bytes)...", flush=True)
                write_sector_data(pad, addr, want[:end])
                print(f"  Verifying 0x{addr:05x}...", flush=True)
                got = pad.read_range(addr, SECTOR_SIZE)
                if got != want:
                    raise RuntimeError(f"verification failed at sector 0x{addr:05x}")

        print("All sectors verified! Unplug and replug the dongle to boot the new firmware.")
    finally:
        pad.close()

    print("Done.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
