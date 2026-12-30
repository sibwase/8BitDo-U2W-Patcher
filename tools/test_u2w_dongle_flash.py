#!/usr/bin/env python3
"""Host unit tests for the U2W dongle flasher (simulated bootloader, no hardware)."""

from __future__ import annotations

import contextlib
import io
import json
import os
import struct
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import u2w_boot as ub  # noqa: E402
import u2w_dongle_flash as df  # noqa: E402


class FakePad:
    def __init__(self, flash: bytes, fail_after: int | None = None) -> None:
        self.flash = bytearray(flash)
        self.writes = 0
        self.fail_after = fail_after  # cut the power once this many erases/writes are done

    def read_range(self, addr: int, size: int, **_: object) -> bytes:
        return bytes(self.flash[addr : addr + size])

    def erase_sector(self, addr: int) -> None:
        self.check_power()
        self.writes += 1
        self.flash[addr : addr + df.SECTOR_SIZE] = b"\xff" * df.SECTOR_SIZE

    def write_chunk(self, addr: int, data: bytes) -> None:
        self.check_power()
        assert self.flash[addr : addr + len(data)] == b"\xff" * len(data)
        self.writes += 1
        self.flash[addr : addr + len(data)] = data

    def check_power(self) -> None:
        if self.writes == self.fail_after:
            raise RuntimeError("power lost")

    def close(self) -> None:
        pass


def bootloader_accepts(flash: bytes, base: int) -> bool:
    """Dongle bootloader 0x1e4: the flag and length always come from the app header, even for staging."""
    size = struct.unpack_from("<I", flash, df.APP_START + 0x18)[0]
    assert size < 0x10000, "header erased: the bootloader would read flash for hours"
    if not flash[df.APP_START + 0x1E]:
        return True
    return sum(flash[base : base + size - 4]) == struct.unpack_from("<I", flash, base + size)[0]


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
    for off, stock_bytes in df.RF_HOOKS.values():
        img[off : off + len(stock_bytes)] = stock_bytes
    for off, (stock_bytes, _) in (df.STICK_PATCHES | df.BUTTON_PATCHES).items():
        img[off : off + len(stock_bytes)] = stock_bytes
    img[0x08:0x0C] = b"KNLT"
    struct.pack_into("<I", img, 0x18, 0x9D74)
    struct.pack_into("<H", img, 0x1C, df.LOGICAL_PID)
    stock = df.fix_dongle_checksums(img)
    df.STOCK_IMAGE_SHA256 = df.sha256(stock)
    patched = df.build_125hz_image(stock)
    assert all(patched[o : o + len(new)] == new for o, (_, new) in (df.STICK_PATCHES | df.BUTTON_PATCHES).items())
    # What earlier versions of this tool installed: 125 Hz without the stick centre fix
    old_125hz = bytearray(stock)
    old_125hz[df.PATCH_OFF : df.PATCH_OFF + 2] = df.PATCH_125HZ_INSN
    old_125hz = df.fix_dongle_checksums(old_125hz)
    # ... with the stick centre fix but without Square, and with Square only in Switch mode (v1.0.0)
    old_square = []
    for undo in (df.BUTTON_PATCHES, df.DINPUT_SQUARE_PATCH):
        old = bytearray(patched)
        for off, (stock_bytes, _) in undo.items():
            old[off : off + len(stock_bytes)] = stock_bytes
        old_square.append(df.fix_dongle_checksums(old))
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

            # Without a good recovery copy on the dongle, a local stock image is not enough
            backup = Path("backups/u2w-dongle-v1.06-stock.bin")
            assert backup.read_bytes() == stock
            Path("base.bin").write_bytes(stock)
            for bad_copy in (b"", other):
                pad = FakePad(make_flash(stock, bad_copy, metadata()))
                for argv in ((), ("--stock", "base.bin"), ("--restore",)):
                    err, _ = run(*argv, "--execute")
                    assert "0x13000" in err and pad.writes == 0
                backup.unlink()
                err, _ = run("--execute", "--force")
                assert "0x13000" in err and pad.writes == 0 and not backup.exists()
                err, out = run("--stock", "base.bin", "--execute", "--force")
                assert not err and "WARNING" in out
                assert pad.read_range(df.APP_START, df.IMAGE_SIZE) == patched
                backup.write_bytes(stock)

            # Combined-packet patch: hooks + tail are written, recognized later, and fully removed again
            doc = {
                "format": df.RF_PATCH_FORMAT,
                "base_image_sha256": df.sha256(stock),
                "hooks": {n: "01020304" for n in df.RF_HOOKS},
                "tail_hex": "a5" * 100,
            }
            image, tail = df.build_rf_image(stock, doc, check_hash=False)
            Path("rf.json").write_text(json.dumps(doc))
            pad = FakePad(make_flash(stock, stock, metadata()))
            err, _ = run("--rf-patch", "rf.json", "--execute")
            assert "patched_sha256" in err and pad.writes == 0
            doc["patched_sha256"] = df.sha256(image + tail)
            Path("rf.json").write_text(json.dumps(doc))
            before = bytes(pad.flash)
            err, _ = run("--rf-patch", "rf.json", "--execute")
            assert not err, err
            want = (image + tail).ljust(df.ERASE_END - df.APP_START, b"\xff")
            assert pad.read_range(df.APP_START, len(want)) == want
            assert pad.flash[: df.APP_START] == before[: df.APP_START]
            assert pad.flash[df.ERASE_END :] == before[df.ERASE_END :]
            err, _ = run("--restore", "--execute")
            assert not err and bytes(pad.flash) == before
            err, _ = run("--rf-patch", "rf.json", "--restore")
            assert "cannot be combined" in err

            # Power loss after any erase/write: a complete image boots, or the bootloader restores stock
            region = df.ERASE_END - df.APP_START
            doc2 = doc | {"tail_hex": "5a" * 200}
            doc2["patched_sha256"] = df.sha256(image + bytes.fromhex(doc2["tail_hex"]))
            Path("rf2.json").write_text(json.dumps(doc2))
            rf = (image + tail).ljust(region, b"\xff")
            rf2 = (image + bytes.fromhex(doc2["tail_hex"])).ljust(region, b"\xff")
            plain, hz125 = stock.ljust(region, b"\xff"), patched.ljust(region, b"\xff")
            for old, new, argv in (
                (plain, rf, ("--rf-patch", "rf.json")), (hz125, rf, ("--rf-patch", "rf.json")),
                (rf, rf2, ("--rf-patch", "rf2.json")), (rf, hz125, ()), (rf, plain, ("--restore",)),
                (plain, hz125, ()),
                (old_125hz.ljust(region, b"\xff"), hz125, ()),
                *((old.ljust(region, b"\xff"), hz125, ()) for old in old_square),
            ):
                start = make_flash(old, stock, metadata())
                pad = FakePad(start)
                err, _ = run(*argv, "--execute")
                assert not err and pad.read_range(df.APP_START, region) == new, err
                for cut in range(pad.writes):
                    pad = FakePad(start, cut)
                    err, _ = run(*argv, "--execute")
                    assert err == "power lost"
                    if bootloader_accepts(pad.flash, df.APP_START):
                        assert pad.read_range(df.APP_START, region) in (old, new), hex(cut)
                    else:
                        assert bootloader_accepts(pad.flash, df.STAGING_START)

            # Oversized tails and patches for another image are refused before writing
            for bad, needle in (
                ({"tail_hex": "00" * (df.TAIL_SIZE + 1)}, "tail size"),
                ({"base_image_sha256": "0" * 64}, "different stock image"),
            ):
                Path("bad.json").write_text(json.dumps(doc | bad))
                pad = FakePad(start)
                err, _ = run("--rf-patch", "bad.json", "--execute")
                assert needle in err and pad.writes == 0, (needle, err, pad.writes)
        finally:
            os.chdir(cwd)

    print("PASS: all U2W dongle flasher tests passed.")


if __name__ == "__main__":
    main()
