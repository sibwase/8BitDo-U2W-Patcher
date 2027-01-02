#!/usr/bin/env python3
"""Build U2W v1.10 Switch 2 BLE custom firmware from TC32 C/ASM sources."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PATCHES = Path(__file__).resolve().parent
BUILD = PATCHES / "build"

sys.path.insert(0, str(ROOT / "tools"))
from u2w_boot import (  # noqa: E402
    APP_START,
    PATCH_SECTIONS,
    load_stock_image,
    sha256,
    validate_and_fix_image,
)

RELOCATED_SECTIONS = {
    ".hook_rf_ring_head": 0x02EE,
    ".hook_peer_uart_rx": 0x0992,
    ".hook_peer_uart_wd": 0x17E0,
    ".hook_rf_stick_send": 0x0372,
    ".hook_rf_ack": 0x0CAE,
    ".hook_scan_square": 0x069E,
    ".hook_rf_stick_tx": 0x06BE,
    ".hook_rf_scan": 0x0794,
    ".hook_profile_leds": 0x07D4,
    ".elite_stack_top": 0x00D4,
}

STOCK_HOOK_BYTES = {
    ".elite_stack_top": "00 80 84 00",
    ".ble_conn_params": "14 00 28 00 00 00 e8 03",  # 25-50 ms, latency 0, timeout 10 s
    ".hook_conn_pair_save": "02 90 c7 9a",  # tjl 0xfa14 at 0xd482
    ".hook_rf_stick_tx": "00 90 4f 9e",  # tjl 0x1360 at RAM 0x06be (flash 0x56be)
    ".hook_scan_square": "06 3b 2b 50",  # r3 = [sp, #24]; [r5] = r3 at RAM 0x069e
    ".hook_rf_ring_head": "01 90 73 98",  # tjl 0x13d8 at RAM 0x02ee
    ".hook_rf_stick_send": "00 90 65 9d",  # tjl 0xe40 at RAM 0x0372
    ".hook_rf_ack": "0f 90 f9 98",  # tjl 0xfea4 at RAM 0x0cae
    ".hook_rf_imu_tx": "f2 97 43 9f",  # tjl 0x1360 at 0xe4d6
    ".hook_rf_scan": "fa a3 9b f1",  # r3 = 250 << 6 at RAM 0x0794
    ".hook_peer_uart_init": "02 90 f9 99",  # tjl 0xfce4 at 0xd8ee
    ".hook_peer_uart_wd": "0e 90 80 9a",  # tjl 0xfce4 at RAM 0x17e0 (flash 0x67e0)
    ".hook_peer_uart_rx": "80 a3 5b f0",  # r3 = 128 << 1 at RAM 0x0992
    ".hook_peer_uart_send": "ff 97 2c 9c",  # tjl 0xfd8c at 0x10530
    ".wired_dinput_rate": "04",  # bInterval of `07 05 84 03 40 00 04` at 0x1be37
    ".hook_usb_init": "03 90 89 9c",
    ".hook_usb_poll": "03 90 8a 9c",
    ".hook_usb_vbus": "03 90 27 9a",
    ".hook_elite_notify": "0a 90 36 9a",
    ".hook_usb_out": "fd 97 c7 99",
    ".hook_usb_cfg_desc": "fd 97 92 9a",
    ".hook_usb_dev_desc": "fd 97 d6 9a",
    ".hook_usb_str_mfr": "fd 97 06 9b",
    ".hook_usb_str_product": "fd 97 06 9b",
    ".hook_usb_hid_desc": "fd 97 61 9a",
    ".hook_usb_report_desc": "fd 97 6b 9a",
    ".hook_usb_setup": "ff 97 38 9f",
    ".hook_usb_setup_data": "ff 97 1b 9f",
    ".hook_usb_ep6_rx": "fd 97 57 98",
    ".hook_usb_ep6_vendor": "fe 97 3e 9a",
    ".dinput_square": (  # button bits 2, 3 and 0 at 0xe2d8
        "5a f7 04 c5 80 a2 d2 f1 11 38 02 03 11 32 1a f7 04 c5 80 a2 d2 f0 11 38 02 03 11 32 "
        "da f7 04 c5 80 a2 12 f1 11 38 02 03 11 32"),
    ".hook_batt_refresh": "ff 97 a8 9e",  # tjl 0xdf24 at 0xe1d0
    ".imu_poll": (  # the whole IMU poller at 0xe528, with its constants
        "10 65 81 60 20 0b 1b 48 00 ab 01 c0 01 60 10 6d 00 90 de 9c 00 a8 15 c1 1c 0a 14 58 1c 0b "
        "19 58 64 ea 1c 09 8c 02 f1 c9 12 58 1a 50 1a 0b 1b 48 01 ab eb c1 00 30 17 a0 00 a1 00 a2 "
        "17 0b 01 90 79 9f e3 87 02 90 92 9c 00 a8 df c1 14 0b 1b 48 01 bb 1b f6 1b fe 01 ab d8 c8 "
        "0c 0a 14 58 0c 0b 19 58 64 ea 0b 09 8c 02 d0 c9 12 58 1a 50 0a 0b 1b 48 01 ab ca c1 00 30 "
        "17 a0 00 a1 00 a2 09 0b 01 90 58 9f c2 87 c0 46 40 60 84 00 40 07 80 00 a4 5f 84 00 c0 d4 "
        "01 00 84 5f 84 00 b5 e4 00 00 5d 61 84 00 cd e4 00 00"),
    ".hook_adv_enable": "08 90 99 98",  # tjl 0x15768 at 0xd632
    ".elite_name_ptr": "68 b4 01 00",
    ".elite_pnp_ptr": "4c b5 01 00",
    ".elite_rumble_ptr": "35 d5 00 00",
    ".elite_map_ptr": "d8 b4 01 00",
    ".elite_map_len": "71 00 00 00",
}

# Exact stock-v1.10 bytes at the five Home Ring call sites. These guards are
# mandatory: a different base image or a changed function layout must fail closed.
HOME_RING_HOOK_STOCK = {
    ".hook_home_ring_blink_off": "0f 0b 1a 48 20 a1 8a 03 1a 40 d7 87",
    ".hook_home_ring_blink_on":  "08 0b 19 48 20 a2 0a 03 12 f6 12 fe 1a 40 c7 87",
    ".hook_home_ring_solid_off": "1b f4 19 fc",
    ".hook_home_ring_solid_on":  "1b f4 1a fc",
    ".hook_home_ring_init":     "10 a2 0a 03 12 f6 12 fe 1a 40",
}
HOME_RING_INIT_CONT_ADDR = 0x0F726
HOME_RING_INIT_CONT_STOCK = bytes.fromhex("00 6d")  # stock tpop {pc}

STOCK_SYMS = {
    "stock_copy_bytes": 0x135F0,
    "stock_compare_bytes": 0x13578,
    "stock_fill_bytes": 0x135DC,
    "stock_ll_init_slave": 0x161BC,
    "stock_matrix_set_all_columns": 0x0ED74,
    "stock_matrix_set_column": 0x0ECD0,
    "stock_matrix_read_rows": 0x0ED8C,
    "stock_delay_us": 0x01B1C,
    "stock_att_set_table": 0x17908,
    "stock_smp_init": 0x19FC8,
    "stock_ll_reg_ltk_cb": 0x16240,
    "stock_ll_set_adv_data": 0x158B4,
    "stock_ll_set_scan_rsp": 0x15938,
    "stock_ll_set_adv_enable": 0x15768,
    "stock_gatt_exchange_mtu": 0x187F0,
    "stock_gatt_notify": 0x188D0,
    "stock_ll_ltk_reply": 0x1729C,
    "stock_ll_ltk_neg_reply": 0x172D8,
    "stock_disconn_check": 0x10E94,
    "stock_gatt_init": 0x0D75C,
    "stock_bond_count": 0x1A018,
    "stock_conn_param_update": 0x18CAC,
    "stock_batt_notify": 0x0E1CC,
    "stock_battery_level": 0x00845A04,  # Stock ATT handle 0x002C value
    "stock_start_pairing": 0x0FC0C,
    "stock_noop": 0x0FCE0,
    "stock_input_report": 0x0E248,
    "stock_ble_app_loop": 0x0D6A0,
    "stock_24g_init": 0x0FF94,
    "stock_profile_led_slot": 0x0DA74,
    "stock_is_non_ble": 0x0EEF8,
    "stock_set_rumble": 0x12220,
    "gpio_set_func": 0x129CC,  # Stock U2W v1.10 GPIO mux helper, used by PWM5 setup.
    "stock_ble_rumble": 0x0D534,
    "stock_hid_name": 0x1B468,
    "stock_hid_map": 0x1B4D8,
    "stock_hid_pnp": 0x1B54C,
    "stock_get_imu": 0x0E1F0,
    "stock_get_battery_pct": 0x0DF24,
    "stock_flash_erase_sector": 0x12774,
    "stock_flash_enable_writes": 0x0E690,
    "stock_flash_protect": 0x0E610,
    "stock_l2cap_rx": 0x18F74,
    "stock_ll_tx_fifo_num": 0x02FF8,
    "stock_usb_init": 0x11260,
    "stock_analog_read": 0x018C0,
    "stock_analog_write": 0x01900,
    "stock_usb_poll": 0x112C0,
    "stock_usb_vbus_poll": 0x10E14,
    "stock_usb_out": 0x10EA0,
    "stock_usb_ep4_send": 0x10EF8,
    "stock_uart_request": 0x1045C,
    "stock_uart_init": 0x0FCE4,
    "stock_uart_start": 0x0FD84,
    "stock_rf_24g_tx": 0x01360,
    "stock_rf_ring_head": 0x013D8,
    "stock_rf_stick_send": 0x00E40,
    "stock_rf_stick_build": 0x00DE8,
    "stock_rf_start": 0x00DB0,
    "stock_rf_set_link": 0x0FEA4,
    "stock_usb_ctrl_send": 0x13640,
    "stock_usb_setup": 0x1386C,
    "stock_usb_ep6_rx": 0x10C04,
    "stock_usb_ep6_vendor": 0x11FD8,
    "stock_usb_cfg_desc": 0x10C28,
    "stock_usb_hid_desc": 0x10C4C,
    "stock_usb_report_desc": 0x10C70,
    "stock_usb_dev_desc": 0x10CC4,
    "stock_usb_str_mfr": 0x10D3C,
    "stock_usb_str_product": 0x10D48,
    "stock_aes_ll_encrypt": 0x1B058,
}


def find_tc32_bin() -> Path:
    env = os.environ.get("TC32_BIN")
    if env:
        p = Path(env)
        if (p / "tc32-elf-gcc").is_file():
            return p
    which = shutil.which("tc32-elf-gcc")
    if which:
        return Path(which).resolve().parent
    default = Path.home() / ".local" / "opt" / "tc32" / "bin"
    if (default / "tc32-elf-gcc").is_file():
        return default
    sys.exit(
        "tc32-elf-gcc not found. Install the TC32 toolchain and put it on PATH "
        "or set TC32_BIN=/path/to/tc32/bin."
    )


def run(cmd: list[str]) -> str:
    res = subprocess.run(cmd, text=True, capture_output=True)
    if res.returncode != 0:
        sys.stderr.write(res.stderr)
        res.check_returncode()
    return res.stdout


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--base",
        type=Path,
        required=True,
        help="path to stock U2W v1.10 .dat or raw 0x23800 app backup",
    )
    parser.add_argument(
        "--variant",
        choices=("switch2", "switch1", "unified"),
        default="switch2",
        help="BLE console mode variant to build (default: switch2; switch1: Switch 1 Pro; unified: both NS1+NS2)",
    )
    parser.add_argument("--bond-diagnostics", action="store_true")
    parser.add_argument("--xbox-series", action="store_true",
                        help="Xbox BLE mode as Xbox Series X|S (045e:0b13, 16-byte report) for Windows XInput")
    parser.add_argument("--xbox-modern", action="store_true",
                        help="Xbox BLE mode as Xbox Elite Series 2 with 5.13+ BLE firmware (045e:0b22, 19-byte report)")
    parser.add_argument("--usb-trace", action="store_true",
                        help="switch2: record wired Pro 2 USB setup/bulk activity in RAM (read via c0 7f)")
    parser.add_argument(
        "--export-patch",
        type=Path,
        help="write a redistribution-safe JSON patch (original TC32 bytes only)",
    )
    args = parser.parse_args()
    if args.variant != "switch2" and args.bond_diagnostics:
        parser.error("--bond-diagnostics is only supported with --variant switch2")
    build = (
        BUILD / args.variant
        if args.variant != "switch2"
        else (BUILD / "bond-diagnostics" if args.bond_diagnostics else BUILD)
    )
    defines = (
        ["-DUNIFIED_MODE"] if args.variant == "unified"
        else (["-DSW1_MODE"] if args.variant == "switch1" else (["-DS2_BOND_DIAGNOSTICS"] if args.bond_diagnostics else []))
    )
    if args.usb_trace:
        defines.append("-DS2_USB_TRACE")
    if args.xbox_modern:
        args.xbox_series = True
        defines.append("-DELITE_MODERN")
    if args.xbox_series:
        defines.append("-DELITE_SERIES")
    wired_dinput_secs = {
        ".hook_usb_init", ".hook_usb_poll", ".hook_usb_vbus", ".hook_usb_out", ".wired_dinput_desc",
    }
    wired_switch_secs = {
        ".hook_usb_cfg_desc", ".hook_usb_dev_desc", ".hook_usb_str_mfr",
        ".hook_usb_str_product", ".hook_usb_hid_desc", ".hook_usb_report_desc",
    }
    # Wired Pro Controller 2 (switch2 only): EP0 vendor requests and the EP6 bulk channel.
    wired_pro2_secs = {
        ".hook_usb_setup", ".hook_usb_setup_data", ".hook_usb_ep6_rx", ".hook_usb_ep6_vendor",
    }
    sw1_rf_secs = {
        ".hook_rf_ring_head", ".hook_rf_stick_send", ".hook_rf_ack", ".hook_rf_imu_tx",
        ".hook_rf_scan", ".hook_peer_uart_init", ".hook_peer_uart_wd",
        ".hook_peer_uart_send", ".hook_peer_uart_rx", ".wired_dinput_rate",
    }
    sections = (
        [s for s in PATCH_SECTIONS if s[0] not in wired_dinput_secs | wired_switch_secs | wired_pro2_secs | sw1_rf_secs]
        if args.bond_diagnostics
        else [s for s in PATCH_SECTIONS if s[0] != ".hook_profile_leds"]
    )
    if args.variant == "switch1":
        sections = [s for s in sections if s[0] not in wired_pro2_secs and s[0] != ".cave_tail"]
    elif args.variant == "switch2":  # Pro Controller 2 descriptors have no string indices
        sections = [s for s in sections if s[0] not in {".hook_usb_str_mfr", ".hook_usb_str_product"}]
    if not args.xbox_series:  # only the Series map is longer than the stock ATT length
        sections = [s for s in sections if s[0] != ".elite_map_len"]
    tc32_bin = find_tc32_bin()

    build.mkdir(parents=True, exist_ok=True)
    gcc = str(tc32_bin / "tc32-elf-gcc")
    ld = str(tc32_bin / "tc32-elf-ld")
    objcopy = str(tc32_bin / "tc32-elf-objcopy")
    objdump = str(tc32_bin / "tc32-elf-objdump")
    readelf = str(tc32_bin / "tc32-elf-readelf")

    sources = (
        ("csa2.c", "s2_cfg.c", "s2_gatt.c", "s2_proto.c", "sw1_gatt.c", "sw1_proto.c", "elite.c", "rf_combo.c", "peer_uart.c")
        if args.variant == "unified"
        else (
            ("csa2.c", "s2_cfg.c", "sw1_gatt.c", "sw1_proto.c", "elite.c", "rf_combo.c", "peer_uart.c")
            if args.variant == "switch1"
            else ("csa2.c", "s2_cfg.c", "s2_gatt.c", "s2_proto.c", "elite.c", "rf_combo.c", "peer_uart.c")
        )
    )
    objs: list[str] = []
    for src in sources:
        obj = build / (Path(src).stem + ".o")
        # Makes s2_proto.c ~70 bytes smaller. Never use -fno-ira-share-spill-slots: this GCC then generates
        # wrong code (test_s2_target.py).
        small = ["-fno-move-loop-invariants"] if src == "s2_proto.c" else []
        run([
            gcc, "-std=gnu99", "-Os", "-Wall", "-Werror", "-ffreestanding", "-fno-builtin",
            "-fno-jump-tables", "-ffunction-sections", "-fdata-sections", *small, *defines,
            "-c", str(PATCHES / src), "-o", str(obj),
        ])
        objs.append(str(obj))

    hooks_o = build / "hooks.o"
    run([gcc, "-x", "assembler-with-cpp", *defines, "-c", str(PATCHES / "hooks.s"), "-o", str(hooks_o)])
    objs.append(str(hooks_o))

    home_ring_o = build / "home_ring.o"
    run([gcc, "-x", "assembler-with-cpp", *defines, "-c", str(PATCHES / "home_ring.s"), "-o", str(home_ring_o)])
    objs.append(str(home_ring_o))

    elf = build / "patch.elf"
    ld_cmd = [ld, "-N", "-T", str(PATCHES / "link.ld"), "--no-check-sections"]
    # Wired RAM below the Elite block: switch2 S2_USB (32 B, +128 B trace) incl. the 8 B
    # wired-mode state at its tail; switch1 reserves 12 B for S2_WM + rumble/U2T state (0x847f54..5f).
    usb_reserve = 0 if args.bond_diagnostics else (
        (160 if args.usb_trace else 32) if args.variant != "switch1" else 12)
    ld_cmd += ["--defsym", f"wired_usb_ram_reserve={usb_reserve}"]
    ld_cmd += ["--defsym", "ble_event_ram_reserve=4"]
    ld_cmd += ["--defsym", f"rf_combo_ram_reserve={0 if args.bond_diagnostics else 24}"]
    ld_cmd += ["--defsym", f"peer_uart_ram_reserve={0 if args.bond_diagnostics else 8}"]
    ld_cmd += ["--defsym", f"s2_offset_ram_reserve={80 if args.variant != 'switch1' else 0}"]
    # Series HID map RAM buffer (198 B, rounded) below the wired state; the stack starts below it.
    ld_cmd += ["--defsym", f"elite_hidmap_reserve={220 if args.xbox_modern else 200 if args.xbox_series else 0}"]
    for name, addr in STOCK_SYMS.items():
        ld_cmd += ["--defsym", f"{name}={addr:#x}"]
    ld_cmd += objs + ["-o", str(elf)]
    run(ld_cmd)

    sec_hdrs = run([readelf, "-SW", str(elf)])
    alloc_addrs = {}
    for line in sec_hdrs.splitlines():
        match = re.match(
            r"^\s*\[\s*\d+\]\s+(\.\S+)\s+\S+\s+([\da-f]+)\s+[\da-f]+\s+"
            r"([\da-f]+)\s+[\da-f]+\s+(\S+)",
            line,
        )
        if match:
            name, addr, size, flags = match.groups()
            if "A" in flags and int(size, 16):
                alloc_addrs[name] = int(addr, 16)
    if ".cave_ext" not in alloc_addrs:
        sections = [s for s in sections if s[0] != ".cave_ext"]
    expected_addrs = {name: RELOCATED_SECTIONS.get(name, addr) for name, addr, _ in sections}
    if alloc_addrs != expected_addrs:
        raise RuntimeError(f"ELF section addresses differ from image layout: {alloc_addrs}")

    (build / "patch.dis").write_text(run([objdump, "-d", str(elf)]))

    stock = load_stock_image(args.base)
    buf = bytearray(stock)
    patch_sections = []
    tail = b""

    for sec, flash_addr, max_len in sections:
        bin_path = build / f"{sec.lstrip('.')}.bin"
        run([objcopy, "-O", "binary", "-j", sec, str(elf), str(bin_path)])
        blob = bin_path.read_bytes()
        if not blob:
            raise RuntimeError(f"section {sec} is empty")
        if len(blob) > max_len:
            raise RuntimeError(f"section {sec} size {len(blob)} > max {max_len}")
        if sec == ".cave_ext":
            tail = blob
            patch_sections.append({
                "name": sec,
                "flash_addr": flash_addr,
                "data_hex": blob.hex(),
            })
            print(f"tail    {sec:20s} @ flash {flash_addr:#07x} ({len(blob):4d} bytes)")
            continue
        img_off = flash_addr - APP_START
        if sec in (".cave", ".cave_elite", ".cave_tail") and any(b != 0 for b in buf[img_off : img_off + len(blob)]):
            raise RuntimeError(f"cave at {flash_addr:#x} is not all zeros in stock!")
        if sec in STOCK_HOOK_BYTES:
            expected = bytes.fromhex(STOCK_HOOK_BYTES[sec])
            if len(blob) != len(expected) or buf[img_off : img_off + len(expected)] != expected:
                raise RuntimeError(f"stock bytes differ at {sec} ({flash_addr:#x})")
        if sec in HOME_RING_HOOK_STOCK:
            expected = bytes.fromhex(HOME_RING_HOOK_STOCK[sec])
            if len(blob) != len(expected):
                raise RuntimeError(
                    f"Home Ring hook {sec} assembled to {len(blob)} bytes; expected exactly {len(expected)}"
                )
            if buf[img_off : img_off + len(expected)] != expected:
                raise RuntimeError(
                    f"stock bytes differ at Home Ring hook {sec} ({flash_addr:#x}); refusing to patch"
                )
        buf[img_off : img_off + len(blob)] = blob
        patch_sections.append({
            "name": sec,
            "flash_addr": flash_addr,
            "data_hex": blob.hex(),
        })
        print(f"patched {sec:20s} @ flash {flash_addr:#07x} ({len(blob):4d} bytes)")

    # The init hook must return to the original stock epilogue. This guard is
    # outside the overwritten hook and catches accidental hook-length drift.
    guard_off = HOME_RING_INIT_CONT_ADDR - APP_START
    if stock[guard_off : guard_off + len(HOME_RING_INIT_CONT_STOCK)] != HOME_RING_INIT_CONT_STOCK:
        raise RuntimeError(
            f"stock bytes after Home Ring init hook differ at {HOME_RING_INIT_CONT_ADDR:#x}; refusing to patch"
        )

    patched = validate_and_fix_image(buf, stock, fix_sums=True)
    out_path = build / f"u2w-1.10-{args.variant}-ble.image.bin"
    out_path.write_bytes(patched)
    tail_path = out_path.with_name(out_path.name.replace(".image.bin", ".tail.bin"))
    tail_path.unlink(missing_ok=True)
    if tail:
        tail_path.write_bytes(tail)

    if args.export_patch:
        args.export_patch.parent.mkdir(parents=True, exist_ok=True)
        patch_doc = {
            "format": "u2w-telink-patch-v1",
            "target_model": "8BitDo Ultimate 2 Wireless (PID 0x6012)",
            "base_version": "1.10",
            "base_image_sha256": sha256(stock),
            "patched_image_sha256": sha256(patched),
            **({"patched_tail_sha256": sha256(tail)} if tail else {}),
            "sections": patch_sections,
        }
        args.export_patch.write_text(json.dumps(patch_doc, indent=2) + "\n")
        print(f"wrote patch {args.export_patch}")

    print(f"wrote {out_path} (SHA-256 {sha256(patched)})")
    if tail:
        print(f"wrote {tail_path} (SHA-256 {sha256(tail)})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
