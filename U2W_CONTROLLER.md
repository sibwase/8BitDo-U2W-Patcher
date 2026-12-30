# 8BitDo Ultimate 2 Wireless — Controller Custom Firmware

Unofficial open-source Telink `TLSR8258` firmware patch for the **8BitDo Ultimate 2 Wireless Controller** (Xbox A/B/X/Y layout, logical PID `0x6012`, stock **v1.10**), adding **native Nintendo Switch 2 Pro BLE** (or optional **Switch 1 Pro BLE**), **Xbox BLE profiles**, **4 universal Bluetooth slots**, **tuned IMU polling**, **2.4G RF stick-queue pacing**, **configurable Home Ring PWM**, and **live USB tuning**.

> [!WARNING]
> **Flashing custom firmware carries risk.**
> - This is an **unofficial**, community-made modification with **no warranty** of any kind.
> - **Supported hardware ONLY:** **8BitDo Ultimate 2 Wireless Controller** (PID `0x6012`, stock **v1.10**).
> - **Do NOT flash** this onto the *Ultimate 2 Bluetooth* (`0x600f`), *Ultimate 2C*, or any other controller. Both the WebHID flasher and `tools/flash.py` verify hardware PID and bootloader hashes before erasing anything.
> - Header sector `0x5000` is always programmed **last**, and every modified sector is read back and verified.
> - No proprietary 8BitDo firmware is hosted in this repository.

## Features (v1.10)

- **Native Nintendo Switch 2 Pro BLE** (`switch2`, default) — CSA #2, 2M PHY, 5 ms polling, **single-packet `TX=70 B` DLE** (`8×80 B blt_txfifo`, `0` extra RAM, `RX=27 B`) + **connection-event report pacing (`s2_pace_cb`, `fifo > 1`)**, USB-only `CONFIRM_LTK` stored-bond shortcut (BLE peers must run `0x15/04`), flash bond persistence, Home wake, 6-axis IMU, HD Rumble 2, GL/GR paddles, and Capture.
- **Optional Switch 1 Pro BLE HOGP** (`--variant switch1`) — BLE (`057e:2009`) for macOS/Linux/PC with a unique MAC-based SPI `0x6000` serial (prevents duplicate entries on macOS Game Controllers), omitted optional Manufacturer Name (`0x2A29`) for faster reconnects (GAP name `Pro Controller` unchanged), **single-packet `TX=68 B` DLE** (`8×80 B blt_txfifo`, `RX=27 B`, fitting Switch 1 `0x30` `55 B`, Elite 2 Legacy `45 B`, and Stock `40 B` in 1 packet), and wired Switch 1 Pro USB (`125 Hz`, host-timed). Also includes **133 Hz Bluetooth connection-event pacing** (8BitDo, Xbox, and Switch 1 modes), **1000 Hz wired D-Input + 400 Hz IMU + EP4/EP5 rumble-buffer fix** (with live IMU kept active in wired D-Input), **CH32X035 stick-freeze workaround (`peer_uart.c`, counting from the first stick frame, advancing `sent` only on DMA start, with DMA-busy retry, `TX_BUF` IRQ guard, and a 400 ms watchdog hook at `0x017e0` that preserves cold-boot sync and disables padding on a mid-session stall)**, and **Combined RF 2.4G packets (`rf_combo.c`, 400 Hz IMU / ~858–910 stick updates/s with the Combined RF dongle patch, cable stick scan lifted to `99.7%`)**. (`switch2` keeps Home Ring PWM, Live Tuning, TX DLE, and BLE pacing without `rf_combo.c`, `peer_uart.c`, or 1000 Hz wired D-Input due to tight cave space.)
- **Full-precision stick packing (both `switch1` and `switch2`)** — packs sticks directly from the 16-bit axis pairs (`0x00846d48/4c`) instead of stock's 8-bit truncation: **12-bit** in Switch 1 `0x30` (16-bit in `0x3F`), **12-bit** in Switch 2, and **16-bit** in Xbox BLE modes (`series`, `elite`, `elite-legacy`), eliminating the `+0.39%` resting offset (`0x808`) on Switch 1 Bluetooth.
- **Square button forwarding (both `switch1` and `switch2`)** — sends **Square** as **Capture** in 2.4G Switch mode and as **button 16** in D-Input (wired, Bluetooth, and 2.4G; 2.4G requires the updated dongle patch as well).
- **IMU polling & 2.4G RF starvation fix** — lowers Telink `UART cmd 0x17` IMU polling from 7.5 ms (133.3 Hz) to 3.0 ms (333 Hz) for `switch2` BLE and wired Switch 2 (`switch1` keeps stock 7.5 ms / 133.3 Hz in BLE and wired Switch 1, skips unused `cmd 0x17` polls in Xbox `series`/`elite` BLE and Switch 1 `0x3F`, and gates wired Switch 1 by `imu_enabled` to reduce CH32X035 UART/I2C load; `switch1` wired D-Input and 2.4G Combined RF poll at 400 Hz), and caps queued `type-5` stick/button entries in the 4-slot 2.4G RF TX ring at 2 while always admitting one packet so buttons stay responsive.
- **4 universal Bluetooth slots** (`Home + Up/Down/Left/Right`) with independent modes, MACs, and bonds — keeps Stock 8BitDo, Xbox, and Switch modes side by side.
- **Xbox BLE mode** (`--xbox series | elite | elite-legacy`) — native XInput on Windows (`series`/`elite`), independent `P1`–`P4` paddles on Windows/Linux Steam (`elite`) or Apple platforms (`elite-legacy`), and full **16-bit stick precision**.
- **Wired USB Nintendo Switch modes** — hold **`Y`** while plugging in for wired Pro Controller 2 (`switch2`) or Switch 1 Pro (`switch1`) with auto console detection.
- **Configurable Home Ring PWM & live USB tuning** — default `100%` PWM (`--home-ring 0..100|stock`), live Home Ring & Rumble strength in the WebHID **Tuning** tab (2% steps, 1 s test pulse; sliders disabled until connected), and cable battery readout in wired D-Input (`Hold B + USB`).
- **Lower BLE input lag, faster pairing & Linux fixes** — repartitions stock `blt_txfifo` in-place (`16×40 B → 8×80 B`, `0` extra RAM) so every BLE report fits in one packet (`TX=68 B` on `switch1`, `TX=70 B` on `switch2`, `RX=27 B`), sets stock/Xbox preferred connection parameters (`0x0001b558`: `6/6/59/200`) to avoid Linux BlueZ `45 ms` stalls on fresh pairings, skips the redundant `60–75 ms` flash erase (`0x0000d482`) during pairing, caps stale TX-FIFO backlog, times Bluetooth reports to the connection event on both variants, times wired Switch 1/2 reports to USB `EP4`, and fixes stock PnP ID Vendor Source (`0x12` → `0x02`) so Steam Input gets gyro and extra buttons over Bluetooth.

## Measured Results (`switch1`, macOS BLE & Wired D-Input)

Two flashed controllers (`Pro Controller (K)` and `(S)`) measured on macOS in **Switch 1 Pro BLE** (`057e:2009`, 30 rounds × `6 s dual + 4 s IMU`, `2M PHY`, `Rx [27 -> 68, 656]`):

- **Air traffic (`bluetoothd`):** dropped from `180–201 pkt/s` (`DLE=27 B`, 3 fragments) to **`65–68 pkt/s`** (`1` packet per `15 ms` event, `-67%`).
- **`Pro Controller (K)`:** avg **`66.07 Hz`** (was `62.61 Hz`, min `42.22 → 64.81 Hz`), gaps `>20 ms` `697 → 158` (`-77%`), `>30 ms` `329 → 72` (`-78%`), `>50 ms` `7 → 0`.
- **`Pro Controller (S)`:** avg **`66.49 Hz`** (was `63.45 Hz`, min `57.33 → 66.01 Hz`, **30/30** rounds `>= 66 Hz`), gaps `>20 ms` `567 → 72` (`-87%`), `>30 ms` `331 → 41` (`-88%`), `>50 ms` `1 → 0`.
- **IMU:** `0` zero packets in all 60 IMU samples (`7943`/`7984` packets).
- **Wired D-Input (`2dc8:6012`, macOS, rear switch on `BT`):** `542.41 Hz` (`dt avg=1.84 ms`, `max=2.79 ms`, `>5 ms=0`), live IMU in **`2713/2713`** packets (`1917/2712` changing).

## Which Bluetooth Mode to Use

| Host | Recommended | Notes |
| --- | --- | --- |
| **Windows** | Xbox (`--xbox series`, default) | Native XInput & rumble. Use `--xbox elite` for Steam paddles (needs Xbox Extended Feature Support). Stock mode works in Steam with gyro + 4 extra buttons. |
| **Linux / Steam Deck** | Stock 8BitDo or `--xbox elite` | Stock gives gyro + 4 extra buttons via Steam Input. `--xbox elite` exposes `P1`–`P4` without extra rules (`elite-legacy` needs [`tools/udev/61-u2w-xbox-elite.rules`](tools/udev/61-u2w-xbox-elite.rules)). |
| **macOS / iOS / tvOS** | `--xbox elite-legacy` or `--variant switch1` | `elite-legacy` exposes `P1`–`P4` + rumble via GameController. `switch1` gives Switch 1 Pro BLE with unique SPI serials. |
| **Switch 2** | `--variant switch2` (default) | Native BLE Pro Controller 2 + wired USB pairing. |

## Flashing Instructions

### Option A: Browser (Recommended)
Open **[sibwase.github.io/8BitDo-U2W-Patcher](https://sibwase.github.io/8BitDo-U2W-Patcher/)** in Chrome, Edge, Brave, or Opera:
1. Power off the controller, hold **LB + RB**, and plug in USB (`2dc8:3208`).
2. Click **Connect Bootloader** and save a **Back Up** copy (first time only).
3. Choose options, run **Check First**, then click **Install Firmware**.
4. Unplug USB and power-cycle the controller.

### Option B: Python CLI
Requires **Python 3.10+** and `pip install hidapi` (use `sudo` or a `udev` rule on Linux if needed).

```bash
# 1. Dry-run & auto-backup stock v1.10 to backups/u2w-stock-v1.10.image.bin
python3 tools/flash.py

# 2. Flash (pick options as needed)
python3 tools/flash.py --execute                        # Switch 2 + Xbox Series X|S (defaults)
python3 tools/flash.py --xbox elite --execute           # Switch 2 + Xbox Elite 2 (0b22)
python3 tools/flash.py --xbox elite-legacy --execute    # Switch 2 + Xbox Elite 2 Legacy (0b05)
python3 tools/flash.py --variant switch1 --execute      # Switch 1 Pro BLE & wired (combinable with --xbox)
python3 tools/flash.py --home-ring 1 --execute          # Home Ring default: 0..100 (% PWM) or stock

# Upgrade from an earlier custom build or restore stock v1.10
python3 tools/flash.py --base backups/u2w-stock-v1.10.image.bin --execute
python3 tools/flash.py --restore backups/u2w-stock-v1.10.image.bin --execute
```

Unplug USB and power-cycle when done.

## Button Combos & 4 Universal BT Slots

- **Factory slot defaults:** `Up` = Stock 8BitDo, `Down` = Stock 8BitDo, `Left` = Xbox, `Right` = Switch.
- **Bluetooth (rear switch on BT, from off):**
  - `Home` — reconnect to last-used slot.
  - `Home + Up / Down / Left / Right` — recall that slot.
  - `D-pad + B / X / Y + Home` — assign slot mode (`B` = Stock, `X` = Xbox, `Y` = Switch); changing mode assigns a fresh MAC and clears the old bond.
  - `Home + B / X / Y` — jump to the last-used slot of that mode.
- **2.4G Dongle (rear switch on 2.4G, from off):** `Home + B` (D-Input), `Home + X` (XInput), `Home + Y` (Switch), `Home` (last used; stock v1.10 does not remember the last 2.4G mode).
- **Wired USB (saved across plug-ins; stock v1.10 only exposes XInput over USB):**
  - Hold **`X`** — XInput (`2dc8:310b`). Also restores PC detection in **8BitDo Ultimate Software V2**.
  - Hold **`B`** — D-Input (`2dc8:6012`, added by custom firmware — stock v1.10 ships the descriptors but never enables the mode) with gyro (**1000 Hz / 400 Hz IMU on `switch1`** with non-overlapping EP4/EP5 rumble buffers; 250 Hz on `switch2`), paddles, rumble, and **Live Tuning** (also readable directly via WebHID `0x01` in Diagnostics).
  - Hold **`Y`** — wired Switch Pro / Pro 2.
  - With XInput saved, plugging into a Switch auto-detects and re-enumerates automatically.

## Xbox BLE Profiles, Linux udev & Notes

- **`series` (`045e:0b13`):** Xbox Series X|S — broadest XInput compatibility, Share button, rumble, battery. No paddle fields (use hardware paddle mapping).
- **`elite` (`045e:0b22`):** Xbox Elite Series 2 (BLE 5.13+) — native Windows XInput + independent `P1`–`P4` paddles in Windows Steam (with Xbox Extended Feature Support) and Linux Steam.
- **`elite-legacy` (`045e:0b05`):** Xbox Elite Series 2 (older BLE) — `P1`–`P4` paddles, rumble, and battery on macOS/iOS/iPadOS/tvOS and Linux Steam (with raw IMU bytes `23–34`). Generic HID on Windows.
- **Linux paddle access for `elite-legacy`:**
  ```bash
  sudo cp tools/udev/61-u2w-xbox-elite.rules /etc/udev/rules.d/
  sudo udevadm control --reload && sudo udevadm trigger
  ```
- **Re-pairing note:** after changing `--xbox`, remove the old Bluetooth pairing on the host. On macOS, reassign the slot (`D-pad + X + Home`) if an old HID name is cached.
- **`xpadneo`:** non-Steam games may see shifted buttons under `xpadneo`; prefer `hid-microsoft` or Stock 8BitDo mode.
- **Hardware note:** holding a paddle and pressing **Square** clears that paddle's mapping (stock 8BitDo behavior). In D-Input mode, Square is also reported as **button 16** (usable by external remappers; Steam/SDL ignores button 16). In 2.4G Switch mode, Square is sent as **Capture** when both controller and dongle are updated.

## Why No Switch 1 Bluetooth on Real Switch 1 Consoles?

The Ultimate 2 Wireless uses a **Telink TLSR8258** BLE-only SoC (no Bluetooth Classic BR/EDR). Real Nintendo Switch 1 consoles require BT Classic for wireless Pro Controllers, while Switch 2 moved to BLE. For Switch 1, use the **2.4G dongle** (`Home + Y`, see [U2W_DONGLE.md](U2W_DONGLE.md) for 125 Hz polling) or wired USB (**Hold `Y`** with `--variant switch1`). The Bluetooth side of `--variant switch1` targets BLE-capable hosts (macOS / Linux / PC).

## Optional Full 512 KiB Flash Dump

```bash
python3 tools/u2w_read_flash.py --boot --start 0 --length 0x80000 -o backups/u2w-full-512k.bin
```

Saved with `0600` permissions — contains private Bluetooth MAC and pairing keys. **Never share it publicly.** Standard **Back Up** (`0x23800` B) contains no personal data.

## Building from Source & CI

Host unit tests run with any C99 compiler; TC32 firmware sections are compiled on GitHub Actions via [`.github/workflows/build.yml`](.github/workflows/build.yml) (no proprietary firmware bytes uploaded) and WebHID smoke checks / deployment run via [`.github/workflows/pages.yml`](.github/workflows/pages.yml).

```bash
# Host unit tests
cc -std=gnu99 -Wall -Wextra -Werror -DHOST_TEST \
    patches/u2w/csa2.c patches/u2w/s2_cfg.c patches/u2w/s2_gatt.c patches/u2w/s2_proto.c patches/u2w/test_s2_proto.c -o /tmp/test_s2_proto && /tmp/test_s2_proto
cc -std=gnu99 -Wall -Wextra -Werror -DHOST_TEST -DSW1_MODE \
    patches/u2w/csa2.c patches/u2w/s2_cfg.c patches/u2w/sw1_gatt.c patches/u2w/sw1_proto.c patches/u2w/test_sw1_proto.c -o /tmp/test_sw1_proto && /tmp/test_sw1_proto
cc -std=gnu99 -Wall -Wextra -Werror -DHOST_TEST patches/u2w/elite.c patches/u2w/test_elite.c -o /tmp/test_elite && /tmp/test_elite
for xbox in "-DELITE_SERIES" "-DELITE_SERIES -DELITE_MODERN"; do
  cc -std=gnu99 -Wall -Wextra -Werror -DHOST_TEST $xbox patches/u2w/elite.c patches/u2w/test_elite_xbox.c -o /tmp/test_elite_xbox && /tmp/test_elite_xbox
done
python3 patches/u2w/test_csa2.py
python3 patches/u2w/test_home_ring.py

# Regenerate dist/ (requires tc32-elf-gcc + local stock v1.10 image)
python3 patches/u2w/export_dist.py --base backups/u2w-stock-v1.10.image.bin --variant switch2 --out dist/u2w-v1.10-switch2.patch.json
python3 patches/u2w/export_dist.py --base backups/u2w-stock-v1.10.image.bin --variant switch1 --out dist/u2w-v1.10-switch1.patch.json
```

Keep Switch 2 GATT declaration UUID pointers word-aligned for stock ATT lookup.

## Credits & References

- [ClosetPie107/8bitdo-u2w-custom-firmware](https://github.com/ClosetPie107/8bitdo-u2w-custom-firmware) — upstream U2W firmware patches & flasher
- [padok/8bit-modkit](https://github.com/padok/8bit-modkit) — WebHID UI, Help modal, and animated controller SVG inspiration
- [craigmdennis/8bitdo-ultimate-toolkit](https://github.com/craigmdennis/8bitdo-ultimate-toolkit/blob/u2w-xbox-rumble/u2w_xbox/README.md) — Xbox Elite 2 (`045e:0b05`) BLE identity & rumble scaling
- [Mystfit/ESP32-BLE-CompositeHID](https://github.com/Mystfit/ESP32-BLE-CompositeHID) — Xbox Series X|S (`045e:0b13`) descriptor
- [ndeadly/switch2_controller_research](https://github.com/ndeadly/switch2_controller_research), [novakpetya/linux-switch2](https://github.com/novakpetya/linux-switch2), [espp Switch 2 Pro docs](https://esp-cpp.github.io/espp/ble/switch2_pro.html), [leonsnotes.ca](https://leonsnotes.ca/2026/04/04/reverse-engineering-the-switch-2-pro-controllers-bluetooth-protocol/) — Switch 2 BLE/USB protocol & motion codec
- [flyskywhy/tc32](https://github.com/flyskywhy/tc32), [telink-semi/tc_ble_single_sdk](https://github.com/telink-semi/tc_ble_single_sdk), [Telink Platform SDK Handbook](https://doc.telink-semi.cn/doc/en/software/res/sdk/driver/platform_sdk_handbook_en/) — TLSR8258 & TC32 toolchain
