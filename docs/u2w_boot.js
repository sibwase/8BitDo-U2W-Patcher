// SPDX-License-Identifier: MIT
// Pure-JS WebHID protocol and patch validation helpers for 8BitDo Ultimate 2 Wireless (v1.10).
// Exact port of tools/u2w_boot.py — contains no proprietary 8BitDo firmware bytes.

export const STOCK_DAT_SHA256 = "968edee528c23d56e2059288f90c109fa5135f060de5b403e72d0b6c50f5eb87";
export const STOCK_IMAGE_SHA256 = "43d8cd222586f8a118d867cb60b0711dee504aed1354d548958d0e985dac30e7";
export const BOOTLOADER_SHA256 = "faab5fff75e88556749d15980f84926592fc04329da2866e9af36919af529fa5";

export const VID = 0x2dc8;
export const BOOT_PID = 0x3208;
export const LOGICAL_PID = 0x6012;
export const VERSION = 110;

export const CLASS = 0x05;
export const CMD_WRITE = 0x0003;
export const CMD_ERASE = 0x0004;
export const CMD_READ = 0x0005;
export const CMD_IDENTIFY = 0x0008;

export const REPORT_SIZE = 64;
export const HEADER = 18;
export const READ_CHUNK = 46;
export const WRITE_CHUNK = 32;

export const APP_START = 0x5000;
export const IMAGE_SIZE = 0x23800;
export const APP_END = APP_START + IMAGE_SIZE;
export const SECTOR_SIZE = 0x1000;
// Flash after the app, up to our pairing records (0x2b000/0x2c000): erased in stock and not used by stock code.
// Holds the optional .cave_ext code/data.
export const ERASE_END = 0x2b000;
export const TAIL_SIZE = ERASE_END - APP_END;
export const OLD_TAIL = 0x800; // tail size of tools up to v1.3.0
export const METADATA_START = 0x31000;
export const METADATA_LEN = 0x34;
export const PENDING_UPDATE_MAGIC = 0xaeb14d6c;
export const WRAPPER_SIZE = 28;
export const FULL_FLASH_SIZE = 0x80000;

export const CAVE_FLASH_START = 0x0a040;
export const CAVE_FLASH_END = 0x0d000;

export const HOME_RING_HOOK_SECTIONS = new Set([
  ".hook_home_ring_blink_off",
  ".hook_home_ring_blink_on",
  ".hook_home_ring_solid_off",
  ".hook_home_ring_solid_on",
  ".hook_home_ring_init",
]);
export const HOME_RING_PWM_PERIOD = 10000;
export const HOME_RING_DEFAULT_DUTY_TICKS = 10000; // 100% (0x27102710)
export const HOME_RING_DEFAULT_WORD = ((HOME_RING_PWM_PERIOD << 16) | HOME_RING_DEFAULT_DUTY_TICKS) >>> 0;

export const STOCK_ADV_APPEAR_ADDR = 0x1b3fa; // 03 19 c4 03 inside stock BLE adv_data
export const STOCK_GAP_APPEAR_ADDR = 0x1b44c; // stock_gatt_table[5].pAttrValue (0x2A01, 00 00)
const APPEAR_GAMEPAD = [0xc4, 0x03];
const APPEAR_MOUSE = [0xc2, 0x03];
const SW1_VAL_APPEAR_SIG = [0xc4, 0x03, 0x00, 0x00, 0x11, 0x01, 0x00, 0x02];

function findBytesAt(buf, start, length, pattern) {
  const hits = [];
  for (let i = 0; i <= length - pattern.length; i++) {
    let ok = true;
    for (let j = 0; j < pattern.length; j++) {
      if (buf[start + i + j] !== pattern[j]) { ok = false; break; }
    }
    if (ok) hits.push(start + i);
  }
  return hits;
}

function applyApple133Hz(buf, caveRanges, sections) {
  const advOff = STOCK_ADV_APPEAR_ADDR - APP_START;
  if (buf[advOff - 2] !== 0x03 || buf[advOff - 1] !== 0x19 || buf[advOff] !== 0xc4 || buf[advOff + 1] !== 0x03) {
    throw new Error(`Unexpected stock adv appearance bytes at 0x${STOCK_ADV_APPEAR_ADDR.toString(16)}`);
  }
  buf.set(APPEAR_MOUSE, advOff);

  const gapOff = STOCK_GAP_APPEAR_ADDR - APP_START;
  if (buf[gapOff] !== 0x00 || buf[gapOff + 1] !== 0x00) {
    throw new Error(`Unexpected stock GAP appearance bytes at 0x${STOCK_GAP_APPEAR_ADDR.toString(16)}`);
  }
  buf.set(APPEAR_MOUSE, gapOff);

  const eliteSecs = sections.filter((s) => s.name === ".cave_elite");
  if (eliteSecs.length !== 1) throw new Error("apple133hz requires a single .cave_elite section");
  const eStart = Number(eliteSecs[0].flash_addr) - APP_START;
  const eLen = eliteSecs[0].data_hex.length >> 1;
  const eHits = findBytesAt(buf, eStart, eLen, [0x03, 0x19, ...APPEAR_GAMEPAD]);
  if (eHits.length !== 1) throw new Error(`Expected 1 elite_adv_data appearance in .cave_elite, found ${eHits.length}`);
  buf.set(APPEAR_MOUSE, eHits[0] + 2);

  for (const r of caveRanges) {
    if (r.name !== ".cave") continue;
    const cOff = r.start - APP_START;
    const adHits = findBytesAt(buf, cOff, r.length, [0x03, 0x19, ...APPEAR_GAMEPAD]);
    const valHits = findBytesAt(buf, cOff, r.length, SW1_VAL_APPEAR_SIG);
    if (adHits.length === 0 && valHits.length === 0) continue;
    if (adHits.length !== 1 || valHits.length !== 1) {
      throw new Error(`Expected 1 sw1_adv_data and 1 val_appear in .cave, found ${adHits.length} and ${valHits.length}`);
    }
    buf.set(APPEAR_MOUSE, adHits[0] + 2);
    buf.set(APPEAR_MOUSE, valHits[0]);
  }
}

export const PATCH_SECTIONS = [
  [".hook_rf_ring_head", 0x052ee, 4],
  [".hook_rf_stick_send", 0x05372, 4],
  [".hook_rf_ack", 0x05cae, 4],
  [".hook_rf_imu_tx", 0x0e4d6, 4],
  [".hook_rf_scan", 0x05794, 4],
  [".hook_peer_uart_init", 0x0d8ee, 4],
  [".hook_peer_uart_wd", 0x067e0, 4],
  [".hook_peer_uart_send", 0x10530, 4],
  [".hook_peer_uart_rx", 0x05992, 4],
  [".hook_scan_square", 0x0569e, 4],
  [".hook_rf_stick_tx", 0x056be, 4],
  [".hook_profile_leds", 0x057d4, 4],
  [".elite_stack_top", 0x050d4, 4],
  [".cave", CAVE_FLASH_START, CAVE_FLASH_END - CAVE_FLASH_START],
  [".hook_conn_pair_save", 0x0d482, 4],
  [".hook_conn_mtu", 0x0d48a, 4],
  [".hook_conn_param", 0x0d496, 4],
  [".hook_disconn", 0x0d4ea, 4],
  [".hook_bt_mac_init", 0x0d570, 4],
  [".hook_ble_init", 0x0d58e, 4],
  [".hook_gatt_init", 0x0d59a, 4],
  [".hook_smp_init", 0x0d5aa, 4],
  [".hook_adv_data", 0x0d5b2, 4],
  [".hook_scan_rsp", 0x0d5ba, 4],
  [".hook_bond_count", 0x0d5be, 4],
  [".hook_adv_enable", 0x0d632, 4],
  [".hook_batt_notify", 0x0d6d4, 4],
  [".hook_input_report", 0x0d6da, 4],
  [".hook_ble_app_loop", 0x0d74c, 4],
  [".hook_usb_init", 0x0d94a, 4],
  [".hook_usb_poll", 0x0d9a8, 4],
  [".hook_usb_vbus", 0x0d9c2, 4],
  [".hook_24g_init", 0x0d9ec, 4],
  [".hook_start_pairing", 0x0e174, 4],
  [".hook_batt_refresh", 0x0e1d0, 4],
  [".dinput_square", 0x0e2d8, 42],
  [".hook_elite_notify", 0x0e460, 4],
  [".imu_poll", 0x0e528, 168],
  [".hook_home_ring_blink_off", 0x0f54a, 12],
  [".hook_home_ring_blink_on", 0x0f566, 16],
  [".hook_home_ring_solid_off", 0x0f5ca, 4],
  [".hook_home_ring_solid_on", 0x0f5ea, 4],
  [".hook_home_ring_init", 0x0f71c, 10],
  [".hook_pair_mac_inc", 0x0fab0, 4],
  [".hook_usb_out", 0x13b0e, 4],
  [".hook_usb_cfg_desc", 0x13700, 4],
  [".hook_usb_dev_desc", 0x13714, 4],
  [".hook_usb_str_mfr", 0x1372c, 4],
  [".hook_usb_str_product", 0x13738, 4],
  [".hook_usb_hid_desc", 0x13786, 4],
  [".hook_usb_report_desc", 0x13796, 4],
  [".hook_usb_setup", 0x139f8, 4],
  [".hook_usb_setup_data", 0x13a32, 4],
  [".hook_usb_ep6_rx", 0x13b52, 4],
  [".hook_usb_ep6_vendor", 0x13b58, 4],
  [".hook_conn_interval", 0x15b5c, 4],
  [".hook_phy_update", 0x16d0c, 4],
  [".ble_conn_params", 0x1b558, 8],
  [".elite_name_ptr", 0x1b61c, 4],
  [".elite_pnp_ptr", 0x1b724, 4],
  [".elite_rumble_ptr", 0x1b8f0, 4],
  [".elite_map_len", 0x1b92c, 4],
  [".elite_map_ptr", 0x1b934, 4],
  [".wired_dinput_desc", 0x1bc8c, 145],
  [".wired_dinput_rate", 0x1be3d, 1],
  [".cave_elite", 0x1c75c, 0x300],
  [".cave_tail", 0x286b0, 0x150],
  [".cave_ext", APP_END, TAIL_SIZE],
];

export const PATCH_SECTION_MAP = new Map([
  ...PATCH_SECTIONS.map(([name, addr, maxLen]) => [name, { addr, maxLen }]),
  // Sections of older patches, now part of .imu_poll.
  [".hook_rf_imu_poll", { addr: 0x0e58c, maxLen: 4 }],
  [".imu_poll_interval", { addr: 0x0e5bc, maxLen: 4 }],
]);

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(bytes, start = 0, end = bytes.length) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function crc16Modbus(bytes, start = 0, end = bytes.length) {
  let crc = 0xffff;
  for (let i = start; i < end; i++) {
    crc ^= bytes[i];
    for (let k = 0; k < 8; k++) {
      crc = (crc & 1) ? ((crc >>> 1) ^ 0xa001) : (crc >>> 1);
    }
  }
  return crc & 0xffff;
}

export function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex) {
  if (typeof hex !== "string" || hex.length % 2 !== 0) {
    throw new Error("Invalid hex string");
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const v = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(v)) {
      throw new Error(`Invalid hex byte at offset ${i * 2}`);
    }
    out[i] = v;
  }
  return out;
}

export function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function isAllBytes(bytes, value) {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== value) return false;
  }
  return true;
}

export function readU16LE(bytes, off) {
  return (bytes[off] | (bytes[off + 1] << 8)) >>> 0;
}

export function readU32LE(bytes, off) {
  return (
    bytes[off] |
    (bytes[off + 1] << 8) |
    (bytes[off + 2] << 16) |
    (bytes[off + 3] << 24)
  ) >>> 0;
}

export function writeU16LE(bytes, off, val) {
  bytes[off] = val & 0xff;
  bytes[off + 1] = (val >>> 8) & 0xff;
}

export function writeU32LE(bytes, off, val) {
  bytes[off] = val & 0xff;
  bytes[off + 1] = (val >>> 8) & 0xff;
  bytes[off + 2] = (val >>> 16) & 0xff;
  bytes[off + 3] = (val >>> 24) & 0xff;
}

export async function sha256Hex(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return bytesToHex(new Uint8Array(digest));
}

export async function loadStockImage(rawBytes) {
  const data = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  let image;
  if (data.length === WRAPPER_SIZE + IMAGE_SIZE) {
    const datSha = await sha256Hex(data);
    if (datSha !== STOCK_DAT_SHA256) {
      throw new Error(".dat does not match pinned U2W v1.10 SHA-256");
    }
    if (
      readU32LE(data, 0) !== VERSION ||
      readU32LE(data, 4) !== APP_START ||
      readU32LE(data, 8) !== IMAGE_SIZE ||
      readU32LE(data, 12) !== LOGICAL_PID
    ) {
      throw new Error(".dat header does not match U2W v1.10 layout");
    }
    image = data.slice(WRAPPER_SIZE);
  } else if (data.length === FULL_FLASH_SIZE) {
    const bootSha = await sha256Hex(data.subarray(0, APP_START));
    if (bootSha !== BOOTLOADER_SHA256) {
      throw new Error("512 KiB dump bootloader does not match U2W v1.10");
    }
    image = data.slice(APP_START, APP_START + IMAGE_SIZE);
  } else if (data.length === IMAGE_SIZE) {
    image = new Uint8Array(data);
  } else {
    throw new Error(
      `Expected ${IMAGE_SIZE} bytes (raw app), ${WRAPPER_SIZE + IMAGE_SIZE} bytes (.dat), or ${FULL_FLASH_SIZE} bytes (512 KiB dump), got ${data.length}`
    );
  }
  const imgSha = await sha256Hex(image);
  if (imgSha !== STOCK_IMAGE_SHA256) {
    throw new Error("App image SHA-256 does not match stock U2W v1.10");
  }
  return image;
}

export function validateAndFixImage(candidate, stock, { fixSums = false } = {}) {
  const out = new Uint8Array(candidate);
  if (out.length !== IMAGE_SIZE) {
    throw new Error(`Image size 0x${out.length.toString(16)} != 0x${IMAGE_SIZE.toString(16)}`);
  }
  if (
    out[0x08] !== 0x4b ||
    out[0x09] !== 0x4e ||
    out[0x0a] !== 0x4c ||
    out[0x0b] !== 0x54
  ) {
    throw new Error("Missing KNLT magic at +0x08");
  }
  const ver = readU16LE(out, 0x02);
  if (ver === 0 || ver === 0xffff) {
    throw new Error(`Invalid version word 0x${ver.toString(16).padStart(4, "0")} at +0x02`);
  }
  const loadSize = readU16LE(out, 0x0c) * 16;
  if (loadSize > 0x7200) {
    throw new Error(`Load size 0x${loadSize.toString(16)} exceeds 0x7200`);
  }
  const pid = readU16LE(out, 0x1c);
  if (pid !== LOGICAL_PID) {
    throw new Error(`PID 0x${pid.toString(16).padStart(4, "0")} at +0x1c != 0x${LOGICAL_PID.toString(16)}`);
  }
  if (out[0x1e] !== stock[0x1e]) {
    throw new Error("Sum-enable flag at +0x1e must remain unchanged");
  }
  const n = readU32LE(out, 0x18);
  const stockN = readU32LE(stock, 0x18);
  if (n !== stockN) {
    throw new Error(`Code length N=0x${n.toString(16)} differs from stock 0x${stockN.toString(16)}`);
  }
  const d = n + 4;
  const m = readU32LE(stock, n + 0x18);
  if (!bytesEqual(out.subarray(d, d + m + 4), stock.subarray(d, d + m + 4))) {
    throw new Error("RISC-V peer image / data sum differs from stock (refusing)");
  }

  // Match Python's `zlib.crc32(data) ^ 0xffffffff`
  const calcCrc = (crc32(out, 0, n - 4) ^ 0xffffffff) >>> 0;
  let calcSum = 0;
  for (let i = 0; i < n - 4; i++) {
    calcSum = (calcSum + out[i]) >>> 0;
  }
  const storedCrc = readU32LE(out, n - 4);
  const storedSum = readU32LE(out, n);

  if (fixSums) {
    writeU32LE(out, n - 4, calcCrc);
    writeU32LE(out, n, calcSum);
  } else {
    if (storedCrc !== calcCrc) {
      throw new Error(
        `CRC-32 mismatch at +0x${(n - 4).toString(16)}: stored 0x${storedCrc.toString(16)} != 0x${calcCrc.toString(16)}`
      );
    }
    if (storedSum !== calcSum) {
      throw new Error(
        `Code sum mismatch at +0x${n.toString(16)}: stored 0x${storedSum.toString(16)} != 0x${calcSum.toString(16)}`
      );
    }
  }
  return out;
}

export function validateUpdateMetadata(meta, start = METADATA_START) {
  if (meta.length !== METADATA_LEN) {
    throw new Error(`Update metadata length ${meta.length} != ${METADATA_LEN}`);
  }
  if (isAllBytes(meta, 0xff)) {
    return; // Factory-erased metadata: no staged update.
  }
  const storedCrc = readU16LE(meta, 0x30);
  const calcCrc = crc16Modbus(meta, 0, 0x30);
  if (storedCrc !== calcCrc) {
    throw new Error(
      `Update metadata CRC-16 mismatch (0x${storedCrc.toString(16)} != 0x${calcCrc.toString(16)})`
    );
  }
  const pending = readU32LE(meta, 0x18);
  if (pending === PENDING_UPDATE_MAGIC) {
    const end = start + METADATA_LEN;
    throw new Error(
      `A staged firmware update is pending in [0x${start.toString(16)}, 0x${end.toString(16)}) and would overwrite the app on reboot. Boot normally once to let it complete first.`
    );
  }
  if (pending !== 0) {
    throw new Error(`Unexpected non-idle update metadata pending flag 0x${pending.toString(16)}`);
  }
}

export function parseHomeRingOption(value) {
  const raw = String(value).trim();
  if (raw.toLowerCase() === "stock") {
    return { mode: "stock", ticks: null, label: "stock" };
  }
  const pctStr = raw.endsWith("%") ? raw.slice(0, -1).trim() : raw;
  if (!pctStr) {
    throw new Error(`Invalid --home-ring value "${value}"; expected 0..100 or "stock"`);
  }
  const pct = Number(pctStr);
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
    throw new Error(`Home Ring percentage ${pctStr} must be between 0 and 100`);
  }
  const ticks = Math.max(0, Math.min(HOME_RING_PWM_PERIOD, Math.round((pct * HOME_RING_PWM_PERIOD) / 100)));
  const actualPct = Number(((ticks * 100) / HOME_RING_PWM_PERIOD).toFixed(2));
  return { mode: "pwm", ticks, label: `${actualPct}%` };
}

function applySections(stock, sections, skipNames = new Set()) {
  const buf = new Uint8Array(stock);
  let tail = new Uint8Array(0);
  const seen = new Set();
  const placed = [];
  const caveRanges = [];

  for (const sec of sections) {
    const name = sec.name;
    const spec = PATCH_SECTION_MAP.get(name);
    if (!spec) throw new Error(`Unexpected patch section "${name}"`);
    if (seen.has(name)) throw new Error(`Duplicate patch section "${name}"`);
    seen.add(name);

    const flashAddr = Number(sec.flash_addr);
    if (flashAddr !== spec.addr) {
      throw new Error(`Section ${name} address 0x${flashAddr.toString(16)} != expected 0x${spec.addr.toString(16)}`);
    }
    const blob = hexToBytes(sec.data_hex);
    if (blob.length === 0 || blob.length > spec.maxLen) {
      throw new Error(`Section ${name} size ${blob.length} outside 1..${spec.maxLen}`);
    }
    if (skipNames.has(name)) continue;

    if (name === ".cave_ext") {
      tail = new Uint8Array(blob);
      caveRanges.push({ name, start: flashAddr, length: blob.length });
      continue;
    }

    const imgOff = flashAddr - APP_START;
    const imgEnd = imgOff + blob.length;
    if (imgOff < 0 || imgEnd > IMAGE_SIZE) {
      throw new Error(`Section ${name} out of bounds at 0x${flashAddr.toString(16)}`);
    }
    for (const prev of placed) {
      if (imgOff < prev.end && prev.start < imgEnd) {
        throw new Error(`Section ${name} overlaps ${prev.name}`);
      }
    }
    placed.push({ start: imgOff, end: imgEnd, name });

    if (name === ".cave" || name === ".cave_elite" || name === ".cave_tail") {
      if (!isAllBytes(buf.subarray(imgOff, imgEnd), 0)) {
        throw new Error(`Cave at 0x${flashAddr.toString(16)} is not all zeros in stock`);
      }
    }
    buf.set(blob, imgOff);
    if (name === ".cave") {
      caveRanges.push({ name, start: flashAddr, length: blob.length });
    }
  }
  return { buf, tail, caveRanges };
}

function findHomeRingDutyAddr(doc, buf, tail, caveRanges) {
  const needle = new Uint8Array(4);
  writeU32LE(needle, 0, HOME_RING_DEFAULT_WORD);

  if (doc.home_ring_duty_addr !== undefined && doc.home_ring_duty_addr !== null) {
    const addr = Number(doc.home_ring_duty_addr);
    if (addr % 4 !== 0) {
      throw new Error(`home_ring_duty_addr 0x${addr.toString(16)} is not 4-byte aligned`);
    }
    for (const r of caveRanges) {
      if (r.start <= addr && addr + 4 <= r.start + r.length) {
        const region = r.name === ".cave_ext" ? tail : buf;
        const off = addr - (r.name === ".cave_ext" ? APP_END : APP_START);
        if (!bytesEqual(region.subarray(off, off + 4), needle)) {
          throw new Error(`Unexpected word at home_ring_duty_addr 0x${addr.toString(16)}`);
        }
        return { secName: r.name, addr };
      }
    }
    throw new Error(`home_ring_duty_addr 0x${addr.toString(16)} outside .cave/.cave_ext`);
  }

  const matches = [];
  for (const r of caveRanges) {
    const region = r.name === ".cave_ext" ? tail : buf;
    const base = r.name === ".cave_ext" ? APP_END : APP_START;
    const secOff = r.start - base;
    for (let rel = 0; rel <= r.length - 4; rel += 4) {
      if (bytesEqual(region.subarray(secOff + rel, secOff + rel + 4), needle)) {
        matches.push({ secName: r.name, addr: r.start + rel });
      }
    }
  }
  if (matches.length !== 1) {
    throw new Error(
      `Expected 1 Home Ring duty word (0x${HOME_RING_DEFAULT_WORD.toString(16)}) in .cave/.cave_ext, found ${matches.length}`
    );
  }
  return matches[0];
}

export async function applyPatchObject(stock, doc, options = null, homeRing = null, apple133hz = false) {
  if (doc.format !== "u2w-telink-patch-v1") {
    throw new Error(`Unsupported patch format: ${String(doc.format)}`);
  }
  const stockSha = await sha256Hex(stock);
  if (doc.base_image_sha256 !== stockSha) {
    throw new Error("Stock image SHA-256 does not match patch base_image_sha256");
  }
  let expected = doc.patched_image_sha256;
  let expectedTail = doc.patched_tail_sha256 ?? null;

  if (!Array.isArray(doc.sections) || doc.sections.length === 0) {
    throw new Error("Patch file has no sections");
  }
  const declared = doc.options || {};
  const requested = options || {};
  for (const name of Object.keys(requested)) {
    if (!(name in declared)) {
      throw new Error(`Patch file has no option "${name}"`);
    }
  }
  const sections = [...doc.sections];
  for (const [name, opt] of Object.entries(declared)) {
    const choice = requested[name] ?? opt.default;
    const choices = opt.choices || {};
    if (!(choice in choices)) {
      throw new Error(`Option ${name}: unknown choice "${choice}"`);
    }
    sections.push(...choices[choice].sections);
    expected = choices[choice].patched_image_sha256;
    if ("patched_tail_sha256" in choices[choice]) {
      expectedTail = choices[choice].patched_tail_sha256;
    }
  }
  if (typeof expected !== "string" || expected.length !== 64) {
    throw new Error("Patch file is missing a valid 64-char patched_image_sha256");
  }

  const { buf, tail, caveRanges } = applySections(stock, sections);
  const patched = validateAndFixImage(buf, stock, { fixSums: true });
  const gotSha = await sha256Hex(patched);
  if (gotSha !== expected) {
    throw new Error(`Patched image SHA-256 ${gotSha} != expected ${expected}`);
  }
  if (tail.length > 0 || expectedTail !== null) {
    if (typeof expectedTail !== "string" || expectedTail.length !== 64) {
      throw new Error("Patch file with .cave_ext is missing a valid 64-char patched_tail_sha256");
    }
    if (tail.length === 0) {
      throw new Error("Patch file declares patched_tail_sha256 without a .cave_ext section");
    }
    const tailSha = await sha256Hex(tail);
    if (tailSha !== expectedTail) {
      throw new Error(`Patched tail SHA-256 ${tailSha} != expected ${expectedTail}`);
    }
  }

  if ((homeRing === null || homeRing === undefined) && !apple133hz) {
    return { image: patched, tail };
  }

  let skipNames = new Set();
  let hr = { mode: "pwm", ticks: HOME_RING_DEFAULT_DUTY_TICKS };
  if (homeRing !== null && homeRing !== undefined) {
    hr = parseHomeRingOption(homeRing);
    const secNames = new Set(sections.map((s) => s.name));
    for (const req of HOME_RING_HOOK_SECTIONS) {
      if (!secNames.has(req)) {
        throw new Error("Patch file does not include Home Ring PWM hooks");
      }
    }
    if (hr.mode === "stock") {
      skipNames = HOME_RING_HOOK_SECTIONS;
    }
  }

  const res = applySections(stock, sections, skipNames);
  if (apple133hz) {
    applyApple133Hz(res.buf, res.caveRanges, sections);
  }
  if (hr.mode === "pwm" && hr.ticks !== HOME_RING_DEFAULT_DUTY_TICKS) {
    const loc = findHomeRingDutyAddr(doc, res.buf, res.tail, res.caveRanges);
    const newWord = new Uint8Array(4);
    writeU32LE(newWord, 0, ((HOME_RING_PWM_PERIOD << 16) | hr.ticks) >>> 0);
    if (loc.secName === ".cave_ext") {
      res.tail.set(newWord, loc.addr - APP_END);
    } else {
      res.buf.set(newWord, loc.addr - APP_START);
    }
  }
  return {
    image: validateAndFixImage(res.buf, stock, { fixSums: true }),
    tail: res.tail,
  };
}

/**
 * Inspect an installed [0x5000, 0x2b000) flash dump against the published dist patch JSONs
 * (switch1, switch2, unified) to detect the flashed variant, Xbox BLE profile, and Home Ring default.
 * Zero proprietary bytes are needed; optional `stock` verifies exact "Stock GPIO" hook bytes.
 */
export function detectInstalledConfig(appAndTail, distDocs, stock = null) {
  const app = appAndTail.subarray(0, IMAGE_SIZE);
  const tail = appAndTail.subarray(IMAGE_SIZE);
  const readRegion = (addr, len) => {
    if (addr >= APP_END) {
      const off = addr - APP_END;
      return off + len <= tail.length ? tail.subarray(off, off + len) : null;
    }
    const off = addr - APP_START;
    return off >= 0 && off + len <= app.length ? app.subarray(off, off + len) : null;
  };
  const readDuty = (addr) => {
    const word = readRegion(addr, 4);
    if (!word) return null;
    const raw = readU32LE(word, 0);
    const period = raw >>> 16;
    const ticks = raw & 0xffff;
    if (period !== HOME_RING_PWM_PERIOD || ticks > HOME_RING_PWM_PERIOD) return null;
    const pct = Number(((ticks * 100) / HOME_RING_PWM_PERIOD).toFixed(2));
    return { mode: "pwm", ticks, pct, label: `${pct}%` };
  };
  const checkSections = (doc, choiceSections, dutyAddr) => {
    const allSecs = [...doc.sections, ...choiceSections];
    const hasHookPatch = allSecs.some((s) => HOME_RING_HOOK_SECTIONS.has(s.name));
    let hooksPatched = 0;
    let hooksStock = 0;
    let hooksTotal = 0;
    let extLen = 0;
    let apple133hz = false;
    let sw1Apple133 = null;

    for (const sec of allSecs) {
      const expected = hexToBytes(sec.data_hex);
      const actual = readRegion(Number(sec.flash_addr), expected.length);
      if (!actual) return null;
      if (sec.name === ".cave_ext") extLen = expected.length;

      if (HOME_RING_HOOK_SECTIONS.has(sec.name)) {
        hooksTotal++;
        if (bytesEqual(actual, expected)) {
          hooksPatched++;
        } else if (stock) {
          const stkOff = Number(sec.flash_addr) - APP_START;
          if (bytesEqual(actual, stock.subarray(stkOff, stkOff + expected.length))) {
            hooksStock++;
          } else {
            return null;
          }
        } else {
          // Without stock image we can still recognize non-patched hooks conservatively later.
          hooksStock++;
        }
        continue;
      }

      if (sec.name === ".cave_elite") {
        const eliteOff = Number(sec.flash_addr);
        const adHit = findBytesAt(expected, 0, expected.length, [0x03, 0x19, ...APPEAR_GAMEPAD]);
        if (adHit.length === 1) {
          const p = adHit[0] + 2;
          const isMouse = actual[p] === 0xc2 && actual[p + 1] === 0x03;
          const isPad = actual[p] === 0xc4 && actual[p + 1] === 0x03;
          if (!isMouse && !isPad) return null;
          if (!bytesEqual(actual.subarray(0, p), expected.subarray(0, p))) return null;
          if (!bytesEqual(actual.subarray(p + 2), expected.subarray(p + 2))) return null;
          apple133hz = isMouse;
          void eliteOff;
          continue;
        }
      }

      if ((dutyAddr !== null || sec.name === ".cave") && (sec.name === ".cave" || sec.name === ".cave_ext")) {
        const base = Number(sec.flash_addr);
        const skipRel = [];
        if (dutyAddr !== null && base <= dutyAddr && dutyAddr + 4 <= base + expected.length) {
          skipRel.push([dutyAddr - base, 4]);
        }
        if (sec.name === ".cave") {
          const adHit = findBytesAt(expected, 0, expected.length, [0x03, 0x19, ...APPEAR_GAMEPAD]);
          const valHit = findBytesAt(expected, 0, expected.length, SW1_VAL_APPEAR_SIG);
          if (adHit.length === 1 && valHit.length === 1) {
            const pAd = adHit[0] + 2;
            const pVal = valHit[0];
            const adMouse = actual[pAd] === 0xc2 && actual[pAd + 1] === 0x03;
            const valMouse = actual[pVal] === 0xc2 && actual[pVal + 1] === 0x03;
            const adPad = actual[pAd] === 0xc4 && actual[pAd + 1] === 0x03;
            const valPad = actual[pVal] === 0xc4 && actual[pVal + 1] === 0x03;
            if (adMouse && valMouse) sw1Apple133 = true;
            else if (adPad && valPad) sw1Apple133 = false;
            else return null;
            skipRel.push([pAd, 2], [pVal, 2]);
          }
        }
        if (skipRel.length > 0) {
          let ok = true;
          for (let i = 0; i < expected.length; i++) {
            if (skipRel.some(([s, l]) => i >= s && i < s + l)) continue;
            if (actual[i] !== expected[i]) { ok = false; break; }
          }
          if (!ok) return null;
          continue;
        }
      }

      if (!bytesEqual(actual, expected)) return null;
    }

    if (extLen > 0) {
      if (!isAllBytes(tail.subarray(extLen), 0xff)) return null;
    } else if (!isAllBytes(tail, 0xff)) {
      return null;
    }

    if (sw1Apple133 !== null && sw1Apple133 !== apple133hz) return null;
    const stockAdv = readRegion(STOCK_ADV_APPEAR_ADDR, 2);
    const stockGap = readRegion(STOCK_GAP_APPEAR_ADDR, 2);
    if (stockAdv && stockGap) {
      const stockMouse = stockAdv[0] === 0xc2 && stockAdv[1] === 0x03 && stockGap[0] === 0xc2 && stockGap[1] === 0x03;
      const stockPad = stockAdv[0] === 0xc4 && stockAdv[1] === 0x03 && stockGap[0] === 0x00 && stockGap[1] === 0x00;
      if (apple133hz && !stockMouse) return null;
      if (!apple133hz && !stockPad) return null;
    }

    if (!hasHookPatch) {
      return { homeRingMode: "stock", homeRingPct: null, homeRingLabel: "Stock GPIO", apple133hz };
    }
    if (hooksPatched === hooksTotal) {
      const duty = dutyAddr !== null ? readDuty(dutyAddr) : null;
      if (!duty) return null;
      return { homeRingMode: "pwm", homeRingPct: duty.pct, homeRingLabel: `${duty.label} PWM`, apple133hz };
    }
    if (hooksStock === hooksTotal) {
      return {
        homeRingMode: "stock",
        homeRingPct: null,
        homeRingLabel: stock ? "Stock GPIO" : "Stock GPIO (likely)",
        unverifiedStockHooks: !stock,
        apple133hz,
      };
    }
    return null;
  };

  for (const [variant, doc] of Object.entries(distDocs)) {
    if (!doc) continue;
    let dutyAddr = null;
    try {
      const { buf, tail: simTail, caveRanges } = applySections(
        new Uint8Array(IMAGE_SIZE),
        doc.sections
      );
      dutyAddr = findHomeRingDutyAddr(doc, buf, simTail, caveRanges).addr;
    } catch {
      dutyAddr = null;
    }
    const choices = doc.options?.xbox?.choices || {};
    for (const [xbox, ch] of Object.entries(choices)) {
      const matched = checkSections(doc, ch.sections || [], dutyAddr);
      if (matched) {
        const { unverifiedStockHooks, ...rest } = matched;
        return { kind: unverifiedStockHooks ? "older" : "exact", variant, xbox, ...rest };
      }
    }
  }

  // Fallback for older custom builds whose .cave/.cave_ext differs from latest dist.
  const matchSection = (doc, name) => {
    const sec = doc?.sections?.find((s) => s.name === name);
    if (!sec) return false;
    const exp = hexToBytes(sec.data_hex);
    const act = readRegion(Number(sec.flash_addr), exp.length);
    return Boolean(act && bytesEqual(act, exp));
  };
  let variant = null;
  // unified sets both .cave_tail and USB string descriptor hooks; switch2 alone sets .cave_tail.
  if (!isAllBytes(app.subarray(0x286b0 - APP_START, 0x28800 - APP_START), 0)) {
    variant = (
      matchSection(distDocs.unified, ".hook_usb_str_mfr") ||
      matchSection(distDocs.unified, ".hook_usb_str_product")
    )
      ? "unified"
      : "switch2";
  } else if (
    matchSection(distDocs.switch1, ".hook_usb_str_mfr") ||
    matchSection(distDocs.switch1, ".hook_usb_str_product") ||
    matchSection(distDocs.switch1, ".hook_rf_ack") ||
    matchSection(distDocs.switch1, ".hook_peer_uart_init") ||
    readRegion(0x1be3d, 1)?.[0] === 0x01
  ) {
    variant = "switch1";
  } else if (
    matchSection(distDocs.switch2, ".hook_usb_setup") ||
    matchSection(distDocs.switch2, ".hook_usb_ep6_rx") ||
    matchSection(distDocs.switch2, ".hook_usb_ep6_vendor") ||
    matchSection(distDocs.switch2, ".hook_usb_setup_data")
  ) {
    variant = "switch2";
  } else if (stock) {
    const mfr = readRegion(0x1372c, 4);
    const setup = readRegion(0x139f8, 4);
    if (mfr && !bytesEqual(mfr, stock.subarray(0x1372c - APP_START, 0x1372c - APP_START + 4))) {
      variant = "switch1";
    } else if (setup && !bytesEqual(setup, stock.subarray(0x139f8 - APP_START, 0x139f8 - APP_START + 4))) {
      variant = "switch2";
    }
  }
  if (!variant && !isAllBytes(tail, 0xff)) {
    variant = "switch2";
  }

  let xbox = null;
  const guessDoc = variant ? distDocs[variant] : (distDocs.unified || distDocs.switch2 || distDocs.switch1);
  if (guessDoc?.options?.xbox?.choices) {
    for (const [choiceName, ch] of Object.entries(guessDoc.options.xbox.choices)) {
      const caveElite = (ch.sections || []).find((s) => s.name === ".cave_elite");
      if (!caveElite) continue;
      const exp = hexToBytes(caveElite.data_hex);
      const act = readRegion(Number(caveElite.flash_addr), exp.length);
      if (act && bytesEqual(act, exp)) {
        xbox = choiceName;
        break;
      }
    }
  }
  // Stable fallback across builds: .elite_map_len at 0x1b92c (198=series, 219=elite, 113=elite-legacy).
  if (!xbox) {
    const mapLenByte = readRegion(0x1b92c, 1);
    if (mapLenByte) {
      const m = mapLenByte[0];
      if (m === 198) xbox = "series";
      else if (m === 219) xbox = "elite";
      else if (m === 113) xbox = "elite-legacy";
    }
  }

  // Locate Home Ring duty word via adjacent [home_ring_duty_on, home_ring_duty_zero] literal pair.
  const scanHomeRingPair = (bytes) => {
    const hits = [];
    for (let i = 0; i + 8 <= bytes.length; i += 4) {
      const w0 = readU32LE(bytes, i);
      const w1 = readU32LE(bytes, i + 4);
      if ((w0 >>> 16) === HOME_RING_PWM_PERIOD && (w0 & 0xffff) <= HOME_RING_PWM_PERIOD &&
          w1 === ((HOME_RING_PWM_PERIOD << 16) >>> 0)) {
        hits.push(w0 & 0xffff);
      }
    }
    return hits.length === 1 ? hits[0] : null;
  };

  let homeRingMode = "unknown";
  let homeRingPct = null;
  let homeRingLabel = "Unknown (older build)";
  if (variant && distDocs[variant]) {
    const hookSecs = (distDocs[variant].sections || []).filter((s) => HOME_RING_HOOK_SECTIONS.has(s.name));
    const initHook = hookSecs.find((s) => s.name === ".hook_home_ring_init");
    const initBytes = initHook ? readRegion(Number(initHook.flash_addr), 2) : null;
    // Stock v1.10 halfword at 0x0f71c (.hook_home_ring_init) is 0xa210.
    const hasPatchedInit = initBytes && readU16LE(initBytes, 0) !== 0xa210;
    if (hasPatchedInit) {
      const cave = readRegion(0x0a040, 12224);
      const regions = (variant === "switch2" || variant === "unified") ? [tail, cave] : [cave, tail];
      let ticks = null;
      for (const r of regions) {
        if (!r) continue;
        ticks = scanHomeRingPair(r);
        if (ticks !== null) break;
      }
      if (ticks !== null) {
        const pct = Number(((ticks * 100) / HOME_RING_PWM_PERIOD).toFixed(2));
        homeRingMode = "pwm";
        homeRingPct = pct;
        homeRingLabel = `${pct}% PWM`;
      }
    } else if (initBytes && readU16LE(initBytes, 0) === 0xa210) {
      homeRingMode = "stock";
      homeRingLabel = "Stock GPIO";
    }
  }

  const stockAdv = readRegion(STOCK_ADV_APPEAR_ADDR, 2);
  const stockGap = readRegion(STOCK_GAP_APPEAR_ADDR, 2);
  const apple133hz = Boolean(
    stockAdv && stockAdv[0] === 0xc2 && stockAdv[1] === 0x03 &&
    stockGap && stockGap[0] === 0xc2 && stockGap[1] === 0x03
  );
  return { kind: "older", variant, xbox, homeRingMode, homeRingPct, homeRingLabel, apple133hz };
}

export class DeviceStatusError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "DeviceStatusError";
    this.status = status;
  }
}

export function expectedSectorBytes(image, addr, tail = new Uint8Array(0)) {
  if (tail.length > TAIL_SIZE) {
    throw new Error(`Tail size ${tail.length} > ${TAIL_SIZE}`);
  }
  const off = addr - APP_START;
  if (off < 0 || addr % SECTOR_SIZE !== 0) {
    throw new Error(`Invalid sector address 0x${addr.toString(16)}`);
  }
  const combinedLen = image.length + tail.length;
  const progLen = Math.min(SECTOR_SIZE, Math.max(0, combinedLen - off));
  const out = new Uint8Array(SECTOR_SIZE);
  out.fill(0xff);
  for (let i = 0; i < progLen; i++) {
    const idx = off + i;
    out[i] = idx < image.length ? image[idx] : tail[idx - image.length];
  }
  return out;
}

export function buildBootPacket(cmd, { addr = 0, length = 0, totalLen = null, payload = new Uint8Array(0) } = {}) {
  if (cmd !== CMD_IDENTIFY && cmd !== CMD_READ && cmd !== CMD_ERASE && cmd !== CMD_WRITE) {
    throw new Error(`Unsupported command: 0x${cmd.toString(16)}`);
  }
  if (payload.length > READ_CHUNK) {
    throw new Error(`Payload too long: ${payload.length}`);
  }
  const total = totalLen === null ? length : totalLen;
  const crc = payload.length > 0 ? crc16Modbus(payload) : 0;

  // WebHID sendReport(0, data) sends a 64-byte payload without leading report ID 0x00.
  const pkt = new Uint8Array(REPORT_SIZE);
  pkt[0] = CLASS;
  writeU16LE(pkt, 1, cmd);
  writeU16LE(pkt, 3, 0);
  writeU16LE(pkt, 5, length);
  writeU16LE(pkt, 7, crc);
  writeU32LE(pkt, 9, total);
  writeU32LE(pkt, 13, addr);
  pkt.set(payload, 17);
  return pkt;
}

export function parseBootReply(reply, echo, { addr = 0, length = 0 } = {}) {
  const size = echo === CMD_IDENTIFY ? 2 : echo === CMD_READ ? length : 0;
  // WebHID inputreport DataView strips report ID byte 0, so header starts at 0 (length 17).
  const offset = reply.length >= HEADER && reply[0] === 0x00 ? 1 : 0;
  const hdrEnd = offset + HEADER - 1;
  const end = hdrEnd + size;
  if (reply.length < end) {
    throw new Error(`Short reply (${reply.length} bytes, need ${end})`);
  }
  if (reply[offset] !== CLASS) {
    throw new Error(`Unexpected reply class 0x${reply[offset].toString(16)}`);
  }
  const status = readU16LE(reply, offset + 1);
  const got = readU16LE(reply, offset + 3);
  if (got !== echo) {
    throw new Error(`Reply echoed 0x${got.toString(16)}, expected 0x${echo.toString(16)}`);
  }
  if (status !== 0) {
    throw new DeviceStatusError(
      `Device status 0x${status.toString(16).padStart(4, "0")} for cmd 0x${echo.toString(16)}`,
      status
    );
  }
  if (echo === CMD_READ) {
    const gotAddr = readU32LE(reply, offset + 13);
    const gotLen = readU16LE(reply, offset + 5);
    if (gotAddr !== addr || gotLen !== length) {
      throw new Error(
        `Read reply for 0x${gotAddr.toString(16)}+${gotLen}, expected 0x${addr.toString(16)}+${length}`
      );
    }
  }
  return reply.slice(hdrEnd, end);
}

export class BootPadWebHID {
  constructor(device, { timeoutMs = 2000, retries = 3, minAddr = APP_START, maxEnd = ERASE_END } = {}) {
    this.device = device;
    this.timeoutMs = timeoutMs;
    this.retries = retries;
    this.minAddr = minAddr;
    this.maxEnd = maxEnd;
    this._queue = [];
    this._waiter = null;
    this._onInputReport = (ev) => {
      const view = ev.data;
      const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice();
      if (this._waiter) {
        const w = this._waiter;
        this._waiter = null;
        w(bytes);
      } else {
        if (this._queue.length >= 64) this._queue.shift();
        this._queue.push(bytes);
      }
    };
  }

  async open() {
    if (!this.device.opened) {
      await this.device.open();
    }
    this.device.addEventListener("inputreport", this._onInputReport);
  }

  async close() {
    this.device.removeEventListener("inputreport", this._onInputReport);
    try {
      if (this.device.opened) await this.device.close();
    } catch {
      // Ignore close errors on unplug.
    }
  }

  _drain() {
    this._queue.length = 0;
  }

  _readOne(timeoutMs) {
    if (this._queue.length > 0) {
      return Promise.resolve(this._queue.shift());
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this._waiter === done) {
          this._waiter = null;
          resolve(null);
        }
      }, timeoutMs);
      const done = (bytes) => {
        clearTimeout(timer);
        resolve(bytes);
      };
      this._waiter = done;
    });
  }

  async command(cmd, { addr = 0, length = 0, totalLen = null, payload = new Uint8Array(0), timeoutMs = null, retries = null } = {}) {
    const pkt = buildBootPacket(cmd, { addr, length, totalLen, payload });
    const waitMs = timeoutMs ?? this.timeoutMs;
    const maxAttempts = retries ?? this.retries;
    let lastErr = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      this._drain();
      try {
        await this.device.sendReport(0, pkt);
      } catch (err) {
        lastErr = err;
        continue;
      }
      const deadline = performance.now() + waitMs;
      while (performance.now() < deadline) {
        const rem = Math.min(200, Math.max(1, Math.round(deadline - performance.now())));
        const reply = await this._readOne(rem);
        if (!reply) continue;
        try {
          return parseBootReply(reply, cmd, { addr, length });
        } catch (err) {
          if (err instanceof DeviceStatusError) {
            throw err;
          }
          lastErr = err;
        }
      }
      if (attempt + 1 < maxAttempts) {
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    throw new Error(`cmd 0x${cmd.toString(16)} at 0x${addr.toString(16)} failed: ${lastErr ? lastErr.message : "timeout"}`);
  }

  async identify() {
    const data = await this.command(CMD_IDENTIFY, { length: 4 });
    return readU16LE(data, 0);
  }

  async readRange(start, length, onProgress = null) {
    const out = new Uint8Array(length);
    let done = 0;
    while (done < length) {
      const want = Math.min(READ_CHUNK, length - done);
      const chunk = await this.command(CMD_READ, { addr: start + done, length: want });
      out.set(chunk, done);
      done += want;
      if (onProgress && (done % (READ_CHUNK * 16) < READ_CHUNK || done === length)) {
        onProgress(done, length);
      }
    }
    return out;
  }

  async eraseSector(addr) {
    if (addr < this.minAddr || addr >= this.maxEnd || addr % SECTOR_SIZE !== 0) {
      throw new Error(`Refusing to erase out-of-bounds sector 0x${addr.toString(16)}`);
    }
    await this.command(CMD_ERASE, { addr, length: 0, totalLen: SECTOR_SIZE, timeoutMs: 10000, retries: 1 });
  }

  async writeChunk(addr, data) {
    if (addr < this.minAddr || addr + data.length > this.maxEnd) {
      throw new Error(`Refusing to write out-of-bounds range [0x${addr.toString(16)}, 0x${(addr + data.length).toString(16)})`);
    }
    if (data.length < 1 || data.length > WRITE_CHUNK) {
      throw new Error(`Bad write chunk size ${data.length}`);
    }
    await this.command(CMD_WRITE, {
      addr,
      length: data.length,
      totalLen: data.length,
      payload: data,
      timeoutMs: 2000,
      retries: 1,
    });
  }
}

// ============================================================================
// U2W 2.4G Dongle (PID 0x6013, stock v1.06) 125 Hz Switch Pro patch helpers
// Mirrors tools/u2w_dongle_flash.py safety invariants exactly.
// ============================================================================

export const DONGLE_APP_PID = 0x6013;
export const DONGLE_LOGICAL_PID = 0x6013;
export const DONGLE_APP_START = 0x5000;
export const DONGLE_IMAGE_SIZE = 0x9e00;
export const DONGLE_APP_END = DONGLE_APP_START + DONGLE_IMAGE_SIZE;
export const DONGLE_ERASE_END = (DONGLE_APP_END + SECTOR_SIZE - 1) & -SECTOR_SIZE; // 0xf000
export const DONGLE_TAIL_SIZE = DONGLE_ERASE_END - DONGLE_APP_END; // 0x200
export const DONGLE_CHECKSUM_ADDR = DONGLE_APP_START + 0x9d74;
export const DONGLE_STAGING_START = 0x13000;
export const DONGLE_METADATA_START = 0x12000;
export const DONGLE_BOOTLOADER_SHA256 =
  "20b9904986708ffae77491630faa24a5fb98ef073cdb557488a82be05e9ce5e7";
export const DONGLE_STOCK_IMAGE_SHA256 =
  "e5bc101ea9b9f1c970a7fbffe4a92261400ad49cbdb58d4190d08a6fd404b3fe";
export const DONGLE_PATCH_OFF = 0x51f4;
export const DONGLE_STOCK_INSN = new Uint8Array([0x0a, 0xb1]); // tadds r1, #10 (16 ms / 62.5 Hz)
export const DONGLE_PATCH_125HZ_INSN = new Uint8Array([0x08, 0xb1]); // tadds r1, #8 (8 ms / 125 Hz)
export const DONGLE_RF_PATCH_FORMAT = "u2w-dongle-rf-patch-v1";
// Switch-mode stick data: image offset -> { old, next } (12-bit pairs: 0x7f0 -> centre 0x800, range 0x7ff).
const _DONGLE_STK = "f0077f";
const _DONGLE_CTR = "000880";
const _DONGLE_RNG = "fff77f";
export const DONGLE_STICK_PATCHES = [
  // SPI 0x603d: left max, centre, min; right centre, min, max
  { off: 0x8145, old: hexToBytes(_DONGLE_STK.repeat(6)), next: hexToBytes(_DONGLE_RNG + _DONGLE_CTR + _DONGLE_RNG + _DONGLE_CTR + _DONGLE_RNG.repeat(2)) },
  // Resting sticks in 0x21 subcommand replies
  { off: 0x84d8, old: hexToBytes(_DONGLE_STK.repeat(2)), next: hexToBytes(_DONGLE_CTR.repeat(2)) },
  // Initial 0x30 report
  { off: 0x9d17, old: hexToBytes(_DONGLE_STK.repeat(2)), next: hexToBytes(_DONGLE_CTR.repeat(2)) },
];
// Switch-mode (0x6914) and D-Input (0x6ad2) button packing rewritten in place to send Square as Capture / button 16.
export const DONGLE_BUTTON_PATCHES = [
  {
    off: 0x6914,
    old: hexToBytes("99f304c580a149f105380103053119f704c580a149f0053801030531d9f704c580a39bf005390b030533"),
    next: hexToBytes("053899f302c580a149f1080319f702c580a149f0080319f102c580a189f1080301a1190049f208030530"),
  },
  {
    off: 0x6ad2,
    old: hexToBytes("59f704c580a2d2f115390a0315329af304c580a252f115390a03153219f704c580a2d2f015390a031532"),
    next: hexToBytes("153859f702c580a1c9f1080399f302c580a149f1080319f102c580a109f2080308a11900c9f108031530"),
  },
];
// Optional combined 2.4G stick + IMU packet hooks (none in flash sector 0x5000).
export const DONGLE_RF_HOOKS = {
  hook_rx: { off: 0x12c4, stock: hexToBytes("ff97ce9c") },
  hook_main: { off: 0x1536, stock: hexToBytes("23ec76bb") },
};
export const DONGLE_APP_REPORT_OUT = 0x81;
export const DONGLE_APP_REPORT_IN = 0x02;

export function fixDongleChecksums(candidate) {
  const out = new Uint8Array(candidate);
  if (out.length !== DONGLE_IMAGE_SIZE) {
    throw new Error(`Dongle image size 0x${out.length.toString(16)} != 0x${DONGLE_IMAGE_SIZE.toString(16)}`);
  }
  if (out[0x08] !== 0x4b || out[0x09] !== 0x4e || out[0x0a] !== 0x4c || out[0x0b] !== 0x54) {
    throw new Error("Missing KNLT magic at +0x08");
  }
  const pid = readU16LE(out, 0x1c);
  if (pid !== DONGLE_LOGICAL_PID) {
    throw new Error(`Dongle PID 0x${pid.toString(16).padStart(4, "0")} != 0x${DONGLE_LOGICAL_PID.toString(16)}`);
  }
  const sz = readU32LE(out, 0x18);
  if (sz !== 0x9d74) {
    throw new Error(`Unexpected Telink size 0x${sz.toString(16)} (expected 0x9d74)`);
  }
  const crc = (crc32(out, 0, sz - 4) ^ 0xffffffff) >>> 0;
  writeU32LE(out, sz - 4, crc);
  let byteSum = 0;
  for (let i = 0; i < sz - 4; i++) {
    byteSum = (byteSum + out[i]) >>> 0;
  }
  writeU32LE(out, sz, byteSum);
  return out;
}

export async function buildDongle125HzImage(stock) {
  const gotSha = await sha256Hex(stock);
  if (gotSha !== DONGLE_STOCK_IMAGE_SHA256) {
    throw new Error(`Dongle stock image SHA-256 ${gotSha} != expected ${DONGLE_STOCK_IMAGE_SHA256}`);
  }
  if (!bytesEqual(stock.subarray(DONGLE_PATCH_OFF, DONGLE_PATCH_OFF + 2), DONGLE_STOCK_INSN)) {
    throw new Error(
      `Unexpected dongle instruction at +0x${DONGLE_PATCH_OFF.toString(16)}: ${bytesToHex(stock.subarray(DONGLE_PATCH_OFF, DONGLE_PATCH_OFF + 2))}`
    );
  }
  const buf = new Uint8Array(stock);
  buf.set(DONGLE_PATCH_125HZ_INSN, DONGLE_PATCH_OFF);
  for (const { off, old, next } of [...DONGLE_STICK_PATCHES, ...DONGLE_BUTTON_PATCHES]) {
    if (!bytesEqual(buf.subarray(off, off + old.length), old)) {
      throw new Error(
        `Unexpected dongle bytes at +0x${off.toString(16)}: ${bytesToHex(buf.subarray(off, off + old.length))}`
      );
    }
    buf.set(next, off);
  }
  return fixDongleChecksums(buf);
}

export function buildDongleLegacy125HzImage(stock) {
  if (!bytesEqual(stock.subarray(DONGLE_PATCH_OFF, DONGLE_PATCH_OFF + 2), DONGLE_STOCK_INSN)) {
    throw new Error("Unexpected dongle instruction for legacy 125 Hz image");
  }
  const buf = new Uint8Array(stock);
  buf.set(DONGLE_PATCH_125HZ_INSN, DONGLE_PATCH_OFF);
  return fixDongleChecksums(buf);
}

export async function buildDongleRfImage(stock, doc, checkHash = true) {
  if (!doc || doc.format !== DONGLE_RF_PATCH_FORMAT) {
    throw new Error(`Unsupported dongle RF patch format: ${doc?.format}`);
  }
  const stockSha = await sha256Hex(stock);
  if (doc.base_image_sha256 !== stockSha) {
    throw new Error("Dongle RF patch was built for a different stock image");
  }
  const hookKeys = Object.keys(doc.hooks || {}).sort();
  const wantKeys = Object.keys(DONGLE_RF_HOOKS).sort();
  if (hookKeys.length !== wantKeys.length || hookKeys.some((k, i) => k !== wantKeys[i])) {
    throw new Error(`Unexpected hooks in dongle RF patch: ${hookKeys.join(", ")}`);
  }
  const buf = new Uint8Array(await buildDongle125HzImage(stock));
  for (const name of wantKeys) {
    const { off, stock: stockBytes } = DONGLE_RF_HOOKS[name];
    const next = hexToBytes(doc.hooks[name]);
    if (next.length !== stockBytes.length || !bytesEqual(buf.subarray(off, off + next.length), stockBytes)) {
      throw new Error(`Stock bytes differ at ${name} (+0x${off.toString(16)})`);
    }
    buf.set(next, off);
  }
  const tail = hexToBytes(doc.tail_hex || "");
  if (tail.length === 0 || tail.length > DONGLE_TAIL_SIZE) {
    throw new Error(`Dongle RF tail size ${tail.length} outside 1..${DONGLE_TAIL_SIZE}`);
  }
  const image = fixDongleChecksums(buf);
  const full = new Uint8Array(image.length + tail.length);
  full.set(image, 0);
  full.set(tail, image.length);
  if (checkHash) {
    const gotSha = await sha256Hex(full);
    if (gotSha !== doc.patched_sha256) {
      throw new Error("Patched dongle image does not match the RF patch file SHA-256");
    }
  }
  return { image, tail, full };
}

export function stripDonglePatches(app) {
  const buf = new Uint8Array(app);
  if (bytesEqual(buf.subarray(DONGLE_PATCH_OFF, DONGLE_PATCH_OFF + 2), DONGLE_PATCH_125HZ_INSN)) {
    buf.set(DONGLE_STOCK_INSN, DONGLE_PATCH_OFF);
  }
  for (const { off, old, next } of [...DONGLE_STICK_PATCHES, ...DONGLE_BUTTON_PATCHES]) {
    if (bytesEqual(buf.subarray(off, off + next.length), next)) {
      buf.set(old, off);
    }
  }
  for (const { off, stock: stockBytes } of Object.values(DONGLE_RF_HOOKS)) {
    buf.set(stockBytes, off);
  }
  try {
    return fixDongleChecksums(buf);
  } catch {
    return app;
  }
}

export function orderDongleWriteOffsets(dataLen, sectorAddr, chunkSize = WRITE_CHUNK) {
  const regular = [];
  const last = [];
  for (let off = 0; off < dataLen; off += chunkSize) {
    const addr = sectorAddr + off;
    if (addr <= DONGLE_CHECKSUM_ADDR && DONGLE_CHECKSUM_ADDR < addr + chunkSize) {
      last.push(off);
    } else {
      regular.push(off);
    }
  }
  return [...regular, ...last];
}

export function expectedDongleSectorBytes(image, addr) {
  const off = addr - DONGLE_APP_START;
  if (off < 0 || addr % SECTOR_SIZE !== 0) {
    throw new Error(`Invalid dongle sector address 0x${addr.toString(16)}`);
  }
  const progLen = Math.min(SECTOR_SIZE, Math.max(0, image.length - off));
  const out = new Uint8Array(SECTOR_SIZE);
  out.fill(0xff);
  out.set(image.subarray(off, off + progLen), 0);
  return out;
}

export function buildDongleJumpBootPacket() {
  // Verified from dongle app 0xc1a0..0xc1c8: writes 0x5a to analog reg 0x3c and reboots to 2dc8:3208.
  const pkt = new Uint8Array(63);
  pkt[0] = 0x05;
  pkt[1] = 0x00;
  pkt[2] = 0x51;
  pkt[3] = 0x00;
  return pkt;
}

export function parseDongleIdentifyReply(reportId, data) {
  let body = data;
  if (reportId === 0 && body.length > 0 && body[0] === DONGLE_APP_REPORT_IN) {
    body = body.subarray(1);
  } else if (reportId !== DONGLE_APP_REPORT_IN) {
    return null;
  }
  if (body.length < 19 || body[0] !== CLASS) {
    return null;
  }
  return readU16LE(body, 17);
}

export async function jumpDongleToBootloader(device, { timeoutMs = 1500 } = {}) {
  if (!device.opened) await device.open();
  let waiter = null;
  const onReport = (ev) => {
    const bytes = new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength);
    const pid = parseDongleIdentifyReply(ev.reportId, bytes);
    if (pid !== null && waiter) {
      const done = waiter;
      waiter = null;
      done(pid);
    }
  };
  device.addEventListener("inputreport", onReport);
  let timer = null;
  try {
    const pidPromise = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        waiter = null;
        reject(new Error("Timed out waiting for 2.4G dongle CMD_IDENTIFY reply. Turn off the controller so the dongle is idle."));
      }, timeoutMs);
      waiter = (pid) => {
        clearTimeout(timer);
        timer = null;
        resolve(pid);
      };
    });
    const idPkt = buildBootPacket(CMD_IDENTIFY, { length: 0 }).subarray(0, 63);
    await device.sendReport(DONGLE_APP_REPORT_OUT, idPkt);
    const pid = await pidPromise;
    if (pid !== DONGLE_LOGICAL_PID) {
      throw new Error(`Refusing to reboot unexpected logical PID 0x${pid.toString(16).padStart(4, "0")} (expected 0x6013).`);
    }
    await device.sendReport(DONGLE_APP_REPORT_OUT, buildDongleJumpBootPacket());
    return pid;
  } finally {
    if (timer !== null) clearTimeout(timer);
    device.removeEventListener("inputreport", onReport);
  }
}

// ============================================================================
// U2T ("Ultimate 2 Tuning") Level 2 live USB vendor HID protocol
// Runs in wired D-Input mode over Report ID 0x81 (OUT) / 0x02 (IN), 63 B each.
// ============================================================================

export const U2T_REPORT_OUT = 0x81;
export const U2T_REPORT_IN = 0x02;
export const U2T_PAYLOAD_LEN = 63;
export const U2T_CMD_GET_INFO = 0x01;
export const U2T_CMD_SET_HOME_RING = 0x02;
export const U2T_CMD_RESET_HOME_RING = 0x03;
export const U2T_CMD_SET_RUMBLE = 0x04;
export const U2T_CMD_RESET_RUMBLE = 0x05;

export function encodeHomeRingCfg(pct) {
  const n = Math.round(Number(pct));
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw new Error(`Invalid Home Ring percent: ${pct}`);
  }
  return 0x80 | n;
}

export function decodeHomeRingCfg(value) {
  const v = value & 0xff;
  if (v === 0) return { mode: "default", pct: null, label: "Flash default" };
  if ((v & 0x80) !== 0 && (v & 0x7f) <= 100) {
    const pct = v & 0x7f;
    return { mode: "override", pct, label: `${pct}% PWM` };
  }
  return { mode: "invalid", pct: null, label: `Unknown (0x${v.toString(16)})` };
}

export function buildTunePacket(cmd, arg0 = 0, arg1 = 0) {
  const pkt = new Uint8Array(U2T_PAYLOAD_LEN);
  pkt[0] = 0x55; // 'U'
  pkt[1] = 0x32; // '2'
  pkt[2] = 0x54; // 'T'
  pkt[3] = cmd & 0xff;
  pkt[4] = arg0 & 0xff;
  pkt[5] = arg1 & 0xff;
  return pkt;
}

export function parseTuneReply(reportId, data, expectedCmd = null) {
  let body = data;
  if (reportId === 0 && body.length > 0 && body[0] === U2T_REPORT_IN) {
    body = body.subarray(1);
  } else if (reportId !== U2T_REPORT_IN) {
    return null;
  }
  if (body.length < 13 || body[0] !== 0x55 || body[1] !== 0x32 || body[2] !== 0x54) {
    return null;
  }
  const cmd = body[3];
  if (expectedCmd !== null && cmd !== expectedCmd) {
    return null;
  }
  return {
    cmd,
    status: body[4],
    protoVer: body[5],
    variant: body[6], // 1 = switch1, 2 = switch2, 3 = unified
    activeHrCfg: body[7],
    wiredMode: body[8],
    btMode: body[9],
    btSlot: body[10],
    features: body[11],
    savedHrCfg: body[12],
    batteryPct: body.length > 13 ? body[13] : null,
    activeRumblePct: body.length > 14 ? body[14] : 100,
    savedRumblePct: body.length > 15 ? body[15] : 100,
    xboxProfile: body.length > 16 ? body[16] : 0, // 0=unknown, 1=series, 2=elite, 3=elite-legacy
  };
}

export class TunePadWebHID {
  constructor(device, { timeoutMs = 1500 } = {}) {
    this.device = device;
    this.timeoutMs = timeoutMs;
    this._waiter = null;
    this._chain = Promise.resolve();
    this._onInputReport = (ev) => {
      if (ev.reportId !== U2T_REPORT_IN && ev.reportId !== 0) return;
      const view = ev.data;
      const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice();
      const parsed = parseTuneReply(ev.reportId, bytes, null);
      if (!parsed || !this._waiter) return;
      const w = this._waiter;
      if (w.expectedCmd === null || parsed.cmd === w.expectedCmd) {
        this._waiter = null;
        w.resolve(parsed);
      }
    };
  }

  async open() {
    if (!this.device.opened) await this.device.open();
    this.device.addEventListener("inputreport", this._onInputReport);
  }

  async close() {
    this.device.removeEventListener("inputreport", this._onInputReport);
    if (this._waiter) {
      const w = this._waiter;
      this._waiter = null;
      w.resolve(null);
    }
    try {
      if (this.device.opened) await this.device.close();
    } catch {
      // Ignore close errors on unplug.
    }
  }

  sendCmd(cmd, arg0 = 0, arg1 = 0, timeoutMs = null) {
    const run = () => this._sendCmdOnce(cmd, arg0, arg1, timeoutMs);
    const p = this._chain.then(run, run);
    this._chain = p.catch(() => {});
    return p;
  }

  async _sendCmdOnce(cmd, arg0 = 0, arg1 = 0, timeoutMs = null) {
    const pkt = buildTunePacket(cmd, arg0, arg1);
    await this.device.sendReport(U2T_REPORT_OUT, pkt);
    const waitMs = timeoutMs ?? this.timeoutMs;
    const reply = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this._waiter?.resolve === done) {
          this._waiter = null;
          resolve(null);
        }
      }, waitMs);
      const done = (r) => {
        clearTimeout(timer);
        resolve(r);
      };
      this._waiter = { expectedCmd: cmd, resolve: done };
    });
    if (!reply) {
      throw new Error(
        "No live-tuning reply. Make sure the controller runs the updated custom firmware and is in wired D-Input mode (hold B + plug USB)."
      );
    }
    if (reply.status !== 0) {
      const msg = reply.status === 1
        ? "Invalid tuning parameter"
        : reply.status === 2
          ? "Flash save failed"
          : `Unsupported tuning command (status 0x${reply.status.toString(16)})`;
      throw new Error(msg);
    }
    return reply;
  }

  getInfo() {
    return this.sendCmd(U2T_CMD_GET_INFO, 0, 0);
  }

  setHomeRing(pct, persist = false) {
    return this.sendCmd(U2T_CMD_SET_HOME_RING, encodeHomeRingCfg(pct), persist ? 1 : 0, persist ? 4000 : 1500);
  }

  resetHomeRing(persist = true) {
    return this.sendCmd(U2T_CMD_RESET_HOME_RING, 0, persist ? 1 : 0, persist ? 4000 : 1500);
  }

  setRumble(pct, persist = false, testPulse = false) {
    const val = Math.max(0, Math.min(100, Math.round(Number(pct))));
    const flags = (persist ? 1 : 0) | (testPulse ? 2 : 0);
    return this.sendCmd(U2T_CMD_SET_RUMBLE, val, flags, persist ? 4000 : 1500);
  }

  resetRumble(persist = true) {
    return this.sendCmd(U2T_CMD_RESET_RUMBLE, 0, persist ? 1 : 0, persist ? 4000 : 1500);
  }
}

// ============================================================================
// Controller mode detection & WebHID IMU/Motion report decoders
// ============================================================================

export function detectControllerMode(idString, { vendorId = null, productId = null, tuneInfo = null } = {}) {
  const s = String(idString || "").toLowerCase();
  const vm = s.match(/vendor[:\s-]*([0-9a-f]{1,4})\b/);
  const pm = s.match(/product[:\s-]*([0-9a-f]{1,4})\b/);
  const fp = s.match(/^([0-9a-f]{1,4})-([0-9a-f]{1,4})-/);
  const vid = vendorId ?? (vm ? parseInt(vm[1], 16) : (fp ? parseInt(fp[1], 16) : null));
  const pid = productId ?? (pm ? parseInt(pm[1], 16) : (fp ? parseInt(fp[2], 16) : null));

  if ((vid === 0x057e && pid === 0x2069) || s.includes("switch 2") || s.includes("pro controller 2")) {
    return "Switch 2 Pro";
  }
  if ((vid === 0x057e && pid === 0x2009) || s.includes("pro controller") || s.includes("nintendo switch")) {
    return "Switch 1 Pro";
  }
  if (vid === 0x045e && pid === 0x0b05) {
    return "Xbox Elite 2 Legacy";
  }
  if ((vid === 0x045e && pid === 0x0b22) || s.includes("elite")) {
    return "Xbox Elite Series 2";
  }
  if (vid === 0x045e && (pid === 0x0b13 || pid === 0x028e || pid === 0x02ea || pid === 0x0b12)) {
    return "Xbox Series X|S";
  }
  if (s.includes("xbox") || s.includes("xinput")) {
    return "Xbox Controller";
  }
  if (vid === 0x2dc8 && pid === 0x3208) {
    return "Bootloader";
  }
  if ((vid === 0x2dc8 && (pid === 0x6012 || pid === 0x310b || pid === 0x310a)) || s.includes("8bitdo")) {
    const modeTag = tuneInfo && tuneInfo.wiredMode === 1 ? " (D-Input)" : "";
    return `8BitDo Stock${modeTag}`;
  }
  return "Standard Gamepad";
}

function readI16LE(bytes, off) {
  const v = bytes[off] | (bytes[off + 1] << 8);
  return (v & 0x8000) ? (v - 0x10000) : v;
}

/**
 * Decode IMU samples from WebHID inputreport data (without reportId byte):
 * - 8BitDo Stock / Wired D-Input Report 0x01 (33 B): bytes 14..25 = ax, ay, az, gx, gy, gz (s16 LE)
 * - Nintendo Switch 1 Pro Report 0x30 (>=24 B): bytes 12..23 = frame 0 ax, ay, az, gx, gy, gz (s16 LE)
 * - Nintendo Switch 2 Common Report 0x05 (>=60 B): 0x30..0x35 accel, 0x36..0x3b gyro (s16 LE)
 * - Nintendo Switch 2 Pro Report 0x09 (>=44 B): 0x21/0x25/0x29 accel (s16 LE)
 */
export function parseMotionReport(reportId, data) {
  let bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (reportId === 0 && bytes.length > 0 &&
      (bytes[0] === 0x01 || bytes[0] === 0x30 || bytes[0] === 0x05 || bytes[0] === 0x09)) {
    reportId = bytes[0];
    bytes = bytes.subarray(1);
  }
  if (reportId === 0x01 && bytes.length >= 26) {
    return {
      source: "8BitDo Stock (0x01)",
      ax: readI16LE(bytes, 14),
      ay: readI16LE(bytes, 16),
      az: readI16LE(bytes, 18),
      gx: readI16LE(bytes, 20),
      gy: readI16LE(bytes, 22),
      gz: readI16LE(bytes, 24),
      battery: bytes[13],
      paddles: {
        PR: Boolean(bytes[7] & 0x04),
        PL: Boolean(bytes[7] & 0x20),
        L4: Boolean(bytes[9] & 0x01),
        R4: Boolean(bytes[9] & 0x02),
      },
      raw: bytes.subarray(14, 26),
      scaleA: 8192,
      scaleG: 8192,
      accelLsb: 4096,
      gyroLsb: 16.384,
    };
  }
  if (reportId === 0x30 && bytes.length >= 24) {
    return {
      source: "Nintendo Switch (0x30)",
      ax: readI16LE(bytes, 12),
      ay: readI16LE(bytes, 14),
      az: readI16LE(bytes, 16),
      gx: readI16LE(bytes, 18),
      gy: readI16LE(bytes, 20),
      gz: readI16LE(bytes, 22),
      battery: null,
      raw: bytes.subarray(12, 24),
      scaleA: 8192,
      scaleG: 8192,
      accelLsb: 4096,
      gyroLsb: 16.384,
    };
  }
  if (reportId === 0x05 && bytes.length >= 0x3c) {
    return {
      source: "Nintendo Switch 2 (0x05)",
      ax: readI16LE(bytes, 0x30),
      ay: readI16LE(bytes, 0x32),
      az: readI16LE(bytes, 0x34),
      gx: readI16LE(bytes, 0x36),
      gy: readI16LE(bytes, 0x38),
      gz: readI16LE(bytes, 0x3a),
      battery: null,
      raw: bytes.subarray(0x30, 0x3c),
      scaleA: 8192,
      scaleG: 16384,
      accelLsb: 4096,
      gyroLsb: 32.768,
    };
  }
  if (reportId === 0x09 && bytes.length >= 0x2b) {
    return {
      source: "Nintendo Switch 2 (0x09)",
      ax: readI16LE(bytes, 0x21),
      ay: readI16LE(bytes, 0x25),
      az: readI16LE(bytes, 0x29),
      gx: 0,
      gy: 0,
      gz: 0,
      battery: null,
      raw: bytes.subarray(0x21, 0x2b),
      scaleA: 8192,
      scaleG: 16384,
      accelLsb: 4096,
      gyroLsb: 32.768,
    };
  }
  return null;
}

/**
 * Parse a Nintendo Switch 1 Pro Controller Input Report 0x30 into a standard
 * Gamepad-API-compatible snapshot for Diagnostics when the browser Gamepad API
 * does not expose USB 057e:2009 (e.g. 2.4G Switch mode on macOS).
 */
export function parseSwitch1InputReport(reportId, data) {
  let bytes = data;
  if (reportId === 0 && bytes.length > 0 && bytes[0] === 0x30) {
    bytes = bytes.subarray(1);
    reportId = 0x30;
  }
  if (reportId !== 0x30 || bytes.length < 11) {
    return null;
  }
  const bR = bytes[2];
  const bS = bytes[3];
  const bL = bytes[4];
  const rawLx = bytes[5] | ((bytes[6] & 0x0f) << 8);
  const rawLy = (bytes[6] >> 4) | (bytes[7] << 4);
  const rawRx = bytes[8] | ((bytes[9] & 0x0f) << 8);
  const rawRy = (bytes[9] >> 4) | (bytes[10] << 4);
  const norm = (v) => Math.max(-1, Math.min(1, (v - 2048) / 2048));
  const btn = (pressed) => ({ pressed: Boolean(pressed), value: pressed ? 1 : 0 });

  return {
    id: "Pro Controller (WebHID 0x30)",
    index: 90,
    connected: true,
    mapping: "standard",
    vibrationActuator: null,
    axes: [norm(rawLx), -norm(rawLy), norm(rawRx), -norm(rawRy)],
    buttons: [
      btn(bR & 0x04), // 0: A (Switch B bottom)
      btn(bR & 0x08), // 1: B (Switch A right)
      btn(bR & 0x01), // 2: X (Switch Y left)
      btn(bR & 0x02), // 3: Y (Switch X top)
      btn(bL & 0x40), // 4: LB (Switch L)
      btn(bR & 0x40), // 5: RB (Switch R)
      btn(bL & 0x80), // 6: LT (Switch ZL)
      btn(bR & 0x80), // 7: RT (Switch ZR)
      btn(bS & 0x01), // 8: View (Minus)
      btn(bS & 0x02), // 9: Menu (Plus)
      btn(bS & 0x08), // 10: L3
      btn(bS & 0x04), // 11: R3
      btn(bL & 0x02), // 12: Up
      btn(bL & 0x01), // 13: Down
      btn(bL & 0x08), // 14: Left
      btn(bL & 0x04), // 15: Right
      btn(bS & 0x10), // 16: Home
    ],
  };
}

/**
 * Build a Nintendo Switch 1 Output Report 0x10 (rumble-only) payload.
 * `len` should be 48 for BLE or 63 for USB (without leading Report ID byte).
 */
export function buildSwitch1RumblePacket(len, leftOn, rightOn, seq = 0) {
  const pkt = new Uint8Array(Math.max(9, len));
  pkt[0] = seq & 0x0f;
  const active = [0x98, 0x80, 0x62, 0x64]; // strong LF+HF rumble; neutral = [0x00, 0x01, 0x40, 0x40]
  const idle = [0x00, 0x01, 0x40, 0x40];
  pkt.set(leftOn ? active : idle, 1);
  pkt.set(rightOn ? active : idle, 5);
  return pkt;
}

/**
 * Decode 8BitDo Ultimate 2 Wireless D-Input Input Report 0x01 into a Gamepad-like snapshot
 * matching `wired_dinput_desc` (patches/u2w/csa2.c) and `EXTRA_BUTTON_IDX` in app.js.
 */
export function parseDInputInputReport(reportId, data) {
  let bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (reportId === 0 && bytes.length > 0 && bytes[0] === 0x01) {
    bytes = bytes.subarray(1);
  } else if (reportId !== 0x01) {
    return null;
  }
  if (bytes.length < 10) return null;

  const hat = bytes[0] & 0x0f;
  const dUp = hat === 0 || hat === 1 || hat === 7;
  const dRight = hat === 1 || hat === 2 || hat === 3;
  const dDown = hat === 3 || hat === 4 || hat === 5;
  const dLeft = hat === 5 || hat === 6 || hat === 7;

  const normStick = (v) => Math.max(-1, Math.min(1, (v - 127.5) / 127.5));
  const rtVal = bytes[5] / 255;
  const ltVal = bytes[6] / 255;
  const b0 = bytes[7];
  const b1 = bytes[8];
  const b2 = bytes[9];
  const btn = (pressed) => ({ pressed: Boolean(pressed), value: pressed ? 1 : 0 });

  return {
    id: "8BitDo Stock (WebHID 0x01)",
    index: 91,
    connected: true,
    mapping: "standard",
    vibrationActuator: null,
    axes: [normStick(bytes[1]), normStick(bytes[2]), normStick(bytes[3]), normStick(bytes[4])],
    buttons: [
      btn(b0 & 0x01), // 0: A
      btn(b0 & 0x02), // 1: B
      btn(b0 & 0x08), // 2: X
      btn(b0 & 0x10), // 3: Y
      btn(b0 & 0x40), // 4: LB
      btn(b0 & 0x80), // 5: RB
      { pressed: Boolean(b1 & 0x01) || ltVal > 0.05, value: ltVal }, // 6: LT
      { pressed: Boolean(b1 & 0x02) || rtVal > 0.05, value: rtVal }, // 7: RT
      btn(b1 & 0x04), // 8: View (-)
      btn(b1 & 0x08), // 9: Menu (+)
      btn(b1 & 0x20), // 10: L3
      btn(b1 & 0x40), // 11: R3
      btn(dUp),       // 12: Up
      btn(dDown),     // 13: Down
      btn(dLeft),     // 14: Left
      btn(dRight),    // 15: Right
      btn(b1 & 0x10), // 16: Home
      btn(b2 & 0x02), // 17: R4
      btn(b0 & 0x04), // 18: PR
      btn(b2 & 0x01), // 19: L4
      btn(b0 & 0x20), // 20: PL
    ],
  };
}
