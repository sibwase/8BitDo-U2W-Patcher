#!/usr/bin/env python3
"""Host unit tests for the U2W dongle flasher (simulated bootloader, no hardware)."""

from __future__ import annotations

import contextlib
import io
import os
import struct
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import u2w_boot as ub  # noqa: E402
import u2w_dongle_flash as df  # noqa: E402


class FakePad:
    def __init__(self, flash: bytes) -> None:
        self.flash = bytearray(flash)
        self.writes = 0

    def read_range(self, addr: int, size: int, **_: object) -> bytes:
        return bytes(self.flash[addr : addr + size])

    def erase_sector(self, addr: int) -> None:
        self.writes += 1
        self.flash[addr : addr + df.SECTOR_SIZE] = b"\xff" * df.SECTOR_SIZE

    def write_chunk(self, addr: int, data: bytes) -> None:
        self.writes += 1
        self.flash[addr : addr + len(data)] = data

    def close(self) -> None:
        pass


def metadata(pending: int = 0) -> bytes:
    meta = bytearray(ub.METADATA_LEN)
    struct.pack_into("<I", meta, 0x18, pending)
    struct.pack_into("<H", meta, 0x30, ub.crc16_modbus(bytes(meta[:0x30])))
    return bytes(meta)


def make_flash(app: bytes, stock: bytes, meta: bytes) -> bytes:
    flash = bytearray(b"\xff" * 0x20000)
    flash[df.APP_START : df.APP_START + len(app)] = app
    flash[df.METADATA_START : df.METADATA_START + len(meta)] = meta
    flash[df.STAGING_START : df.STAGING_START + len(stock)] = stock
    return bytes(flash)


def run(*argv: str) -> tuple[str, str]:
    """Return (error message or "", stdout)."""
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        try:
            df.main(list(argv))
        except (SystemExit, RuntimeError, ValueError) as exc:
            return str(exc) or "error", out.getvalue()
    return "", out.getvalue()


def main() -> None:
    img = bytearray((i * 7 + (i >> 8)) & 0xFF for i in range(df.IMAGE_SIZE))
    img[df.PATCH_OFF : df.PATCH_OFF + 2] = df.STOCK_INSN
    img[0x08:0x0C] = b"KNLT"
    struct.pack_into("<I", img, 0x18, 0x9D74)
    struct.pack_into("<H", img, 0x1C, df.LOGICAL_PID)
    stock = bytes(img)
    df.STOCK_IMAGE_SHA256 = df.sha256(stock)
    patched = df.build_125hz_image(stock)
    other = bytes([stock[0] ^ 1]) + stock[1:]

    pad: FakePad | None = None
    opened = 0

    def fake_open(auto_enter: bool) -> FakePad:
        nonlocal opened
        opened += 1
        assert pad is not None
        return pad

    df.open_boot_dongle = fake_open
    df.find_hidraw_for_pid = lambda vid, pid: None
    df.try_find_boot_device = lambda: None
    df.hid = object()

    cwd = os.getcwd()
    with tempfile.TemporaryDirectory() as tmp:
        os.chdir(tmp)
        try:
            # Dry run on a fresh clone works without a stock image and never opens the dongle
            err, out = run()
            assert not err and "Dry-run only" in out and opened == 0

            # A mistyped --stock path is an error, never a silent fallback
            err, _ = run("--stock", "missing.dat", "--execute")
            assert "not found" in err and opened == 0

            # Missing hidapi stops before the dongle is sent to its bootloader
            df.hid = None
            err, _ = run("--execute")
            assert "hidapi" in err and opened == 0
            df.hid = object()

            # A pending official update blocks flashing
            pad = FakePad(make_flash(stock, stock, metadata(ub.PENDING_UPDATE_MAGIC)))
            err, _ = run("--execute")
            assert "pending" in err and "0x12000" in err and pad.writes == 0

            # Stock from the staging slot: flashes, and --out is honored
            pad = FakePad(make_flash(stock, stock, metadata()))
            before = bytes(pad.flash)
            err, _ = run("--execute", "--out", "out.bin")
            assert not err and Path("out.bin").read_bytes() == patched
            assert pad.read_range(df.APP_START, df.IMAGE_SIZE) == patched
            assert pad.flash[: df.APP_START] == before[: df.APP_START]
            assert pad.flash[df.ERASE_END :] == before[df.ERASE_END :]

            # Already patched: nothing written; --restore brings stock back
            pad.writes = 0
            err, _ = run("--execute")
            assert not err and pad.writes == 0
            err, _ = run("--restore", "--execute")
            assert not err and pad.read_range(df.APP_START, df.IMAGE_SIZE) == stock

            # Any other installed app is refused unless --force is given
            pad = FakePad(make_flash(other, stock, metadata()))
            err, _ = run("--execute")
            assert "--force" in err and pad.writes == 0
            err, out = run("--execute", "--force")
            assert not err and "WARNING" in out
            assert pad.read_range(df.APP_START, df.IMAGE_SIZE) == patched
        finally:
            os.chdir(cwd)

    print("PASS: all U2W dongle flasher tests passed.")


if __name__ == "__main__":
    main()
