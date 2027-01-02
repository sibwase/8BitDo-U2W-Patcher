#!/usr/bin/env python3
"""Test of the U2W controller flasher on a simulated bootloader (no hardware).

Needs the stock v1.10 image that flash.py saved in backups/.
"""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import flash as fl  # noqa: E402
import u2w_boot as ub  # noqa: E402

BONDS = b"bonds and settings" * 10


class FakePad:
    def __init__(self, flash: bytes) -> None:
        self.flash = bytearray(flash)
        self.steps: list[int] = []      # address of each erase/write
        self.fail_after: int | None = None

    def identify(self) -> int:
        return fl.LOGICAL_PID

    def read_range(self, addr: int, size: int, **_: object) -> bytes:
        return bytes(self.flash[addr : addr + size])

    def step(self, addr: int, end: int) -> None:
        assert ub.APP_START <= addr and end <= 0x2B000, "outside the app and .cave_ext"
        if len(self.steps) == self.fail_after:
            raise RuntimeError("power lost")
        self.steps.append(addr)

    def erase_sector(self, addr: int) -> None:
        self.step(addr, addr + ub.SECTOR_SIZE)
        self.flash[addr : addr + ub.SECTOR_SIZE] = ub.ERASED_SECTOR

    def write_chunk(self, addr: int, data: bytes) -> None:
        assert 1 <= len(data) <= ub.WRITE_CHUNK and set(self.flash[addr : addr + len(data)]) == {0xFF}
        self.step(addr, addr + len(data))
        self.flash[addr : addr + len(data)] = data

    def close(self) -> None:
        pass


def device(app: bytes, gap: bytes) -> bytes:
    """Flash of a controller; gap is what it holds from the end of the app on."""
    flash = bytearray(b"\xff" * 0x80000)
    flash[ub.APP_START : ub.APP_END] = app
    flash[ub.APP_END : ub.APP_END + len(gap)] = gap
    flash[0x2B000 : 0x2B000 + len(BONDS)] = BONDS
    flash[0x2C000 : 0x2C000 + len(BONDS)] = BONDS
    return bytes(flash)


def run(pad: FakePad, *argv: str) -> str:
    """Returns the error message, or ""."""
    fl.BootPad = lambda _: pad
    sys.argv = ["flash.py", "--execute", *argv]
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        try:
            return "" if fl.main() == 0 else "error"
        except (SystemExit, RuntimeError, ValueError) as exc:
            return str(exc) or "error"


def main() -> None:
    stock = ub.load_stock_image(fl.DEFAULT_BACKUP)
    fl.BOOTLOADER_SHA256 = ub.sha256(b"\xff" * ub.APP_START)
    fl.find_boot_device = lambda _: {"path": b"fake"}

    doc = json.loads(fl.DIST_PATCHES["switch2"].read_text())
    old_app, old_tail = ub.apply_patch_file(stock, fl.DIST_PATCHES["switch2"])
    with tempfile.TemporaryDirectory() as tmp:
        patch = Path(tmp) / "long.json"
        for size in (100, 0x800, 0x801, 0x1800, ub.TAIL_SIZE):      # in 1, 2 and 3 sectors
            tail = bytes(i * 7 % 251 for i in range(size))
            for s in doc["sections"]:
                if s["name"] == ".cave_ext":
                    s["data_hex"] = tail.hex()
            doc["patched_tail_sha256"] = ub.sha256(tail)
            for opt in (doc.get("options") or {}).values():
                for ch in (opt.get("choices") or {}).values():
                    if "patched_tail_sha256" in ch:
                        ch["patched_tail_sha256"] = doc["patched_tail_sha256"]
            patch.write_text(json.dumps(doc))
            want = device(old_app, tail)

            # Over stock, and over an older custom build with an old debug log at 0x2a000
            for before in (device(stock, b""), device(old_app, old_tail.ljust(0x1800, b"\xff") + b"log" * 400)):
                pad = FakePad(before)
                assert run(pad, "--patch", str(patch), "--base", str(fl.DEFAULT_BACKUP)) == "" and pad.flash == want
                steps = len(pad.steps)
                if 0x5000 in pad.steps:
                    assert max(pad.steps[pad.steps.index(0x5000):]) < 0x6000, "header sector is not last"
                # Power lost halfway: the next run repairs it
                for fail in range(0, steps, max(1, steps // 12)):
                    pad = FakePad(before)
                    pad.fail_after = fail
                    assert run(pad, "--patch", str(patch), "--base", str(fl.DEFAULT_BACKUP)) == "power lost"
                    pad.fail_after = None
                    assert run(pad, "--patch", str(patch), "--base", str(fl.DEFAULT_BACKUP), "--recover-unknown") == "" and pad.flash == want

            pad = FakePad(want)
            assert run(pad, "--patch", str(patch), "--base", str(fl.DEFAULT_BACKUP)) == "" and not pad.steps
            assert run(pad, "--restore", str(fl.DEFAULT_BACKUP)) == "" and pad.flash == device(stock, b"")

            # Restored with a tool up to v1.3.0: it leaves the part after 0x29000
            pad = FakePad(device(stock, b"\xff" * 0x800 + tail[0x800:]))
            assert run(pad, "--patch", str(patch), "--base", str(fl.DEFAULT_BACKUP)) == "" and pad.flash == want

        # Too long, or unknown data right after a stock app
        doc["sections"] = [s | {"data_hex": "00" * (ub.TAIL_SIZE + 1)} if s["name"] == ".cave_ext" else s
                           for s in doc["sections"]]
        patch.write_text(json.dumps(doc))
        for before, args in ((want, ("--patch", str(patch), "--base", str(fl.DEFAULT_BACKUP))), (device(stock, b"unknown"), ())):
            pad = FakePad(before)
            assert run(pad, *args) and not pad.steps

    # Verify unified variant (NS1 + NS2 + Stock + Xbox) flashes cleanly and restores to stock
    uni_app, uni_tail = ub.apply_patch_file(stock, fl.DIST_PATCHES["unified"], {"xbox": "elite-legacy"}, home_ring="1")
    uni_want = device(uni_app, uni_tail)
    for before in (device(stock, b""), device(old_app, old_tail)):
        pad = FakePad(before)
        assert run(pad, "--variant", "unified", "--xbox", "elite-legacy", "--home-ring", "1", "--base", str(fl.DEFAULT_BACKUP)) == ""
        assert pad.flash == uni_want
    # Verify --apple-133hz flips stock adv/GAP, Xbox adv, and SW1 adv/val_appear to 0x03C2
    for v in ("switch1", "switch2", "unified"):
        base_a, _ = ub.apply_patch_file(stock, fl.DIST_PATCHES[v], {"xbox": "elite-legacy"})
        hz_a, _ = ub.apply_patch_file(stock, fl.DIST_PATCHES[v], {"xbox": "elite-legacy"}, apple_133hz=True)
        assert hz_a[ub.STOCK_ADV_APPEAR_ADDR - ub.APP_START : ub.STOCK_ADV_APPEAR_ADDR - ub.APP_START + 2] == b"\xc2\x03"
        assert hz_a[ub.STOCK_GAP_APPEAR_ADDR - ub.APP_START : ub.STOCK_GAP_APPEAR_ADDR - ub.APP_START + 2] == b"\xc2\x03"
        assert base_a != hz_a
    pad = FakePad(uni_want)
    assert run(pad, "--restore", str(fl.DEFAULT_BACKUP)) == "" and pad.flash == device(stock, b"")
    print("PASS: flash, restore, power loss and limits of the code area after the app")


if __name__ == "__main__":
    main()
