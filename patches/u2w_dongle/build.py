#!/usr/bin/env python3
"""Build the U2W dongle v1.06 combined-packet patch (JSON for tools/u2w_dongle_flash.py --rf-patch)."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path[:0] = [str(ROOT / "tools"), str(ROOT / "patches" / "u2w")]

import u2w_dongle_flash as df  # noqa: E402
from build import find_tc32_bin, run  # noqa: E402

STOCK_SYMS = {"stock_rx_stick": 0x0C64}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--base", type=Path, required=True, help="stock v1.06 .dat, app image or 128 KiB dump")
    ap.add_argument("--out", type=Path, default=HERE / "build" / "u2w-dongle-v1.06-combined-rf.patch.json")
    args = ap.parse_args()

    stock = df.load_stock_from_file(args.base)
    out_dir = HERE / "build"
    out_dir.mkdir(exist_ok=True)
    tc32 = find_tc32_bin()
    gcc, ld, objcopy, objdump, readelf = (
        str(tc32 / f"tc32-elf-{t}") for t in ("gcc", "ld", "objcopy", "objdump", "readelf"))

    run([gcc, "-std=gnu99", "-Os", "-Wall", "-Werror", "-ffreestanding", "-fno-builtin", "-fno-jump-tables",
         "-c", str(HERE / "rf_combo_rx.c"), "-o", str(out_dir / "rf_combo_rx.o")])
    run([gcc, "-x", "assembler-with-cpp", "-c", str(HERE / "hooks.s"), "-o", str(out_dir / "hooks.o")])
    elf = out_dir / "patch.elf"
    run([ld, "-N", "-T", str(HERE / "link.ld"), "--no-check-sections",
         *[a for n, v in STOCK_SYMS.items() for a in ("--defsym", f"{n}={v:#x}")],
         str(out_dir / "rf_combo_rx.o"), str(out_dir / "hooks.o"), "-o", str(elf)])
    (out_dir / "patch.dis").write_text(run([objdump, "-d", str(elf)]))

    want = {f".{n}": off for n, (off, _) in df.RF_HOOKS.items()} | {".tail": df.APP_END}
    got = {m[1]: int(m[2], 16)
           for m in re.finditer(r"\]\s+(\.\S+)\s+\S+\s+([\da-f]+)\s+[\da-f]+\s+(?!0+\s)[\da-f]+\s+[\da-f]+\s+\S*A",
                                run([readelf, "-SW", str(elf)]))}
    if got != want:
        raise RuntimeError(f"ELF sections differ from the expected layout: {got}")

    def blob(sec: str) -> bytes:
        path = out_dir / f"{sec}.bin"
        run([objcopy, "-O", "binary", "-j", f".{sec}", str(elf), str(path)])
        return path.read_bytes()

    doc = {
        "format": df.RF_PATCH_FORMAT,
        "target_model": "8BitDo Ultimate 2 Wireless 2.4G receiver (PID 0x6013)",
        "base_image_sha256": df.sha256(stock),
        "hooks": {n: blob(n).hex() for n in df.RF_HOOKS},
        "tail_hex": blob("tail").hex(),
    }
    image, tail = df.build_rf_image(stock, doc, check_hash=False)
    doc["patched_sha256"] = df.sha256(image + tail)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(doc, indent=2) + "\n")
    print(f"wrote {args.out} (tail {len(tail)}/{df.TAIL_SIZE} bytes, SHA-256 {doc['patched_sha256']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
