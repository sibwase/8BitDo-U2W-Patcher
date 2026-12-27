# 8BitDo Ultimate 2 Wireless — 2.4G Dongle (125 Hz Switch Pro)

Unofficial open-source Telink firmware patch for the **8BitDo Ultimate 2 Wireless 2.4G USB Receiver** (PID `0x6013`, stock **v1.06**), raising Switch Pro USB `0x30` report polling from **62.5 Hz** to **125 Hz** (`8.00 ms`).

> [!WARNING]
> **Flashing custom firmware carries risk.**
> - This is an **unofficial**, community-made modification with **no warranty** of any kind.
> - **Supported hardware ONLY:** **8BitDo Ultimate 2 Wireless 2.4G USB Receiver** (`2dc8:6013`, stock **v1.06**, Telink).
> - This flashes the **2.4G receiver**, **not** the controller. Do **not** flash onto the *Ultimate 2 Bluetooth 2.4G receiver* (`0x6011`).
> - Power off the controller before connecting so the dongle is in idle `2dc8:6013` mode.
> - Only changed sectors in `[0x5000, 0xf000)` are written. The bootloader (`0x0000..0x4fff`), stock staging backup (`0x12000..0x1ce00`), and pairing records (`0x1e000..0x1ffff`) are never modified.
> - The flasher refuses to write while an official update is staged or when the installed app is not v1.06 (`--force` overrides only the version check).

## What It Changes

- Raises Switch Pro mode (`Home + Y` over 2.4G) USB `0x30` report polling from **62.5 Hz** (`16.00 ms`) to **125 Hz** (`8.00 ms`).
- Verified at `125.0 Hz` in-game over `057e:2009`.
- Fully reversible back to stock **v1.06** (`62.5 Hz`).

## Flashing Instructions

### Option A: Browser (Recommended)
Open **[sibwase.github.io/8BitDo-Ultimate2-Patcher](https://sibwase.github.io/8BitDo-Ultimate2-Patcher/)** in Chrome, Edge, Brave, or Opera:
1. Power off the controller so the dongle is idle (`2dc8:6013`).
2. On the **Firmware** tab, scroll to the **2.4G Dongle — 125 Hz Switch Pro** card and click **Connect Dongle**.
3. Click **Patch** (or **Restore** to revert to stock 62.5 Hz).
4. Unplug and replug the dongle when done.

### Option B: Python CLI
Requires **Python 3.10+** and `pip install hidapi`.

```bash
# Power off the controller so the dongle is in idle 2dc8:6013 mode.
python3 tools/u2w_dongle_flash.py                     # Dry-run (read-only)
python3 tools/u2w_dongle_flash.py --execute           # Flash 125 Hz patch (2 sectors)
python3 tools/u2w_dongle_flash.py --restore --execute # Restore stock v1.06 (62.5 Hz)
```

Unplug and replug the dongle after flashing.

## Tests

```bash
python3 tools/test_u2w_dongle_flash.py
```

## Related Guides

- [U2W_CONTROLLER.md](U2W_CONTROLLER.md) — Ultimate 2 Wireless controller (`0x6012`, stock v1.10) firmware, modes, and button combos.
- [U2BT_DONGLE.md](U2BT_DONGLE.md) — Ultimate 2 Bluetooth 2.4G receiver (`0x6011`, stock v1.03) — different hardware platform.
