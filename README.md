# 8BitDo U2W Patcher

Unofficial open-source firmware patcher, live USB tuning, and browser diagnostics for **8BitDo Ultimate 2 Wireless**.

> [!WARNING]
> **Flash at your own risk.** This patcher supports **8BitDo Ultimate 2 Wireless (`PID 0x6012`, stock v1.10)** and its **2.4G dongle (`PID 0x6013`, stock v1.06)** ONLY. Do **not** flash onto *Ultimate 2 Bluetooth*, *Ultimate 2C*, or other versions. No proprietary 8BitDo firmware is hosted in this repository. All flashers verify hardware PID and bootloader hashes before erasing anything.

**[Launch WebHID Flasher & Diagnostics →](https://sibwase.github.io/8BitDo-U2W-Patcher/)** *(Chrome, Edge, Brave, Opera)*

<table>
  <tr>
    <th align="center">Firmware</th>
    <th align="center">Tuning</th>
    <th align="center">Diagnostics</th>
  </tr>
  <tr>
    <td><a href="assets/firmware.jpg"><img src="assets/firmware.jpg" alt="Firmware tab" width="100%"></a></td>
    <td><a href="assets/tuning.jpg"><img src="assets/tuning.jpg" alt="Tuning tab" width="100%"></a></td>
    <td><a href="assets/diagnostics.jpg"><img src="assets/diagnostics.jpg" alt="Diagnostics tab" width="100%"></a></td>
  </tr>
</table>

## Supported Hardware & Guides

| Hardware Target | Layout | What Gets Flashed | Tool | Guide |
| --- | --- | --- | --- | --- |
| **Ultimate 2 Wireless** (`PID 0x6012`, stock v1.10) | Xbox (A/B/X/Y) | Controller (Telink TLSR8258) | [Web Flasher](https://sibwase.github.io/8BitDo-U2W-Patcher/) / `tools/flash.py` | [U2W_CONTROLLER.md](U2W_CONTROLLER.md) |
| **Ultimate 2 Wireless** (`PID 0x6013`, stock v1.06) | Xbox (A/B/X/Y) | 2.4G Dongle (Telink) | [Web Flasher](https://sibwase.github.io/8BitDo-U2W-Patcher/) / `tools/u2w_dongle_flash.py` | [U2W_DONGLE.md](U2W_DONGLE.md) |

## Highlights

- **WebHID Flasher, Live Tuning & Diagnostics** — flash U2W controller and 2.4G dongle straight from a Chromium browser, tune **Home Ring brightness** and **Rumble strength** live over wired D-Input (`Hold B + USB`), and inspect inputs, stick circularity, IMU, and real-time polling rate (`Hz` / `ms`) with automatic WebHID fallback for `2.4G Nintendo` (`057e:2009`, `0x30` + `0x10` rumble) and wired `D-Input` (`2dc8:6012`, `0x01`).
- **Ultimate 2 Wireless Controller** ([U2W_CONTROLLER.md](U2W_CONTROLLER.md)) — native **Switch 2 Pro BLE** (or optional **Switch 1 Pro BLE**), **Xbox BLE** (`series` / `elite` / `elite-legacy`), **single-packet BLE TX DLE** (`8×80 B blt_txfifo`, `0` extra RAM: `TX=68 B` on `switch1`, `TX=70 B` on `switch2`, `RX=27 B`), **connection-event report pacing** (both variants), **full 12-bit Switch / 16-bit Xbox BLE sticks**, **4 universal BT slots**, **tuned IMU polling** (`333 Hz` on `switch2`; `133.3 Hz` BLE & wired Switch 1 / `400 Hz` wired D-Input & Combined RF on `switch1`), **host-timed wired Switch USB**, **2.4G RF pacing fix**, and **Home Ring PWM**.
- **Ultimate 2 Wireless 2.4G Dongle** ([U2W_DONGLE.md](U2W_DONGLE.md)) — raises Switch Pro USB `0x30` polling from **62.5 Hz** to **125 Hz** (`8.00 ms`), fixes Switch-mode stick center calibration, and supports optional **Combined RF** packets.

## Quick Start

1. Pick your exact device in the [Supported Hardware & Guides](#supported-hardware--guides) table above.
2. Open **[sibwase.github.io/8BitDo-U2W-Patcher](https://sibwase.github.io/8BitDo-U2W-Patcher/)** in Chrome, Edge, Brave, or Opera (or use the Python CLI tools listed in each guide).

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
