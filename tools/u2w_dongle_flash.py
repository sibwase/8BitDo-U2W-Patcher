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

Also fixes the Switch-mode stick centre: stock sends 0xfff - (raw >> 4) = 0x800 at rest, but its
factory calibration (SPI 0x603d) claims 0x7f0, so hosts see every stick about 0.8% off centre.

And sends Square (the Map button) as Capture in Switch mode and as button 16 in D-Input. The controller
needs this repo's firmware for that: stock firmware never sends the button to the dongle.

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
import json
import os
import select
import struct
import sys
import time
import zlib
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
CHECKSUM_ADDR = APP_START + 0x9D74  # byte sum the bootloader checks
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

# Switch-mode stick data as image offset -> (stock, patched); 12-bit pairs, 0x7f0 -> centre 0x800, range 0x7ff.
_STOCK, _CENTRE, _RANGE = (bytes.fromhex(h) for h in ("f0077f", "000880", "fff77f"))
STICK_PATCHES = {
    # SPI 0x603d: left max, centre, min; right centre, min, max
    0x8145: (_STOCK * 6, _RANGE + _CENTRE + _RANGE + _CENTRE + _RANGE * 2),
    0x84D8: (_STOCK * 2, _CENTRE * 2),  # resting sticks in 0x21 subcommand replies
    0x9D17: (_STOCK * 2, _CENTRE * 2),  # initial 0x30 report
}

# Switch-mode button packing: the code for Home, Minus and Plus, rewritten to the same size with Square added.
# r3 = buttons, [sp, #20] = 0x30 report buttons; r0, r1 and r3 are free afterwards.
CAPTURE_PATCH = {
    0x6914: (
        bytes.fromhex("99f304c580a149f1053801030531" "19f704c580a149f0053801030531"
                      "d9f704c580a39bf005390b030533"),
        struct.pack(
            "<21H",
            0x3805,                          # r0 = [sp, #20]
            0xF399, 0xC502, 0xA180, 0xF149, 0x0308,  # if (r3 & 1 << 17) r0 |= 0x1000   Home
            0xF719, 0xC502, 0xA180, 0xF049, 0x0308,  # if (r3 & 1 << 3)  r0 |= 0x100    Minus
            0xF119, 0xC502, 0xA180, 0xF189, 0x0308,  # if (r3 & 1 << 27) r0 |= 0x2000   Square -> Capture
            0xA101, 0x0019, 0xF249, 0x0308,          # r0 |= (r3 & 1) << 9              Plus
            0x3005,                          # [sp, #20] = r0
        ),
    ),
}

# D-Input button packing: the code for one stick click, Home and Minus, rewritten to the same size with Square added
# as button 16, which the stock report descriptor declares but never uses.
# r3 = buttons, [sp, #84] = report buttons; r0, r1 and r2 are free afterwards.
DINPUT_SQUARE_PATCH = {
    0x6AD2: (
        bytes.fromhex("59f704c580a2d2f115390a031532" "9af304c580a252f115390a031532"
                      "19f704c580a2d2f015390a031532"),
        struct.pack(
            "<21H",
            0x3815,                          # r0 = [sp, #84]
            0xF759, 0xC502, 0xA180, 0xF1C9, 0x0308,  # if (r3 & 1 << 2)  r0 |= 0x4000   Stick click
            0xF399, 0xC502, 0xA180, 0xF149, 0x0308,  # if (r3 & 1 << 17) r0 |= 0x1000   Home
            0xF119, 0xC502, 0xA180, 0xF209, 0x0308,  # if (r3 & 1 << 27) r0 |= 0x8000   Square -> button 16
            0xA108, 0x0019, 0xF1C9, 0x0308,          # r0 |= (r3 & 8) << 7              Minus
            0x3015,                          # [sp, #84] = r0
        ),
    ),
}
BUTTON_PATCHES = CAPTURE_PATCH | DINPUT_SQUARE_PATCH

# Optional combined 2.4G stick + IMU packets (patches/u2w_dongle): hook image offsets and stock bytes.
RF_PATCH_FORMAT = "u2w-dongle-rf-patch-v1"
# None may be in flash sector 0x5000: the bootloader needs its header to auto-restore from staging.
RF_HOOKS = {
    "hook_rx": (0x12C4, bytes.fromhex("ff97ce9c")),
    "hook_main": (0x1536, bytes.fromhex("23ec76bb")),
}
TAIL_SIZE = ERASE_END - APP_END  # erased in stock; holds the patch code

APP_REPORT_OUT = 0x81
APP_REPORT_IN = 0x02

# Verified from dongle app 0xc1a0..0xc1c8: writes 0x5a to analog reg 0x3c and reboots to 2dc8:3208
JUMP_BOOT_PKT = bytes((0x81, 0x05, 0x00, 0x51, 0x00)).ljust(64, b"\x00")


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def telink_crc32_no_xor(buf: bytes) -> int:
    return zlib.crc32(buf) ^ 0xFFFFFFFF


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
    for off, (old, new) in (STICK_PATCHES | BUTTON_PATCHES).items():
        if buf[off : off + len(old)] != old:
            raise ValueError(f"unexpected bytes at +{off:#x}: {buf[off : off + len(old)].hex()}")
        buf[off : off + len(new)] = new
    return fix_dongle_checksums(buf)


def validate_rf_patch_doc(doc: dict) -> tuple[dict[str, bytes], bytes]:
    """Validate dongle RF patch schema/sizes before touching the device."""
    if not isinstance(doc, dict) or doc.get("format") != RF_PATCH_FORMAT:
        raise ValueError(f"unsupported dongle RF patch format: {doc.get('format') if isinstance(doc, dict) else type(doc).__name__!r}")
    if doc.get("base_image_sha256") != STOCK_IMAGE_SHA256:
        raise ValueError("dongle RF patch was built for a different stock image")
    raw_hooks = doc.get("hooks")
    if not isinstance(raw_hooks, dict) or set(raw_hooks) != set(RF_HOOKS):
        raise ValueError(f"unexpected hooks in dongle RF patch: {sorted(raw_hooks) if isinstance(raw_hooks, dict) else raw_hooks!r}")
    hooks: dict[str, bytes] = {}
    for name, (_off, stock_bytes) in RF_HOOKS.items():
        new = bytes.fromhex(raw_hooks[name])
        if len(new) != len(stock_bytes):
            raise ValueError(f"hook {name} length {len(new)} != expected {len(stock_bytes)}")
        hooks[name] = new
    tail = bytes.fromhex(doc["tail_hex"])
    if not 0 < len(tail) <= TAIL_SIZE:
        raise ValueError(f"tail size {len(tail)} outside 1..{TAIL_SIZE}")
    return hooks, tail


def build_rf_image(stock: bytes, doc: dict, check_hash: bool = True) -> tuple[bytes, bytes]:
    """Apply a combined-packet patch on top of the 125 Hz image. Returns (image, tail at APP_END)."""
    if doc.get("format") != RF_PATCH_FORMAT:
        raise ValueError(f"unsupported dongle RF patch format: {doc.get('format')!r}")
    if doc.get("base_image_sha256") != sha256(stock):
        raise ValueError("dongle RF patch was built for a different stock image")
    hooks, tail = validate_rf_patch_doc(doc)
    buf = bytearray(build_125hz_image(stock))
    for name, (off, stock_bytes) in RF_HOOKS.items():
        new = hooks[name]
        if buf[off : off + len(new)] != stock_bytes:
            raise ValueError(f"stock bytes differ at {name} (+{off:#x})")
        buf[off : off + len(new)] = new
    image = fix_dongle_checksums(buf)
    if check_hash and sha256(image + tail) != doc.get("patched_sha256"):
        raise ValueError("patched dongle image does not match the patch file's patched_sha256")
    return image, tail


def without_patches(app: bytes) -> bytes:
    """Undo everything this tool (or an older version of it) patches, to recognize v1.06."""
    buf = bytearray(app)
    if buf[PATCH_OFF : PATCH_OFF + 2] == PATCH_125HZ_INSN:
        buf[PATCH_OFF : PATCH_OFF + 2] = STOCK_INSN
    for off, (old, new) in (STICK_PATCHES | BUTTON_PATCHES).items():
        if buf[off : off + len(new)] == new:
            buf[off : off + len(old)] = old
    for off, stock_bytes in RF_HOOKS.values():
        buf[off : off + len(stock_bytes)] = stock_bytes
    try:
        return fix_dongle_checksums(buf)
    except ValueError:
        return app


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
    if len(resp) < 20 or resp[0] != APP_REPORT_IN or resp[1] != ub.CLASS:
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
    """Refuse to replace anything but v1.06 (stock or any patch combination) unless forced."""
    if app == stock or without_patches(app) == stock:
        return
    msg = f"installed app (SHA-256 {sha256(app)}) is not stock or patched v1.06"
    if not force:
        raise RuntimeError(
            f"{msg}; nothing written. If the dongle runs a different official version, flashing would "
            "downgrade it. To replace it anyway (e.g. after an interrupted flash), rerun with --force."
        )
    print(f"WARNING: {msg}; replacing it because of --force.")


def write_sector_data(pad: ub.BootPad, addr: int, data: bytes) -> None:
    """Program an erased sector. The chunk with the image checksums goes last, so an interrupted write
    never leaves an app that the bootloader accepts without its tail code."""
    if not (APP_START <= addr and addr + len(data) <= ERASE_END):
        raise ValueError(f"refusing to write out-of-bounds range [{addr:#x}, {addr+len(data):#x})")
    offs = range(0, len(data), ub.WRITE_CHUNK)
    for off in sorted(offs, key=lambda o: addr + o <= CHECKSUM_ADDR < addr + o + ub.WRITE_CHUNK):
        pad.write_chunk(addr + off, data[off : off + ub.WRITE_CHUNK])


def expected_sector(image: bytes, addr: int) -> bytes:
    off = addr - APP_START
    prog_len = min(SECTOR_SIZE, len(image) - off)
    return image[off : off + prog_len] + b"\xff" * (SECTOR_SIZE - prog_len)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description="Patch & flash 8BitDo Ultimate 2 Wireless 2.4G Dongle (0x6013, v1.06) for 125 Hz Switch mode, stick center fix, and Square forwarding."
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
        help="Actually enter bootloader, erase/write changed sectors, and verify (default is dry-run)",
    )
    ap.add_argument(
        "--out",
        type=Path,
        default=None,
        help="Optional path to write the target 40448-byte image (plus the --rf-patch tail)",
    )
    ap.add_argument(
        "--force",
        action="store_true",
        help="Replace the installed app even if it is not v1.06 (recovery after an interrupted flash)",
    )
    ap.add_argument(
        "--rf-patch",
        type=Path,
        default=None,
        help="also apply the combined stick + IMU packet patch (dist/u2w-dongle-v1.06-combined-rf.patch.json); "
        "only useful with the patched controller firmware",
    )
    args = ap.parse_args(argv)

    if args.rf_patch and args.restore:
        raise SystemExit("--rf-patch and --restore cannot be combined")
    if args.rf_patch and not args.rf_patch.is_file():
        raise SystemExit(f"--rf-patch file not found: {args.rf_patch}")
    rf_doc = json.loads(args.rf_patch.read_text()) if args.rf_patch else None
    if rf_doc is not None:
        validate_rf_patch_doc(rf_doc)

    def build_target(stock_image: bytes) -> tuple[bytes, bytes]:
        if args.restore:
            return stock_image, b""
        if rf_doc is not None:
            return build_rf_image(stock_image, rf_doc)
        return build_125hz_image(stock_image), b""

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
        target, tail = build_target(stock)
        mode_label = "stock v1.06 (62.5 Hz)" if args.restore else "patched v1.06 (125 Hz Switch, stick center, Square)"
        if tail:
            mode_label += f" + combined RF packets ({len(tail)}-byte tail at {APP_END:#x})"
        print(f"Stock source : {stock_src}")
        print(f"Target image : {mode_label}")
        print(f"Target SHA256: {sha256(target + tail)}")
        diff_offs = [i for i in range(IMAGE_SIZE) if target[i] != stock[i]]
        print(f"Diff vs stock: {len(diff_offs)} bytes")
        for i in diff_offs:
            print(f"  +0x{i:04x} (flash 0x{APP_START+i:05x}): 0x{stock[i]:02x} -> 0x{target[i]:02x}")
        if args.out:
            args.out.write_bytes(target + tail)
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
        # The bootloader recovers from an interrupted flash with this copy, so check it on every
        # run, also when the stock image comes from a file.
        print("Checking the recovery copy of stock v1.06 on the dongle (0x13000)...")
        staging = pad.read_range(STAGING_START, IMAGE_SIZE)
        if sha256(staging) != STOCK_IMAGE_SHA256:
            msg = "the dongle's staging slot (0x13000) does not hold stock v1.06"
            if stock is None or not args.force:
                raise RuntimeError(
                    f"{msg}, so it could not recover from an interrupted flash; nothing written.\n"
                    "  - Update the dongle to v1.06 with 8BitDo's updater first, or only if it no longer "
                    "works anyway, rerun with --stock <stock v1.06 file> --force."
                )
            print(f"WARNING: {msg}; continuing because of --force. Do NOT unplug while flashing.")
        elif stock is None:
            stock = staging
            backup_path = Path("backups/u2w-dongle-v1.06-stock.bin")
            backup_path.parent.mkdir(parents=True, exist_ok=True)
            backup_path.write_bytes(stock)
            target, tail = build_target(stock)
            if args.out:
                args.out.write_bytes(target + tail)
                print(f"Wrote image to {args.out}")

        installed = pad.read_range(APP_START, ERASE_END - APP_START)
        check_installed_app(installed[:IMAGE_SIZE], stock, args.force)

        # Compare each sector in 0x5000..0xF000 against current flash; only touch dirty sectors
        dirty_sectors: list[tuple[int, bytes]] = []
        for addr in range(APP_START, ERASE_END, SECTOR_SIZE):
            want = expected_sector(target + tail, addr)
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
                    raise RuntimeError(
                        f"verification failed at sector 0x{addr:05x}; keep the dongle plugged in and rerun "
                        "with --restore --execute --force"
                    )

        print("All sectors verified! Unplug and replug the dongle to boot the new firmware.")
    finally:
        pad.close()

    print("Done.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
