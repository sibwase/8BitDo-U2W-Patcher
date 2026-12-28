# 8BitDo Ultimate 2 Patcher

Unofficial open-source firmware patcher, live USB tuning, and browser diagnostics for **8BitDo Ultimate 2** hardware (*Wireless* and *Bluetooth* are completely different platforms).

> [!WARNING]
> **Flash at your own risk.** The WebHID flasher supports **8BitDo Ultimate 2 Wireless (`PID 0x6012`, stock v1.10)** and its **2.4G dongle (`PID 0x6013`, stock v1.06)** ONLY. Do **not** flash onto *Ultimate 2 Bluetooth*, *Ultimate 2C*, or other versions. No proprietary 8BitDo firmware is hosted in this repository. All flashers verify hardware PID and bootloader hashes before erasing anything.

**[Launch WebHID Flasher & Diagnostics →](https://sibwase.github.io/8BitDo-Ultimate2-Patcher/)** *(Chrome, Edge, Brave, Opera)*

## Supported Hardware & Guides

| Hardware Target | Layout | What Gets Flashed | Tool | Guide |
| --- | --- | --- | --- | --- |
| **Ultimate 2 Wireless** (`PID 0x6012`, stock v1.10) | Xbox (A/B/X/Y) | Controller (Telink TLSR8258) | [Web Flasher](https://sibwase.github.io/8BitDo-Ultimate2-Patcher/) / `tools/flash.py` | [U2W_CONTROLLER.md](U2W_CONTROLLER.md) |
| **Ultimate 2 Wireless** (`PID 0x6013`, stock v1.06) | Xbox (A/B/X/Y) | 2.4G Dongle (Telink) | [Web Flasher](https://sibwase.github.io/8BitDo-Ultimate2-Patcher/) / `tools/u2w_dongle_flash.py` | [U2W_DONGLE.md](U2W_DONGLE.md) |
| **Ultimate 2 Bluetooth** (`PID 0x600f`, stock v2.01) | Switch (B/A/Y/X) | Controller (Yichip YC3121-L) | `tools/u2bt_ctrl_flash.py` | [U2BT_CONTROLLER.md](U2BT_CONTROLLER.md) |
| **Ultimate 2 Bluetooth** (`PID 0x6011`, stock v1.03) | Switch (B/A/Y/X) | 2.4G Dongle (JieLi BR22) | `tools/u2bt_flash.py` | [U2BT_DONGLE.md](U2BT_DONGLE.md) |

## Highlights

- **WebHID Flasher, Live Tuning & Diagnostics** — flash U2W controller and 2.4G dongle straight from a Chromium browser, tune **Home Ring brightness** and **Rumble strength** live over wired D-Input (`Hold B + USB`), and inspect inputs, stick circularity, IMU, and real-time polling rate (`Hz` / `ms`) with automatic WebHID fallback for `2.4G Nintendo` (`057e:2009`, `0x30` + `0x10` rumble) and wired `D-Input` (`2dc8:6012`, `0x01`).
- **Ultimate 2 Wireless Controller** ([U2W_CONTROLLER.md](U2W_CONTROLLER.md)) — native **Switch 2 Pro BLE** (or optional **Switch 1 Pro BLE**), **Xbox BLE** (`series` / `elite` / `elite-legacy`), full **12-bit Switch / 16-bit Xbox BLE sticks**, **4 universal BT slots**, **333 Hz IMU**, **2.4G RF pacing fix**, and **Home Ring PWM**.
- **Ultimate 2 Wireless 2.4G Dongle** ([U2W_DONGLE.md](U2W_DONGLE.md)) — raises Switch Pro USB `0x30` polling from **62.5 Hz** to **125 Hz** (`8.00 ms`), fixes Switch-mode stick center calibration, and supports optional **Combined RF** packets.
- **Ultimate 2 Bluetooth** ([U2BT_CONTROLLER.md](U2BT_CONTROLLER.md) · [U2BT_DONGLE.md](U2BT_DONGLE.md)) — Xbox One S / Elite 2 Bluetooth Classic modes on the controller and 34-byte D-Input gyro + runtime mode switching on the 2.4G dongle.

## Quick Start

1. Pick your exact device in the [Supported Hardware & Guides](#supported-hardware--guides) table above.
2. For **Ultimate 2 Wireless** controller or 2.4G dongle, open **[sibwase.github.io/8BitDo-Ultimate2-Patcher](https://sibwase.github.io/8BitDo-Ultimate2-Patcher/)** in Chrome, Edge, Brave, or Opera (or use the Python CLI tools listed in each guide).
3. For **Ultimate 2 Bluetooth** controller or 2.4G dongle, follow the CLI instructions in [U2BT_CONTROLLER.md](U2BT_CONTROLLER.md) or [U2BT_DONGLE.md](U2BT_DONGLE.md).

## Credits & References

<details>
<summary>Show credits &amp; upstream references</summary>

- [ClosetPie107/8bitdo-u2w-custom-firmware](https://github.com/ClosetPie107/8bitdo-u2w-custom-firmware) — upstream U2W firmware patches & flasher
- [padok/8bit-modkit](https://github.com/padok/8bit-modkit) — WebHID UI, Help modal, and animated controller SVG inspiration
- [craigmdennis/8bitdo-ultimate-toolkit](https://github.com/craigmdennis/8bitdo-ultimate-toolkit/blob/u2w-xbox-rumble/u2w_xbox/README.md) — Xbox Elite 2 (`045e:0b05`) BLE identity & rumble scaling
- [Mystfit/ESP32-BLE-CompositeHID](https://github.com/Mystfit/ESP32-BLE-CompositeHID) — Xbox Series X|S (`045e:0b13`) descriptor
- [ndeadly/switch2_controller_research](https://github.com/ndeadly/switch2_controller_research), [novakpetya/linux-switch2](https://github.com/novakpetya/linux-switch2), [espp Switch 2 Pro docs](https://esp-cpp.github.io/espp/ble/switch2_pro.html), [leonsnotes.ca](https://leonsnotes.ca/2026/04/04/reverse-engineering-the-switch-2-pro-controllers-bluetooth-protocol/) — Switch 2 BLE/USB protocol & motion codec
- [Crazyawk/8bitdo-ultimate2c-macos-rumble](https://github.com/Crazyawk/8bitdo-ultimate2c-macos-rumble), [ascendedent/8bitdo-Linux-Software](https://github.com/ascendedent/8bitdo-Linux-Software), [aeromodes/8cryptdo](https://github.com/aeromodes/8cryptdo), [fwupd](https://github.com/fwupd/fwupd/tree/main/plugins/ebitdo), [libsdl-org/SDL](https://github.com/libsdl-org/SDL) — bootloader framing, `.dat` crypto, IMU orientation
- [flyskywhy/tc32](https://github.com/flyskywhy/tc32), [telink-semi/tc_ble_single_sdk](https://github.com/telink-semi/tc_ble_single_sdk), [Telink Platform SDK Handbook](https://doc.telink-semi.cn/doc/en/software/res/sdk/driver/platform_sdk_handbook_en/) — TLSR8258 & TC32 toolchain

</details>

## License

MIT — see [LICENSE](LICENSE).
