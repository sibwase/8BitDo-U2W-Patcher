// SPDX-License-Identifier: MIT
// UI controller for the 8BitDo U2W Patcher WebHID flasher, live tuning, and diagnostics.

import {
  APP_START,
  BOOTLOADER_SHA256,
  BOOT_PID,
  BootPadWebHID,
  DONGLE_APP_PID,
  DONGLE_APP_START,
  DONGLE_BOOTLOADER_SHA256,
  DONGLE_ERASE_END,
  DONGLE_IMAGE_SIZE,
  DONGLE_LOGICAL_PID,
  DONGLE_METADATA_START,
  DONGLE_STAGING_START,
  DONGLE_STOCK_IMAGE_SHA256,
  ERASE_END,
  FULL_FLASH_SIZE,
  IMAGE_SIZE,
  LOGICAL_PID,
  METADATA_LEN,
  METADATA_START,
  OLD_TAIL,
  SECTOR_SIZE,
  STOCK_IMAGE_SHA256,
  TAIL_SIZE,
  TunePadWebHID,
  VID,
  WRITE_CHUNK,
  applyPatchObject,
  buildDongle125HzImage,
  buildDongleLegacy125HzImage,
  buildDongleRfImage,
  buildSwitch1RumblePacket,
  bytesEqual,
  bytesToHex,
  decodeHomeRingCfg,
  detectControllerMode,
  detectInstalledConfig,
  expectedDongleSectorBytes,
  expectedSectorBytes,
  isAllBytes,
  jumpDongleToBootloader,
  loadStockImage,
  orderDongleWriteOffsets,
  parseHomeRingOption,
  parseMotionReport,
  parseDInputInputReport,
  parseSwitch1InputReport,
  sha256Hex,
  stripDonglePatches,
  validateAndFixImage,
  validateUpdateMetadata,
} from "./u2w_boot.js";
import { deleteBackup, listBackups, saveBackup } from "./storage.js";

const $ = (id) => document.getElementById(id);

const ACCENT = "#3fc8b4";
const XBOX_CODE_NAMES = {
  1: "Series X|S",
  2: "Elite 2",
  3: "Elite 2 Legacy",
};
const WIRED_MODE_NAMES = ["XInput", "D-Input", "Switch 2", "Switch 1"];
const SLOT_NAMES = ["Up", "Down", "Left", "Right"];
const NINTENDO_VID = 0x057e;

// Exact padok/8bit-modkit animated controller SVG: offset sticks, d-pad lower left, ABXY upper right, Home ring.
const svgStick = (x, y, k) => `<circle cx="${x}" cy="${y}" r="19" fill="#1c2026"/><g data-k="${k}"><circle cx="${x}" cy="${y}" r="13.5" fill="#4b525c"/><circle cx="${x}" cy="${y}" r="9" fill="#424851"/></g>`;
const svgFace = (x, y, t) => `<circle data-k="${t}" cx="${x}" cy="${y}" r="8.6" fill="#4b525c"/><text x="${x}" y="${y + 2.9}" text-anchor="middle" font-size="8.5" font-weight="600" fill="#b9c0c9" font-family="-apple-system,sans-serif">${t}</text>`;
const padSvg = (led, dim, gradient = "g") => `<svg viewBox="0 0 300 172" fill="none" role="img" aria-label="Controller"><defs><linearGradient id="${gradient}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a4049"/><stop offset="1" stop-color="#2a2f36"/></linearGradient></defs>
<path data-k="LB" d="M66 32c7-11 29-14 41-9" stroke="#454b54" stroke-width="9" stroke-linecap="round"/><path data-k="RB" d="M234 32c-7-11-29-14-41-9" stroke="#454b54" stroke-width="9" stroke-linecap="round"/>
<path d="M105 24L195 24C217.5 22 235.5 26 245.4 36C259.8 52 267 92 265.2 128C263.4 160 241.8 170 231 156C223.8 146 216.6 132 198.6 128L101.4 128C83.4 132 76.2 146 69 156C58.2 170 36.6 160 34.8 128C33 92 40.2 52 54.6 36C64.5 26 82.5 22 105 24Z" fill="url(#${gradient})" stroke="#4d545e" stroke-width="1.5" ${dim ? 'stroke-dasharray="5 4"' : ""}/>
${svgStick(81, 62, "LS")}${svgStick(182, 100, "RS")}
<circle cx="118" cy="100" r="20" fill="#30353d"/><path d="M112.5 85h11v9.5h9.5v11h-9.5v9.5h-11v-9.5h-9.5v-11h9.5z" fill="#4b525c"/>
<rect data-k="Up" x="112.5" y="85" width="11" height="9.5" fill="transparent"/><rect data-k="Down" x="112.5" y="105.5" width="11" height="9.5" fill="transparent"/><rect data-k="Left" x="103" y="94.5" width="9.5" height="11" fill="transparent"/><rect data-k="Right" x="123.5" y="94.5" width="9.5" height="11" fill="transparent"/>
${svgFace(215, 43, "Y")}${svgFace(198, 60, "X")}${svgFace(232, 60, "B")}${svgFace(215, 77, "A")}
<circle data-k="View" cx="120" cy="40" r="4.5" fill="#454b54"/><circle data-k="Menu" cx="180" cy="40" r="4.5" fill="#454b54"/><circle cx="135" cy="59" r="4.5" fill="#454b54"/><circle cx="165" cy="59" r="4.5" fill="#454b54"/><circle cx="150" cy="59" r="1.6" fill="#1c2026"/>
<circle data-k="Home" cx="150" cy="40" r="8" fill="#30353d" stroke="${led || "#4d545e"}" stroke-width="2.4"/>${led ? `<circle cx="150" cy="40" r="13" stroke="${led}" stroke-width="5" opacity=".18"/>` : ""}
</svg>`;

// Matching matte-charcoal SVG for the real 8BitDo Ultimate 2 brick-patterned 2.4G USB-C dongle.
const dongleSvg = (led, dim, gradient = "dg") => `<svg viewBox="0 0 96 142" fill="none" role="img" aria-label="2.4G USB-C Dongle"><defs><linearGradient id="${gradient}-tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3f4650"/><stop offset="1" stop-color="#2f353d"/></linearGradient><linearGradient id="${gradient}-usbc" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#6e7682"/><stop offset="0.18" stop-color="#b4bcc7"/><stop offset="0.52" stop-color="#9aa3b0"/><stop offset="0.82" stop-color="#c3cbd4"/><stop offset="1" stop-color="#5d6570"/></linearGradient></defs>
<rect x="29" y="5" width="38" height="29" rx="5.5" fill="url(#${gradient}-usbc)" stroke="#4d545e" stroke-width="1.6" fill-opacity="${dim ? "0.78" : "0.96"}"/>
<rect x="32.5" y="7.5" width="31" height="2.2" rx="1.1" fill="#e8edf2" opacity="0.55"/>
<rect x="26" y="33" width="44" height="7" rx="2.5" fill="#2c3139" stroke="#4d545e" stroke-width="1.3"/>
<rect x="16" y="39" width="64" height="97" rx="6" fill="#1b1f25" fill-opacity="${dim ? "0.86" : "0.98"}" stroke="#4d545e" stroke-width="1.5" ${dim ? 'stroke-dasharray="4 3"' : ""}/>
<rect x="20" y="43" width="26.5" height="25.5" rx="2.2" fill="url(#${gradient}-tile)"/>
<rect x="49.5" y="43" width="26.5" height="25.5" rx="2.2" fill="url(#${gradient}-tile)"/>
<rect x="20" y="71.5" width="56" height="25.5" rx="2.2" fill="url(#${gradient}-tile)"/>
<rect x="20" y="100" width="26.5" height="14.5" rx="2.2" fill="url(#${gradient}-tile)"/>
<rect x="49.5" y="100" width="26.5" height="14.5" rx="2.2" fill="url(#${gradient}-tile)"/>
<rect x="20" y="117.5" width="16" height="15" rx="2.2" fill="url(#${gradient}-tile)"/>
<rect x="39" y="117.5" width="37" height="15" rx="2.2" fill="url(#${gradient}-tile)"/>
${led ? `<circle cx="70.5" cy="127" r="6" fill="${led}" opacity="0.22"/><circle cx="70.5" cy="127" r="3.2" fill="${led}" stroke="#1b1f25" stroke-width="1"/>` : ""}
</svg>`;

const STD_BUTTONS = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "View", "Menu", "L3", "R3", "Up", "Down", "Left", "Right", "Home"];
const CONTROLS_BASE = [
  "A", "B", "X", "Y",
  "Down", "Right", "Up", "Left",
  "LT", "RT", "LB", "RB",
  "View", "Home", "Menu",
  "LS", "L3", "RS", "R3",
];
const PADDLE_KEYS = ["PR", "PL", "L4", "R4"];
const CONTROLS_FULL = [...CONTROLS_BASE, ...PADDLE_KEYS];
const EXTRA_BUTTON_IDX = { R4: 17, PR: 18, L4: 19, PL: 20 };

function supportsPaddles(gp, modeName) {
  if (modeName.includes("Switch") || modeName.includes("Nintendo")) return false;
  if (gp && gp.buttons.length > 17) return true;
  return Boolean(modeName.startsWith("8BitDo Stock") && state.motionDev && state.motionLast?.paddles);
}
const CONTROL_LABELS = {
  L3: "Left stick press",
  R3: "Right stick press",
  View: "− (Select)",
  Menu: "+ (Start)",
  Up: "D-pad up",
  Down: "D-pad down",
  Left: "D-pad left",
  Right: "D-pad right",
  LS: "Left stick",
  RS: "Right stick",
};
const STICK_SEEN = 0.5;
const TRIGGER_SEEN = 0.1;
const STICK_TRAVEL = 7;
const CIRC_BINS = 72;

const state = {
  pad: null,
  donglePad: null,
  dongleInfo: null,
  dongleRf: false,
  dongleRfPatch: null,
  tunePad: null,
  tuneInfo: null,
  tunePreviewPct: 100,
  tuneRumblePct: 100,
  tuneSendTimer: null,
  tuneSending: false,
  tunePendingPct: null,
  motionDev: null,
  motionOwned: false,
  motionOnReport: null,
  motionAttaching: false,
  motionAutoProbing: false,
  motionGen: 0,
  motionLast: null,
  motionGamepad: null,
  motionPaddles: { PR: false, PL: false, L4: false, R4: false },
  motionCount: 0,
  motionLastUi: 0,
  motionRateTs: [],
  motionHz: 0,
  motionAvgMs: 0,
  motionRumbleSeq: 0,
  deviceInfo: null,
  variant: "switch2",
  xbox: "series",
  homeRing: "100",
  apple133hz: false,
  activeBackup: null,
  patchCache: new Map(),
  logs: [],
  busy: false,
  activeTab: "firmware",
  gpRaf: 0,
  gpMountedKey: "",
  gpSeen: new Set(),
  gpSessions: new Map(),
  gpLastId: "",
  gpSelectedIndex: null,
  gpListSig: "",
  gpAutoSwitchAt: 0,
  gpSnapshots: new Map(),
  gpCircDirty: true,
  gpMode: "",
  gpControls: CONTROLS_BASE,
  gpLastSeenSig: "",
  gpLastPressedSig: "",
  rumbleBusy: false,
  circL: new Float32Array(CIRC_BINS),
  circR: new Float32Array(CIRC_BINS),
  circPosL: [0, 0],
  circPosR: [0, 0],
  driftPeakL: 0,
  driftPeakR: 0,
  restSinceL: 0,
  restSinceR: 0,
  confirmResolve: null,
};

function log(msg) {
  const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
  state.logs.push(line);
  if (state.logs.length > 300) state.logs.shift();
  const el = $("log-output");
  el.textContent = state.logs.join("\n");
  el.scrollTop = el.scrollHeight;
  $("log-copy-btn").hidden = $("log-panel").hidden || state.logs.length === 0;
}

function addChip(container, text, cls = "") {
  const s = document.createElement("span");
  s.className = `chip ${cls}`;
  s.textContent = text;
  container.appendChild(s);
}

function setToggleGroup(selector, attr, activeValue) {
  document.querySelectorAll(selector).forEach((el) => {
    el.classList.toggle("on", el.dataset[attr] === String(activeValue));
  });
}

function setStatus(text, kind = "ok", pct = null) {
  $("dock-text").textContent = text;
  const dock = document.querySelector(".dock");
  const dot = $("dock-dot");
  if (!text) {
    dot.hidden = true;
    dot.className = "";
  } else {
    dot.hidden = false;
    dot.className = kind === "busy" ? "busy" : kind === "err" ? "err" : "";
  }
  const wrap = $("progress-wrap");
  const bar = $("progress-bar");
  const pctEl = $("progress-pct");
  if (pct === null) {
    wrap.hidden = true;
    pctEl.hidden = true;
  } else {
    wrap.hidden = false;
    pctEl.hidden = false;
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    bar.style.width = `${clamped}%`;
    pctEl.textContent = `${clamped}%`;
  }
  if (dock) dock.classList.toggle("has-status", Boolean(text) || pct !== null);
}

function getFirmwareDisconnectedTitle() {
  return (state.gpMode || state.tunePad || state.motionDev || getActiveGamepad())
    ? "Not connected in boot mode"
    : "Not connected";
}

function updateBadge() {
  renderGamepadSwitcher(getConnectedGamepads(), getActiveGamepad());
  const badge = $("conn-badge");
  const text = $("conn-text");
  if (state.pad && state.deviceInfo) {
    badge.className = "badge connected";
    text.textContent = "Bootloader 2dc8:3208";
  } else if (state.pad) {
    badge.className = "badge connected";
    text.textContent = "Bootloader";
  } else if (state.gpMode) {
    badge.className = "badge connected";
    text.textContent = state.gpMode;
  } else if (state.tunePad) {
    badge.className = "badge connected";
    text.textContent = detectControllerMode("", {
      vendorId: state.tunePad.device.vendorId,
      productId: state.tunePad.device.productId,
      tuneInfo: state.tuneInfo,
    });
  } else if (state.motionDev) {
    badge.className = "badge connected";
    text.textContent = detectControllerMode("", {
      vendorId: state.motionDev.vendorId,
      productId: state.motionDev.productId,
      tuneInfo: state.tuneInfo,
    });
  } else {
    badge.className = "badge";
    text.textContent = "Not connected";
  }
  if (!state.pad && !state.deviceInfo) {
    const fwTitle = $("fw-title");
    if (fwTitle) fwTitle.textContent = getFirmwareDisconnectedTitle();
  }
}

function updateHeroArt() {
  const art = $("hero-pad-art");
  if (art) {
    art.innerHTML = state.pad ? padSvg(ACCENT, false, "hero-g") : padSvg(null, true, "hero-g");
  }
  const dart = $("dongle-art");
  if (dart) {
    dart.innerHTML = state.donglePad ? dongleSvg(ACCENT, false, "dg-on") : dongleSvg(null, true, "dg-off");
  }
}

function syncTuneButtons() {
  const noPad = !state.tunePad;
  const off = state.busy || noPad;
  const hrOk = !state.tuneInfo || ((state.tuneInfo.features ?? 1) & 1) !== 0;
  const ringCard = $("tune-ring-card");
  if (ringCard) ringCard.classList.toggle("is-inactive", noPad || !hrOk);
  const rumbleCard = $("tune-rumble-card");
  if (rumbleCard) rumbleCard.classList.toggle("is-inactive", noPad);
  const tuneConnectBtn = $("tune-connect-btn");
  if (tuneConnectBtn) {
    tuneConnectBtn.className = noPad ? "btn warn" : "btn primary";
  }
  $("tune-refresh-btn").disabled = off;
  $("tune-save-btn").disabled = off || !hrOk;
  $("tune-reset-btn").disabled = off || !hrOk;
  $("tune-ring-slider").disabled = off || !hrOk;
  document.querySelectorAll("#tune-ring-presets button").forEach((b) => {
    b.disabled = off || !hrOk;
  });
  $("tune-rumble-slider").disabled = off;
  document.querySelectorAll("#tune-rumble-presets button").forEach((b) => {
    b.disabled = off;
  });
  $("tune-rumble-test-btn").disabled = off;
  $("tune-rumble-save-btn").disabled = off;
  $("tune-rumble-reset-btn").disabled = off;
}

function cancelPendingLiveRing() {
  if (state.tuneSendTimer) {
    clearTimeout(state.tuneSendTimer);
    state.tuneSendTimer = null;
  }
  state.tunePendingPct = null;
}

function setBusy(busy) {
  state.busy = busy;
  const noHid = !("hid" in navigator);
  document.querySelectorAll(".job").forEach((b) => { b.disabled = busy || noHid; });
  $("connect-btn").disabled = busy || noHid;
  $("read-btn").disabled = busy || noHid || !state.pad;
  $("tune-connect-btn").disabled = busy || noHid;
  $("backups-open-btn").disabled = busy || noHid;
  $("backup-card")?.classList.toggle("is-inactive", noHid);
  syncReviewState();
  syncTuneButtons();
  syncDongleButtons();
}

function syncReviewState() {
  const noHid = !("hid" in navigator);
  const noBackup = Boolean(state.backupsReady && !state.activeBackup);
  const noBoot = !state.deviceInfo;
  const lock = noHid || noBackup || noBoot;
  const off = state.busy || lock;
  const optCard = $("options-card");
  if (optCard) optCard.classList.toggle("is-inactive", lock);
  document.querySelectorAll("#opt-variant button, #opt-xbox button, #opt-ring-presets button").forEach((b) => {
    b.disabled = off;
  });
  $("opt-ring-slider").disabled = off;
  const appleEl = $("opt-apple-133hz");
  if (appleEl) appleEl.disabled = off;
  const revCard = $("review-card");
  if (revCard) revCard.classList.toggle("is-inactive", lock);
  $("opt-recover").disabled = off;
  $("dry-run-btn").disabled = off;
  $("install-btn").disabled = off;
  $("download-patched-btn").disabled = off;
  $("restore-dry-btn").disabled = off;
  const restoreBtn = $("restore-btn");
  restoreBtn.disabled = off;
  restoreBtn.className = lock ? "btn secondary job" : "btn danger job";
  if (lock) {
    $("install-btn").className = "btn primary job";
  }
  const connectBtn = $("connect-btn");
  if (connectBtn) {
    connectBtn.className = noBoot ? "btn warn" : "btn primary";
  }
}

function syncDongleButtons() {
  const noHid = !("hid" in navigator);
  $("dongle-card")?.classList.toggle("is-inactive", noHid);
  const connectBtn = $("dongle-connect-btn");
  connectBtn.disabled = state.busy || noHid;
  connectBtn.className = state.donglePad ? "btn primary" : "btn warn";
  const rfToggle = $("dongle-rf-toggle");
  if (rfToggle) {
    rfToggle.disabled = state.busy || noHid;
    rfToggle.checked = state.dongleRf;
  }
  $("dongle-force").disabled = state.busy || noHid;
  const info = state.dongleInfo;
  const ready = !state.busy && Boolean(state.donglePad && info && info.pid === DONGLE_LOGICAL_PID && info.bootSha === DONGLE_BOOTLOADER_SHA256 && info.metaOk && info.stagingOk);
  const patchBtn = $("dongle-install-btn");
  const restoreBtn = $("dongle-restore-btn");
  if (!state.donglePad || !info) {
    patchBtn.textContent = "Patch";
    patchBtn.disabled = true;
    patchBtn.className = "btn secondary";
    restoreBtn.disabled = true;
    restoreBtn.className = "btn secondary";
  } else {
    const isStock = info.mode === "stock";
    const targetMatches = state.dongleRf ? info.mode === "125hz+rf" : info.mode === "125hz";
    const rfBlocked = state.dongleRf && !info.targetRf;
    patchBtn.textContent = targetMatches ? "Up to Date" : "Patch";
    patchBtn.disabled = !ready || rfBlocked || targetMatches;
    patchBtn.className = (!ready || rfBlocked || targetMatches) ? "btn secondary" : "btn warn";
    restoreBtn.disabled = !ready || isStock;
    restoreBtn.className = !ready || isStock ? "btn secondary" : "btn danger";
  }
}

function renderDongleInfo() {
  updateHeroArt();
  const chips = $("dongle-chips");
  const note = $("dongle-note");
  const info = state.dongleInfo;
  if (!info) {
    chips.hidden = true;
    chips.innerHTML = "";
    note.textContent = "Raises Switch Pro polling (62.5 → 125 Hz) and fixes stick center on the 2.4G receiver";
    syncDongleButtons();
    return;
  }
  chips.hidden = false;
  chips.innerHTML = "";
  addChip(chips, `PID 0x${info.pid.toString(16).padStart(4, "0")}`, info.pid === DONGLE_LOGICAL_PID ? "ok" : "warn");
  addChip(chips, info.bootSha === DONGLE_BOOTLOADER_SHA256 ? "Bootloader OK" : "Bootloader mismatch", info.bootSha === DONGLE_BOOTLOADER_SHA256 ? "ok" : "warn");
  addChip(chips, info.metaOk ? "Metadata OK" : "Update pending", info.metaOk ? "ok" : "warn");
  addChip(chips, info.stagingOk ? "Staging v1.06 OK" : "Staging mismatch", info.stagingOk ? "ok" : "warn");
  if (info.mode === "125hz+rf") {
    addChip(chips, "125 Hz · Combined RF", "ok");
    note.textContent = state.dongleRf
      ? "Dongle runs 125 Hz Switch Pro, stick center fix, Square buttons, and Combined RF. Unplug and replug if still in bootloader mode"
      : "Combined RF disabled — click Patch to switch back to standard 125 Hz";
  } else if (info.mode === "125hz") {
    addChip(chips, "125 Hz · Center fix", "ok");
    note.textContent = state.dongleRf
      ? (info.targetRf
        ? "Ready to add Combined RF packets on top of 125 Hz Switch Pro"
        : `Combined RF patch unavailable: ${info.rfError || "missing patch file"}`)
      : "Dongle runs 125 Hz Switch Pro with stick center fix and Square buttons. Unplug and replug if still in bootloader mode";
  } else if (info.mode === "125hz-old") {
    addChip(chips, "125 Hz (old patch)", "warn");
    note.textContent = state.dongleRf
      ? "Older 125 Hz patch found — click Patch to add the stick center fix, Square buttons, and Combined RF"
      : "Older 125 Hz patch found — click Patch to update";
  } else if (info.mode === "stock") {
    addChip(chips, "Stock v1.06 (62.5 Hz)", "");
    note.textContent = state.dongleRf
      ? (info.targetRf
        ? "Verified stock v1.06 dongle ready for 125 Hz Switch Pro, stick center fix, Square buttons, and Combined RF"
        : `Combined RF patch unavailable: ${info.rfError || "missing patch file"}`)
      : "Verified stock v1.06 dongle ready for 125 Hz Switch Pro, stick center fix, and Square buttons";
  } else if (info.recognized) {
    addChip(chips, "125 Hz (old patch)", "warn");
    note.textContent = state.dongleRf
      ? "Older v1.06 patch found — click Patch to update with Square buttons and Combined RF"
      : "Older v1.06 patch found — click Patch to update";
  } else {
    addChip(chips, "Other firmware", "warn");
    note.textContent = "Installed app is not stock or patched v1.06. Enable recovery only if recovering an interrupted flash";
  }
  syncDongleButtons();
}

function fullDongleMatches(installed, imageBytes) {
  for (let addr = DONGLE_APP_START; addr < DONGLE_ERASE_END; addr += SECTOR_SIZE) {
    const want = expectedDongleSectorBytes(imageBytes, addr);
    const off = addr - DONGLE_APP_START;
    if (!bytesEqual(installed.subarray(off, off + SECTOR_SIZE), want)) {
      return false;
    }
  }
  return true;
}

async function fetchDongleRfPatch() {
  if (state.dongleRfPatch) return state.dongleRfPatch;
  const urls = [
    "./dist/u2w-dongle-v1.06-combined-rf.patch.json",
    "../dist/u2w-dongle-v1.06-combined-rf.patch.json",
  ];
  let lastErr = null;
  for (const url of urls) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const doc = await res.json();
      state.dongleRfPatch = doc;
      return doc;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`Could not load u2w-dongle-v1.06-combined-rf.patch.json (${lastErr?.message || "network error"})`);
}

async function readDongleState() {
  if (!state.donglePad) throw new Error("Connect dongle first");
  state.dongleInfo = null;
  renderDongleInfo();
  setStatus("Reading 2.4G dongle", "busy", 0);
  const pid = await state.donglePad.identify();
  log(`dongle identify: logical PID 0x${pid.toString(16).padStart(4, "0")}`);
  if (pid === LOGICAL_PID) {
    throw new Error("Connected device is the controller (0x6012). Use Connect Bootloader above.");
  }
  if (pid !== DONGLE_LOGICAL_PID) {
    throw new Error(`Unsupported dongle PID 0x${pid.toString(16).padStart(4, "0")} (expected 0x6013)`);
  }

  const total = DONGLE_APP_START + METADATA_LEN + DONGLE_IMAGE_SIZE + (DONGLE_ERASE_END - DONGLE_APP_START);
  let done = 0;

  const boot = await state.donglePad.readRange(0, DONGLE_APP_START, (d) => {
    setStatus("Reading dongle bootloader", "busy", ((done + d) / total) * 100);
  });
  done += DONGLE_APP_START;
  const bootSha = await sha256Hex(boot);
  log(`dongle bootloader SHA-256: ${bootSha}`);

  const meta = await state.donglePad.readRange(DONGLE_METADATA_START, METADATA_LEN);
  done += METADATA_LEN;
  let metaOk = true;
  let metaMsg = "OK";
  try {
    validateUpdateMetadata(meta, DONGLE_METADATA_START);
  } catch (err) {
    metaOk = false;
    metaMsg = err.message;
  }

  const stock = await state.donglePad.readRange(DONGLE_STAGING_START, DONGLE_IMAGE_SIZE, (d) => {
    setStatus("Reading dongle staging copy", "busy", ((done + d) / total) * 100);
  });
  done += DONGLE_IMAGE_SIZE;
  const stagingSha = await sha256Hex(stock);
  const stagingOk = stagingSha === DONGLE_STOCK_IMAGE_SHA256;
  log(`dongle staging SHA-256: ${stagingSha}`);

  const installed = await state.donglePad.readRange(DONGLE_APP_START, DONGLE_ERASE_END - DONGLE_APP_START, (d) => {
    setStatus("Reading dongle app", "busy", ((done + d) / total) * 100);
  });
  const curApp = installed.slice(0, DONGLE_IMAGE_SIZE);
  const curSha = await sha256Hex(curApp);
  log(`dongle app SHA-256: ${curSha}`);

  let target125 = null;
  let target125Sha = null;
  let targetRf = null;
  let targetRfSha = null;
  let rfError = null;
  let mode = "other";
  let recognized = false;
  if (stagingOk) {
    target125 = await buildDongle125HzImage(stock);
    target125Sha = await sha256Hex(target125);
    const old125 = buildDongleLegacy125HzImage(stock);
    try {
      const rfDoc = await fetchDongleRfPatch();
      const builtRf = await buildDongleRfImage(stock, rfDoc, true);
      targetRf = builtRf.full;
      targetRfSha = rfDoc.patched_sha256;
    } catch (err) {
      rfError = err.message;
      log(`dongle Combined RF patch unavailable: ${rfError}`);
    }
    if (targetRf && fullDongleMatches(installed, targetRf)) {
      mode = "125hz+rf";
      recognized = true;
    } else if (fullDongleMatches(installed, target125)) {
      mode = "125hz";
      recognized = true;
    } else if (fullDongleMatches(installed, stock)) {
      mode = "stock";
      recognized = true;
    } else if (fullDongleMatches(installed, old125)) {
      mode = "125hz-old";
      recognized = true;
    } else {
      recognized = bytesEqual(curApp, stock) || bytesEqual(stripDonglePatches(curApp), stock);
    }
  }

  state.dongleInfo = {
    pid, bootSha, metaOk, metaMsg, stagingOk, stock, installed, curSha,
    target125, target125Sha, targetRf, targetRfSha, rfError, mode, recognized,
  };
  if (mode === "125hz+rf") {
    state.dongleRf = true;
  }
  renderDongleInfo();
  setStatus("Dongle ready", "ok", null);
  return state.dongleInfo;
}

async function runDongleFlash(isRestore) {
  const info = state.dongleInfo || await readDongleState();
  if (info.pid !== DONGLE_LOGICAL_PID) throw new Error(`Wrong dongle PID 0x${info.pid.toString(16)}`);
  if (info.bootSha !== DONGLE_BOOTLOADER_SHA256) throw new Error("Dongle bootloader SHA-256 mismatch — aborting");
  if (!info.metaOk) throw new Error(info.metaMsg);
  if (!info.stagingOk || !info.target125) {
    throw new Error("Dongle staging slot 0x13000 does not match stock v1.06 — aborting");
  }
  const useRf = !isRestore && state.dongleRf;
  if (useRf && !info.targetRf) {
    throw new Error(`Combined RF patch unavailable: ${info.rfError || "missing patch file"}`);
  }
  const force = $("dongle-force").checked;
  if (!info.recognized && !force) {
    throw new Error("Installed dongle app is not v1.06 (stock or patched). Enable recovery checkbox only if recovering an interrupted flash.");
  }

  const target = isRestore ? info.stock : (useRf ? info.targetRf : info.target125);
  const dirty = [];
  for (let addr = DONGLE_APP_START; addr < DONGLE_ERASE_END; addr += SECTOR_SIZE) {
    const want = expectedDongleSectorBytes(target, addr);
    const off = addr - DONGLE_APP_START;
    if (!bytesEqual(info.installed.subarray(off, off + SECTOR_SIZE), want)) {
      dirty.push({ addr, want });
    }
  }
  if (dirty.length === 0) {
    log("Dongle flash already matches target image; nothing to write.");
    setStatus("Dongle already up to date", "ok", null);
    return;
  }

  const ordered = [
    ...dirty.filter((s) => s.addr !== DONGLE_APP_START),
    ...dirty.filter((s) => s.addr === DONGLE_APP_START),
  ];

  const actionLabel = isRestore
    ? "Restore stock v1.06 (62.5 Hz)?"
    : useRf
      ? "Install 125 Hz + Combined RF?"
      : "Install 125 Hz Switch Pro patch?";
  const modeTags = isRestore
    ? ["62.5 Hz stock"]
    : ["125 Hz Switch Pro", "Stick center fix", ...(useRf ? ["Combined RF"] : [])];
  const ok = await confirmModal(
    actionLabel,
    `This will erase, write, and verify ${ordered.length} dongle sector(s) in [0x5000, 0xf000). Keep the 2.4G receiver plugged in.`,
    [
      ...modeTags,
      `${ordered.length} sector(s)`,
      ...(force && !info.recognized ? ["Recovery"] : []),
    ],
    isRestore ? "Restore Dongle" : "Install Patch"
  );
  if (!ok) {
    setStatus("Cancelled", "ok", null);
    return;
  }

  for (let i = 0; i < ordered.length; i++) {
    const { addr, want } = ordered[i];
    const basePct = (i / ordered.length) * 100;
    const span = 100 / ordered.length;
    log(`dongle sector 0x${addr.toString(16)}: erasing`);
    setStatus(`Erasing dongle 0x${addr.toString(16)}`, "busy", basePct);
    await state.donglePad.eraseSector(addr);

    let end = want.length;
    while (end > 0 && want[end - 1] === 0xff) end--;
    // Write the chunk containing the Telink checksum (0xed74) last so an interrupted write
    // never leaves a valid checksum without its tail code.
    const writeOffs = orderDongleWriteOffsets(end, addr, WRITE_CHUNK);
    for (let j = 0; j < writeOffs.length; j++) {
      const off = writeOffs[j];
      await state.donglePad.writeChunk(addr + off, want.subarray(off, Math.min(end, off + WRITE_CHUNK)));
      if ((j % 8) === 0 || j + 1 === writeOffs.length) {
        setStatus(`Writing dongle 0x${addr.toString(16)}`, "busy", basePct + ((j + 1) / Math.max(1, writeOffs.length)) * span * 0.8);
      }
    }

    const got = await state.donglePad.readRange(addr, SECTOR_SIZE);
    if (!bytesEqual(got, want)) {
      throw new Error(`Dongle verification failed at sector 0x${addr.toString(16)}`);
    }
    log(`dongle sector 0x${addr.toString(16)}: OK`);
  }

  await readDongleState();
  log(`SUCCESS: ${ordered.length} dongle sector(s) flashed and verified. Unplug and replug the dongle.`);
  setStatus("Dongle updated — unplug and replug", "ok", 100);
}

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    const old = btn.textContent;
    btn.textContent = "Copied!";
    setTimeout(() => { btn.textContent = old; }, 1200);
  } catch (err) {
    log(`Clipboard copy failed: ${err.message}`);
    setStatus("Clipboard copy blocked by browser", "err", null);
  }
}

function downloadBytes(name, bytes) {
  const blob = new Blob([bytes], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function fetchPatch(variant) {
  if (state.patchCache.has(variant)) return state.patchCache.get(variant);
  const urls = [`./dist/u2w-v1.10-${variant}.patch.json`, `../dist/u2w-v1.10-${variant}.patch.json`];
  let lastErr = null;
  for (const url of urls) {
    try {
      const resp = await fetch(url, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const doc = await resp.json();
      state.patchCache.set(variant, doc);
      return doc;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`Could not load patch JSON for ${variant}: ${lastErr?.message || lastErr}`);
}

function updateRingOrb(pct) {
  const orb = $("ring-orb");
  const clamped = Math.max(0, Math.min(100, pct));
  const alpha = clamped / 100;
  orb.style.borderColor = `rgba(255, 255, 255, ${0.08 + alpha * 0.87})`;
  orb.style.boxShadow = alpha > 0 ? `0 0 ${8 + alpha * 24}px rgba(255, 255, 255, ${alpha * 0.55})` : "none";
}

function updateTuneUi() {
  const info = state.tuneInfo;
  const connected = Boolean(state.tunePad && info);
  const chips = $("tune-chips");
  const pill = $("tune-mode-pill");
  const saveState = $("tune-save-state");

  syncTuneButtons();

  if (!connected) {
    $("tune-title").textContent = "Live Tuning";
    $("tune-note").innerHTML = "Requires custom firmware. Connect in D-Input mode (hold <strong>B</strong> + USB), then click <strong>Connect Controller</strong>";
    chips.hidden = true;
    pill.textContent = "Preview only";
    saveState.innerHTML = `Dragging previews live. Save stores it on the controller across reboots <span class="info-tip" tabindex="0" aria-label="About live preview and saving"><span class="info-trigger qmark">?</span><span class="info-popover" role="tooltip">Moving the slider updates RAM only (zero flash wear). Clicking <b>Save to Controller</b> writes to persistent controller settings (shared across USB, 2.4 GHz, and Bluetooth)</span></span>`;
    $("tune-rumble-pill").textContent = "Preview only";
    $("tune-rumble-label").textContent = `${state.tuneRumblePct}%`;
    $("tune-rumble-state").innerHTML = `Scales Switch 1/2, Xbox &amp; D-Input rumble in 2% steps <span class="info-tip" tabindex="0" aria-label="About rumble scaling"><span class="info-trigger qmark">?</span><span class="info-popover" role="tooltip">Save stores your preferred strength in persistent controller settings across reboots. Stock XInput and 2.4 GHz firmware rumble are not scaled yet</span></span>`;
    updateRingOrb(state.tunePreviewPct);
    $("tune-ring-label").textContent = `${state.tunePreviewPct}% PWM`;
    updateBadge();
    return;
  }

  const rumbleLiveDirty = info.activeRumblePct !== info.savedRumblePct;
  const rumblePending = state.tuneRumblePct !== info.savedRumblePct;
  $("tune-rumble-pill").textContent = rumblePending
    ? "Unsaved change"
    : rumbleLiveDirty
      ? "Unsaved live preview"
      : "Synced with flash";
  $("tune-rumble-label").textContent = `${state.tuneRumblePct}%`;
  $("tune-rumble-state").textContent = rumblePending
    ? `Selected ${state.tuneRumblePct}% (saved ${info.savedRumblePct}%). Save to persist.`
    : rumbleLiveDirty
      ? `Live ${info.activeRumblePct}% (saved ${info.savedRumblePct}%). Save to persist.`
      : `Saved: ${info.savedRumblePct}%. Applies to Switch 1/2, Xbox & D-Input.`;

  const varName = info.variant === 1
    ? "Switch 1 Pro"
    : info.variant === 2
      ? "Switch 2 Pro"
      : info.variant === 3
        ? "Unified (NS1 + NS2)"
        : `Variant ${info.variant}`;
  const xboxName = XBOX_CODE_NAMES[info.xboxProfile] || "";
  const wiredName = info.wiredMode === 2
    ? (info.variant === 1 ? "Switch 1" : "Switch 2")
    : (WIRED_MODE_NAMES[info.wiredMode] || `Mode ${info.wiredMode}`);
  const btName = info.btMode === 0
    ? (info.variant === 1 ? "Switch 1" : "Switch 2")
    : info.btMode === 1
      ? "Stock 8BitDo"
      : info.btMode === 2
        ? (xboxName ? `Xbox ${xboxName}` : "Xbox")
        : info.btMode === 3
          ? "Switch 1"
          : `Mode ${info.btMode}`;
  const slotName = SLOT_NAMES[info.btSlot] || `Slot ${info.btSlot}`;
  const savedHr = decodeHomeRingCfg(info.savedHrCfg);
  const activeHr = decodeHomeRingCfg(info.activeHrCfg);
  const hrSupported = ((info.features ?? 1) & 1) !== 0;
  const dirty = hrSupported && info.activeHrCfg !== info.savedHrCfg;

  $("tune-title").textContent = xboxName ? `Connected — ${varName} · ${xboxName}` : `Connected — ${varName}`;
  $("tune-note").textContent = "Wired D-Input active. Changes apply over USB without reflashing";
  pill.textContent = !hrSupported ? "Stock GPIO (disabled)" : dirty ? "Unsaved live preview" : "Synced with flash";

  chips.hidden = false;
  chips.innerHTML = "";
  addChip(chips, `USB: ${wiredName}`, "ok");
  addChip(chips, `BT slot: ${slotName} (${btName})`);
  if (info.batteryPct !== null && info.batteryPct <= 100) addChip(chips, `Battery: ${info.batteryPct}%`, "ok");
  if (!hrSupported) {
    addChip(chips, "Ring: Stock GPIO");
  } else if (dirty) {
    addChip(chips, `Ring saved: ${savedHr.label}`, "warn");
    addChip(chips, `Ring live: ${activeHr.label}`, "warn");
  } else {
    addChip(chips, `Ring: ${savedHr.label}`, "ok");
  }
  if (rumbleLiveDirty) {
    addChip(chips, `Rumble saved: ${info.savedRumblePct}%`, "warn");
    addChip(chips, `Rumble live: ${info.activeRumblePct}%`, "warn");
  } else if (rumblePending) {
    addChip(chips, `Rumble: ${info.savedRumblePct}% → ${state.tuneRumblePct}%`, "warn");
  } else {
    addChip(chips, `Rumble: ${info.savedRumblePct}%`, "ok");
  }

  saveState.textContent = !hrSupported
    ? "Flashed with Stock GPIO. Reflash with PWM to enable live dimming."
    : dirty
      ? `Live ${activeHr.label} (saved ${savedHr.label}). Save to persist.`
      : savedHr.mode === "default"
        ? "Using flash default. Move slider to preview a live override."
        : `Saved override: ${savedHr.label}. Persists across reboots.`;

  $("tune-ring-label").textContent = `${state.tunePreviewPct}% PWM`;
  updateRingOrb(state.tunePreviewPct);
  updateBadge();
}

function syncRangeFill(el) {
  if (!el) return;
  const min = Number(el.min || 0);
  const max = Number(el.max || 100);
  const val = Number(el.value || 0);
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  el.style.setProperty("--range-pct", `${Math.max(0, Math.min(100, pct))}%`);
}

function updateRingAndReview() {
  const hr = parseHomeRingOption(state.homeRing);
  $("opt-ring-label").textContent = hr.mode === "stock" ? "Stock GPIO (100%)" : `${hr.label} PWM`;
  if (!state.tunePad) {
    const pct = hr.mode === "stock" ? 100 : Math.round((hr.ticks / 10000) * 100);
    state.tunePreviewPct = pct;
    const tuneEl = $("tune-ring-slider");
    tuneEl.value = String(pct);
    syncRangeFill(tuneEl);
    setToggleGroup("#tune-ring-presets button", "ring", pct);
    updateRingOrb(pct);
    $("tune-ring-label").textContent = `${pct}% PWM`;
  }
  updateReviewSummary();
}

function formatVariantShort(v) {
  return v === "unified" ? "Unified (NS1 + NS2)" : v === "switch2" ? "Switch 2 Pro" : v === "switch1" ? "Switch 1 Pro" : "Unknown";
}

function formatXboxShort(x) {
  return x === "series" ? "Series X|S" : x === "elite" ? "Elite 2" : x === "elite-legacy" ? "Elite 2 Legacy" : "Unknown";
}

function setOptionDiff(id, cur, next) {
  const el = $(id);
  if (!el) return;
  if (!cur) {
    el.hidden = true;
    el.className = "opt-diff";
    el.textContent = "";
    return;
  }
  const changed = cur !== next;
  el.hidden = false;
  el.className = changed ? "opt-diff changed" : "opt-diff";
  el.textContent = changed ? `Changed (was ${cur})` : "Current";
}

function preselectFromInstalled(cfg) {
  if (!cfg || cfg.kind === "stock") return;
  if (cfg.variant === "switch1" || cfg.variant === "switch2" || cfg.variant === "unified") {
    state.variant = cfg.variant;
    setToggleGroup("#opt-variant button", "value", state.variant);
  }
  if (cfg.xbox === "series" || cfg.xbox === "elite" || cfg.xbox === "elite-legacy") {
    state.xbox = cfg.xbox;
    setToggleGroup("#opt-xbox button", "value", state.xbox);
  }
  if (cfg.homeRingMode === "stock") {
    state.homeRing = "stock";
    setToggleGroup("#opt-ring-presets button", "ring", "stock");
  } else if (cfg.homeRingMode === "pwm" && typeof cfg.homeRingPct === "number") {
    const pct = String(Math.round(cfg.homeRingPct));
    state.homeRing = pct;
    const optEl = $("opt-ring-slider");
    optEl.value = pct;
    syncRangeFill(optEl);
    setToggleGroup("#opt-ring-presets button", "ring", pct);
  }
  if (typeof cfg.apple133hz === "boolean") {
    state.apple133hz = cfg.apple133hz;
    const appleEl = $("opt-apple-133hz");
    if (appleEl) appleEl.checked = state.apple133hz;
  }
  updateRingAndReview();
}

function updateReviewSummary() {
  syncReviewState();
  const hr = parseHomeRingOption(state.homeRing);
  const xboxLabels = {
    series: "Series X|S (045e:0b13)",
    elite: "Elite 2 (045e:0b22)",
    "elite-legacy": "Elite 2 Legacy (045e:0b05)",
  };
  const info = state.deviceInfo;
  const cfg = info?.installedCfg || null;
  const isCustom = Boolean(cfg && cfg.kind !== "stock");
  const nextVariantLabel = formatVariantShort(state.variant);
  const nextXboxLabel = formatXboxShort(state.xbox);
  const nextHrLabel = hr.mode === "stock" ? "Stock GPIO" : `${hr.label} PWM`;

  const curVariant = isCustom && cfg.variant ? formatVariantShort(cfg.variant) : null;
  const curXbox = isCustom && cfg.xbox ? formatXboxShort(cfg.xbox) : null;
  const curHr = isCustom && cfg.homeRingMode !== "unknown" ? cfg.homeRingLabel : null;
  const curApple = isCustom && typeof cfg.apple133hz === "boolean" ? (cfg.apple133hz ? "133 Hz (0x03C2)" : "Off (0x03C4)") : null;
  const nextAppleLabel = state.apple133hz ? "133 Hz (0x03C2)" : "Off (0x03C4)";

  setOptionDiff("diff-variant", curVariant, nextVariantLabel);
  setOptionDiff("diff-xbox", curXbox, nextXboxLabel);
  setOptionDiff("diff-ring", curHr, nextHrLabel);
  setOptionDiff("diff-apple", curApple, nextAppleLabel);

  const heading = $("changes-heading");
  const empty = $("changes-empty");
  const ul = $("review-summary");

  const installBtn = $("install-btn");
  const locked = Boolean(state.backupsReady && !state.activeBackup) || !info;
  const setInstallMode = (mode) => {
    // mode: "inactive" (green), "anyway" (up-to-date, green), "default"/"changed" (needs flash, amber)
    installBtn.textContent = mode === "anyway" ? "Install Anyway" : "Install Firmware";
    if (locked || mode === "inactive" || mode === "anyway") {
      installBtn.className = "btn primary job";
    } else {
      installBtn.className = "btn warn job";
    }
  };

  if (!info) {
    setInstallMode("inactive");
    heading.textContent = "Changes";
    empty.hidden = false;
    empty.textContent = "Connect in Bootloader mode to preview changes";
    ul.hidden = true;
    ul.innerHTML = "";
    return;
  }

  empty.hidden = true;
  ul.hidden = false;
  heading.textContent = isCustom ? "Changes" : "Will install";

  const items = [];
  const variantDetail = state.variant === "unified"
    ? "Unified (A = Switch 2, B = Stock, X = Xbox, Y = Switch 1)"
    : state.variant === "switch2"
      ? "Switch 2 Pro (057e:2069)"
      : "Switch 1 Pro (057e:2009)";
  if (isCustom) {
    if (curVariant && curVariant !== nextVariantLabel) {
      items.push({ text: `Switch: ${curVariant} → ${nextVariantLabel}` });
    } else if (!curVariant) {
      items.push({ text: `Switch: ${variantDetail}` });
    }
    if (curXbox && curXbox !== nextXboxLabel) {
      items.push({ text: `Xbox: ${curXbox} → ${xboxLabels[state.xbox] || nextXboxLabel}` });
    } else if (!curXbox) {
      items.push({ text: `Xbox: ${xboxLabels[state.xbox] || nextXboxLabel}` });
    }
    if (curHr && curHr !== nextHrLabel) {
      items.push({ text: `Home Ring: ${curHr} → ${nextHrLabel}` });
    } else if (!curHr) {
      items.push({ text: `Home Ring: ${nextHrLabel}` });
    }
    if (curApple && curApple !== nextAppleLabel) {
      items.push({ text: `Apple 133 Hz: ${curApple} → ${nextAppleLabel}` });
    }
    if (cfg.kind === "older") {
      items.push({ text: "Build: update to latest release" });
    }
    if (items.length === 0) {
      setInstallMode("anyway");
      items.push({ text: "No changes — matches installed build.", cls: "no-changes" });
    } else {
      setInstallMode("changed");
    }
  } else {
    setInstallMode("default");
    items.push({ text: `Switch: ${variantDetail}` });
    items.push({ text: `Xbox: ${xboxLabels[state.xbox] || nextXboxLabel}` });
    items.push({ text: `Home Ring: ${nextHrLabel}` });
    if (state.apple133hz) items.push({ text: "Apple 133 Hz: On (BLE 0x03C2)" });
  }

  ul.innerHTML = "";
  for (const item of items) {
    const li = document.createElement("li");
    if (item.cls) li.className = item.cls;
    li.textContent = item.text;
    ul.appendChild(li);
  }
}

function applyBackupBtn(hasBackup) {
  const btn = $("backup-btn");
  if (!btn) return;
  if (hasBackup) {
    btn.className = "btn backup-loaded job";
    btn.textContent = "Loaded stock backup";
  } else {
    btn.className = "btn warn job";
    btn.textContent = "Back Up";
  }
}

function updateBackupStatus() {
  const hasBackup = Boolean(state.activeBackup);
  try { localStorage.setItem("u2w_has_backup", hasBackup ? "1" : "0"); } catch {}
  applyBackupBtn(hasBackup);
}

function renderDeviceInfo() {
  const info = state.deviceInfo;
  const chips = $("fw-chips");
  const kv = $("details-kv");
  updateBadge();
  updateHeroArt();
  if (!info) {
    $("fw-title").textContent = getFirmwareDisconnectedTitle();
    $("fw-note").innerHTML = `Power off, hold <strong>LB + RB</strong>, and plug in USB to enter boot mode <span class="info-tip" tabindex="0" aria-label="Bootloader USB ID"><span class="info-trigger qmark">?</span><span class="info-popover" role="tooltip">Bootloader enumerates as USB HID <code>2dc8:3208</code>. Close Steam or 8BitDo software if it cannot open</span></span>`;
    chips.hidden = true;
    kv.innerHTML = "<div><dt>Device</dt><dd>Not read yet</dd></div>";
    return;
  }
  const isStock = info.curSha === STOCK_IMAGE_SHA256;
  $("fw-title").textContent = info.pid !== LOGICAL_PID
    ? `Unsupported PID 0x${info.pid.toString(16)}`
    : isStock
      ? "Ultimate 2 Wireless — Stock v1.10"
      : "Ultimate 2 Wireless — Custom v1.10";
  $("fw-note").textContent = isStock
    ? "Verified stock v1.10 bootloader, metadata, and app."
    : "Custom firmware detected. Use your stock v1.10 backup to update or restore.";

  chips.hidden = false;
  chips.innerHTML = "";
  addChip(chips, `PID 0x${info.pid.toString(16).padStart(4, "0")}`, info.pid === LOGICAL_PID ? "ok" : "warn");
  addChip(chips, info.bootSha === BOOTLOADER_SHA256 ? "Bootloader OK" : "Bootloader mismatch", info.bootSha === BOOTLOADER_SHA256 ? "ok" : "warn");
  addChip(chips, info.metaOk ? "Metadata OK" : "Metadata error", info.metaOk ? "ok" : "warn");
  const cfg = info.installedCfg;
  if (isStock) {
    addChip(chips, "Stock v1.10", "ok");
  } else if (cfg && cfg.kind !== "stock") {
    if (cfg.variant) addChip(chips, formatVariantShort(cfg.variant), cfg.kind === "exact" ? "ok" : "");
    if (cfg.xbox) addChip(chips, formatXboxShort(cfg.xbox), cfg.kind === "exact" ? "ok" : "");
    if (cfg.homeRingLabel) addChip(chips, `Ring: ${cfg.homeRingLabel}`, cfg.kind === "exact" ? "ok" : "");
    if (cfg.apple133hz) addChip(chips, "Apple 133 Hz", "ok");
    if (cfg.kind === "exact") addChip(chips, "Latest build", "ok");
    else if (cfg.kind === "older") addChip(chips, "Older build", "warn");
  } else {
    addChip(chips, "Modified app");
  }

  const rows = [
    ["Logical PID", `0x${info.pid.toString(16).padStart(4, "0")}`],
    ["Bootloader SHA-256", info.bootSha],
    ["Update Metadata", info.metaOk ? "OK (idle)" : info.metaMsg],
    ["App SHA-256", info.curSha],
    ["Tail [0x28800, 0x2b000)", info.hasTail ? "Contains .cave_ext data" : "Erased (0xff)"],
  ];
  if (cfg && cfg.kind !== "stock") {
    rows.push(["Detected Variant", cfg.variant ? formatVariantShort(cfg.variant) : "Unknown"]);
    rows.push(["Detected Xbox Profile", cfg.xbox ? formatXboxShort(cfg.xbox) : "Unknown"]);
    rows.push(["Detected Home Ring", cfg.homeRingLabel]);
    if (typeof cfg.apple133hz === "boolean") {
      rows.push(["Apple 133 Hz (0x03C2)", cfg.apple133hz ? "Enabled" : "Disabled (0x03C4)"]);
    }
    rows.push(["Build Match", cfg.kind === "exact" ? "Matches latest dist" : "Older / custom build"]);
  }
  kv.innerHTML = "";
  for (const [k, v] of rows) {
    const div = document.createElement("div");
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = k;
    dd.textContent = v;
    div.append(dt, dd);
    kv.appendChild(div);
  }
}

async function readDeviceState({ quiet = false } = {}) {
  if (!state.pad) throw new Error("Connect bootloader first");
  if (!quiet) setStatus("Reading controller info", "busy", 0);
  const pid = await state.pad.identify();
  log(`identify: logical PID 0x${pid.toString(16).padStart(4, "0")}`);
  if (pid === DONGLE_LOGICAL_PID) {
    throw new Error("Connected device is the 2.4G dongle (0x6013). Use the 2.4G Dongle card below.");
  }
  if (pid !== LOGICAL_PID) {
    throw new Error(`Unsupported logical PID 0x${pid.toString(16).padStart(4, "0")} (expected 0x6012)`);
  }

  const totalBytes = APP_START + METADATA_LEN + (ERASE_END - APP_START);
  let baseDone = 0;

  const bootRegion = await state.pad.readRange(0, APP_START, (d) => {
    if (!quiet) setStatus("Reading bootloader", "busy", ((baseDone + d) / totalBytes) * 100);
  });
  baseDone += APP_START;
  const bootSha = await sha256Hex(bootRegion);
  log(`bootloader SHA-256: ${bootSha}`);

  const metaRegion = await state.pad.readRange(METADATA_START, METADATA_LEN);
  baseDone += METADATA_LEN;
  let metaOk = true;
  let metaMsg = "OK";
  try {
    validateUpdateMetadata(metaRegion);
  } catch (err) {
    metaOk = false;
    metaMsg = err.message;
  }

  const appAndTail = await state.pad.readRange(APP_START, ERASE_END - APP_START, (d) => {
    if (!quiet) setStatus("Reading app & tail", "busy", ((baseDone + d) / totalBytes) * 100);
  });
  const curApp = appAndTail.slice(0, IMAGE_SIZE);
  const curTail = appAndTail.slice(IMAGE_SIZE);
  const curSha = await sha256Hex(curApp);
  const hasTail = !isAllBytes(curTail, 0xff);
  log(`app SHA-256: ${curSha}${hasTail ? " (tail has .cave_ext data)" : ""}`);

  let installedCfg = null;
  if (curSha === STOCK_IMAGE_SHA256 && !hasTail) {
    installedCfg = { kind: "stock" };
  } else {
    try {
      const [sw1Doc, sw2Doc, uniDoc] = await Promise.all([
        fetchPatch("switch1"),
        fetchPatch("switch2"),
        fetchPatch("unified"),
      ]);
      const stockBytes = state.activeBackup ? new Uint8Array(state.activeBackup.bytes) : null;
      installedCfg = detectInstalledConfig(appAndTail, { switch1: sw1Doc, switch2: sw2Doc, unified: uniDoc }, stockBytes);
      log(
        `detected config: ${installedCfg.kind}` +
        (installedCfg.variant ? ` variant=${installedCfg.variant}` : "") +
        (installedCfg.xbox ? ` xbox=${installedCfg.xbox}` : "") +
        (installedCfg.homeRingLabel ? ` home-ring=${installedCfg.homeRingLabel}` : "")
      );
    } catch (err) {
      log(`Config detection skipped: ${err.message}`);
    }
  }

  const hadSameSha = state.deviceInfo && state.deviceInfo.curSha === curSha;
  state.deviceInfo = { pid, bootSha, metaOk, metaMsg, curApp, curTail, curSha, appAndTail, hasTail, installedCfg };
  if (!hadSameSha && installedCfg && installedCfg.kind !== "stock") {
    preselectFromInstalled(installedCfg);
  }
  renderDeviceInfo();
  updateReviewSummary();
  if (!quiet) setStatus("Ready", "ok", null);
  return state.deviceInfo;
}

async function resolveStockBase() {
  if (state.activeBackup) {
    return loadStockImage(state.activeBackup.bytes);
  }
  if (state.deviceInfo && state.deviceInfo.curSha === STOCK_IMAGE_SHA256) {
    return loadStockImage(state.deviceInfo.curApp);
  }
  throw new Error("No stock v1.10 backup loaded. Back up or select a .bin/.dat file in Step 1.");
}

async function runPlan(isRestore, execute) {
  const variant = state.variant;
  const xbox = state.xbox;
  const homeRing = state.homeRing;
  const recoverUnknown = $("opt-recover").checked;

  const info = state.deviceInfo || (state.pad ? await readDeviceState() : null);
  if (!info) throw new Error("Connect bootloader first");
  if (info.pid !== LOGICAL_PID) throw new Error(`Wrong PID 0x${info.pid.toString(16)}`);
  if (info.bootSha !== BOOTLOADER_SHA256) throw new Error("Bootloader SHA-256 mismatch — aborting");
  if (!info.metaOk) throw new Error(info.metaMsg);

  const stock = await resolveStockBase();
  if (info.curSha !== STOCK_IMAGE_SHA256) {
    try {
      validateAndFixImage(info.curApp, stock, { fixSums: false });
    } catch (err) {
      if (!recoverUnknown) {
        throw new Error(`${err.message} (enable recovery checkbox if recovering an interrupted flash with a verified stock backup)`);
      }
      log(`WARNING: recovery enabled; overwriting unrecognized app (${err.message})`);
    }
  } else if (!isAllBytes(info.curTail.subarray(0, OLD_TAIL), 0xff)) {
    throw new Error("Stock v1.10 has unexpected non-erased bytes in tail [0x28800, 0x29000)");
  } else if (info.hasTail) {
    log("device tail [0x29000, 0x2b000) holds data left by an earlier custom flash");
  }

  let target;
  let tail;
  if (isRestore) {
    target = stock;
    tail = new Uint8Array(0);
  } else {
    const doc = await fetchPatch(variant);
    const res = await applyPatchObject(stock, doc, { xbox }, homeRing, state.apple133hz);
    target = res.image;
    tail = res.tail;
  }

  const targetSha = await sha256Hex(target);
  const flashLen = target.length + tail.length;
  const order = [];
  for (let addr = APP_START + SECTOR_SIZE; addr < ERASE_END; addr += SECTOR_SIZE) order.push(addr);
  order.push(APP_START);

  const planned = [];
  for (const addr of order) {
    const off = addr - APP_START;
    const cur = info.appAndTail.subarray(off, off + SECTOR_SIZE);
    const exp = expectedSectorBytes(target, addr, tail);
    if (!bytesEqual(cur, exp)) planned.push(addr);
  }

  log(`target app SHA-256: ${targetSha}`);
  if (tail.length > 0) log(`target tail SHA-256: ${await sha256Hex(tail)} (${tail.length} B)`);
  log(`planned sectors (${planned.length}): ${planned.map((a) => `0x${a.toString(16)}`).join(", ") || "none"}`);

  let forceReflash = false;
  if (planned.length === 0) {
    if (!isRestore && execute) {
      forceReflash = true;
      for (const addr of order) {
        if (addr < APP_START + flashLen) planned.push(addr);
      }
      log(`Force reinstall requested: rewriting ${planned.length} sector(s) (0x5000 last)`);
    } else {
      setStatus("Already matches target image — nothing to write", "ok", null);
      return;
    }
  }
  if (!execute) {
    setStatus(`Check passed: ${planned.length} sector(s) would update`, "ok", null);
    return;
  }

  const ok = await confirmModal(
    isRestore
      ? "Restore stock U2W v1.10?"
      : forceReflash
        ? "Reinstall custom firmware anyway?"
        : "Install custom firmware?",
    `This will erase, program, and verify ${planned.length} flash sector(s). Header sector 0x5000 is written last.`,
    isRestore
      ? ["Stock v1.10", `${planned.length} sector(s)`]
      : [
        variant,
        `xbox=${xbox}`,
        `home-ring=${parseHomeRingOption(homeRing).label}`,
        ...(state.apple133hz ? ["apple-133hz"] : []),
        `${planned.length} sector(s)`,
      ],
    isRestore ? "Restore Stock" : forceReflash ? "Install Anyway" : "Write Firmware"
  );
  if (!ok) {
    setStatus("Cancelled", "ok", null);
    return;
  }

  const combined = new Uint8Array(flashLen);
  combined.set(target, 0);
  if (tail.length > 0) combined.set(tail, target.length);

  for (let idx = 0; idx < planned.length; idx++) {
    const addr = planned[idx];
    const exp = expectedSectorBytes(target, addr, tail);
    const off = addr - APP_START;
    const progLen = Math.max(0, Math.min(SECTOR_SIZE, flashLen - off));
    const pctBase = (idx / planned.length) * 90;

    setStatus(`[${idx + 1}/${planned.length}] Erasing 0x${addr.toString(16)}`, "busy", pctBase);
    log(`sector 0x${addr.toString(16)}: erasing`);
    await state.pad.eraseSector(addr);

    for (let c = 0; c < progLen; c += WRITE_CHUNK) {
      const chunk = combined.subarray(off + c, off + Math.min(c + WRITE_CHUNK, progLen));
      await state.pad.writeChunk(addr + c, chunk);
      if (c % 256 === 0) {
        setStatus(
          `[${idx + 1}/${planned.length}] Writing 0x${addr.toString(16)}`,
          "busy",
          pctBase + (c / progLen) * (80 / planned.length)
        );
      }
    }

    const got = await state.pad.readRange(addr, SECTOR_SIZE);
    if (!bytesEqual(got, exp)) {
      throw new Error(`Readback mismatch on sector 0x${addr.toString(16)}`);
    }
    log(`sector 0x${addr.toString(16)}: OK`);
  }

  setStatus("Verifying full app & tail", "busy", 92);
  const post = await state.pad.readRange(APP_START, ERASE_END - APP_START, (d, t) => {
    setStatus("Verifying full app & tail", "busy", 92 + (d / t) * 8);
  });
  if (!bytesEqual(post.subarray(0, IMAGE_SIZE), target)) {
    throw new Error("Final app readback does not match target image");
  }
  const expTail = new Uint8Array(TAIL_SIZE);
  expTail.fill(0xff);
  expTail.set(tail, 0);
  if (!bytesEqual(post.subarray(IMAGE_SIZE), expTail)) {
    throw new Error("Final tail readback does not match expected .cave_ext / 0xff tail");
  }

  await readDeviceState({ quiet: true });
  log(`SUCCESS: ${planned.length} sector(s) flashed and verified.`);
  setStatus(`SUCCESS: ${planned.length} sector(s) flashed and verified! Unplug & power-cycle.`, "ok", 100);
}

function confirmModal(title, body, chips, okLabel = "Write Firmware") {
  $("confirm-title").textContent = title;
  $("confirm-body").textContent = body;
  $("confirm-ok-btn").textContent = okLabel;
  const wrap = $("confirm-chips");
  wrap.innerHTML = "";
  for (const text of chips) {
    const span = document.createElement("span");
    span.className = "chip ok";
    span.textContent = text;
    wrap.appendChild(span);
  }
  $("confirm-dialog").showModal();
  return new Promise((resolve) => { state.confirmResolve = resolve; });
}

async function refreshBackupsUi() {
  const rows = await listBackups();
  if (!state.activeBackup) {
    const stock = rows.find((r) => r.sha === STOCK_IMAGE_SHA256);
    if (stock) state.activeBackup = stock;
  }
  updateBackupStatus();

  const list = $("backups-list");
  list.innerHTML = "";
  if (rows.length === 0) {
    list.innerHTML = `<p class="muted sm">No backups saved in this browser yet.</p>`;
    return;
  }
  for (const row of rows) {
    const item = document.createElement("div");
    item.className = "backup-item";
    const meta = document.createElement("div");
    const strong = document.createElement("strong");
    strong.textContent = row.name;
    const sub = document.createElement("span");
    sub.className = "muted mono sm";
    sub.textContent = `${row.sha.slice(0, 16)} · ${row.bytes.byteLength} B`;
    meta.append(strong, document.createElement("br"), sub);
    const btns = document.createElement("div");
    btns.className = "actions";
    const dl = document.createElement("button");
    dl.className = "btn secondary xs";
    dl.textContent = "Download";
    dl.onclick = () => downloadBytes(row.name, new Uint8Array(row.bytes));
    const use = document.createElement("button");
    use.className = "btn ghost xs";
    use.textContent = "Use";
    use.onclick = () => {
      state.activeBackup = row;
      updateBackupStatus();
      updateReviewSummary();
      $("backups-dialog").close();
    };
    const del = document.createElement("button");
    del.className = "btn danger xs";
    del.textContent = "Delete";
    del.onclick = async () => {
      await deleteBackup(row.id);
      if (state.activeBackup?.id === row.id) state.activeBackup = null;
      await refreshBackupsUi();
      updateReviewSummary();
    };
    btns.append(use, dl, del);
    item.append(meta, btns);
    list.appendChild(item);
  }
}

async function runJob(fn) {
  if (state.busy) return;
  setBusy(true);
  try {
    await fn();
  } catch (err) {
    log(`ERROR: ${err.message}`);
    setStatus(err.message, "err", null);
  } finally {
    setBusy(false);
  }
}

// ============================================================================
// Diagnostics: Exact padok animated controller + mode detection + rumble + circularity
// ============================================================================

function getConnectedGamepads() {
  return navigator.getGamepads
    ? Array.from(navigator.getGamepads()).filter((g) => g && g.connected)
    : [];
}

function getActiveGamepad() {
  const pads = getConnectedGamepads();
  if (state.gpSelectedIndex !== null) {
    const chosen = pads.find((g) => g.index === state.gpSelectedIndex);
    if (chosen) return chosen;
    state.gpSelectedIndex = null;
  }
  return pads.find((g) => g.mapping === "standard") || pads[0] || null;
}

function loadGamepadSession(gpKey) {
  let rec = state.gpSessions.get(gpKey);
  if (!rec) {
    rec = {
      seen: new Set(),
      circL: new Float32Array(CIRC_BINS),
      circR: new Float32Array(CIRC_BINS),
      circPosL: [0, 0],
      circPosR: [0, 0],
      driftPeakL: 0,
      driftPeakR: 0,
    };
    state.gpSessions.set(gpKey, rec);
  }
  state.gpSeen = rec.seen;
  state.circL = rec.circL;
  state.circR = rec.circR;
  state.circPosL = rec.circPosL;
  state.circPosR = rec.circPosR;
  state.driftPeakL = rec.driftPeakL;
  state.driftPeakR = rec.driftPeakR;
  state.restSinceL = 0;
  state.restSinceR = 0;
}

function parseGamepadVidPid(gpId) {
  const s = String(gpId || "");
  let m = s.match(/vendor:\s*([0-9a-f]+)\s+product:\s*([0-9a-f]+)/i);
  if (m) return { vid: parseInt(m[1], 16), pid: parseInt(m[2], 16) };
  m = s.match(/^([0-9a-f]{4})-([0-9a-f]{4})-/i);
  if (m) return { vid: parseInt(m[1], 16), pid: parseInt(m[2], 16) };
  return null;
}

function isMotionCapableHid(dev) {
  return Boolean(
    dev &&
    ((dev.vendorId === VID && dev.productId !== BOOT_PID && dev.productId !== DONGLE_APP_PID) ||
      dev.vendorId === NINTENDO_VID)
  );
}

function pickMotionDeviceForGamepad(gp, pads, devs) {
  const motionDevs = (devs || []).filter(isMotionCapableHid);
  if (!motionDevs.length) return null;
  if (!gp) return motionDevs[0];
  const vp = parseGamepadVidPid(gp.id);
  if (!vp) return motionDevs[0];
  const sameVp = motionDevs.filter((d) => d.vendorId === vp.vid && d.productId === vp.pid);
  if (!sameVp.length) return null;
  if (sameVp.length === 1) {
    const samePads = (pads || []).filter((p) => {
      const pvp = parseGamepadVidPid(p.id);
      return pvp && pvp.vid === vp.vid && pvp.pid === vp.pid;
    });
    if (samePads.length <= 1) return sameVp[0];
  }
  const gpLower = String(gp.id || "").toLowerCase();
  const named = sameVp.filter((d) => {
    const pn = String(d.productName || "").trim().toLowerCase();
    return pn && (gpLower === pn || gpLower.startsWith(`${pn} (`));
  });
  if (named.length === 1) return named[0];
  const samePads = (pads || []).filter((p) => {
    const pvp = parseGamepadVidPid(p.id);
    return pvp && pvp.vid === vp.vid && pvp.pid === vp.pid;
  });
  const ord = samePads.findIndex((p) => p.index === gp.index);
  if (ord >= 0 && ord < sameVp.length) return sameVp[ord];
  return null;
}

async function syncMotionToGamepad(gp) {
  if (!("hid" in navigator) || state.activeTab !== "diagnostics" || state.pad || state.donglePad) return;
  const reqIndex = gp ? gp.index : null;
  try {
    const devs = await navigator.hid.getDevices();
    const active = getActiveGamepad();
    if (state.activeTab !== "diagnostics" || state.pad || state.donglePad) return;
    if ((active ? active.index : null) !== reqIndex) return;
    const pads = getConnectedGamepads();
    const target = pickMotionDeviceForGamepad(active, pads, devs);
    if (!target) {
      if (state.motionDev || state.motionAttaching) {
        await detachMotion();
        clearMotionUi();
      }
      return;
    }
    if (state.motionDev === target) return;
    const owned = !(state.tunePad && state.tunePad.device === target);
    await attachMotionDevice(target, owned);
  } catch (err) {
    log(`Motion switch skipped: ${err.message}`);
  }
}

function selectGamepad(index, { refreshBadge = true, syncMotion = true } = {}) {
  const prevIndex = state.gpSelectedIndex;
  state.gpSelectedIndex = index;
  state.gpListSig = "";
  state.gpLastId = "";
  state.gpCircDirty = true;
  const next = getActiveGamepad();
  if (next) {
    state.gpMode = detectControllerMode(next.id, { tuneInfo: state.tuneInfo });
    if (refreshBadge) updateBadge();
    if (syncMotion && next.index !== prevIndex) {
      syncMotionToGamepad(next);
    }
  }
  return next;
}

// Delta-based activity check: ignores resting non-standard axes (e.g. neutral D-pad hat at 1.2857
// or resting triggers at -1.0) so an idle second controller never steals focus or causes lag.
function gamepadDidActivate(gp) {
  if (!gp) return false;
  const key = `${gp.index}:${gp.id}`;
  const btnLen = gp.buttons.length;
  const axLen = Math.min(4, gp.axes.length);
  const prev = state.gpSnapshots.get(key);

  let activated = false;
  if (prev && prev.btns.length === btnLen && prev.axes.length === axLen) {
    for (let i = 0; i < btnLen; i++) {
      const b = gp.buttons[i];
      const pressed = Boolean(b && (b.pressed || b.value > 0.5));
      if (pressed && !prev.btns[i]) activated = true;
      prev.btns[i] = pressed ? 1 : 0;
    }
    for (let i = 0; i < axLen; i++) {
      const v = gp.axes[i] || 0;
      if (Math.abs(v - prev.axes[i]) > 0.25) activated = true;
      prev.axes[i] = v;
    }
    return activated;
  }

  const btns = new Uint8Array(btnLen);
  for (let i = 0; i < btnLen; i++) {
    const b = gp.buttons[i];
    btns[i] = b && (b.pressed || b.value > 0.5) ? 1 : 0;
  }
  const axes = new Float32Array(axLen);
  for (let i = 0; i < axLen; i++) axes[i] = gp.axes[i] || 0;
  state.gpSnapshots.set(key, { btns, axes });
  return false;
}

function renderGamepadSwitcher(pads, active) {
  const wrap = $("gp-switcher");
  if (!wrap) return;
  if (pads.length < 2) {
    if (!wrap.hidden) {
      wrap.hidden = true;
      wrap.innerHTML = "";
      state.gpListSig = "";
    }
    return;
  }
  const activeIdx = active ? active.index : -1;
  const sig = `${activeIdx}|` + pads.map((g) => `${g.index}:${g.id}`).join("||");
  if (sig === state.gpListSig) return;
  state.gpListSig = sig;
  wrap.hidden = false;
  wrap.innerHTML = "";
  for (const g of pads) {
    const mode = detectControllerMode(g.id, { tuneInfo: state.tuneInfo });
    const b = document.createElement("button");
    b.type = "button";
    b.className = g.index === activeIdx ? "on" : "";
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(g.index === activeIdx));
    b.textContent = `#${g.index + 1}`;
    b.title = `#${g.index + 1}: ${mode} — ${g.id}`;
    b.setAttribute("aria-label", `Controller ${g.index + 1}: ${mode}`);
    b.onclick = () => {
      selectGamepad(g.index);
    };
    wrap.appendChild(b);
  }
}

function mountGamepadEmpty(msg) {
  state.gpMountedKey = `empty:${msg}`;
  $("gamepad-area").innerHTML = `<div class="test"><div class="test-pic-col"><div class="test-pic dimmed">${padSvg(null, false, "test-g")}</div><h2 class="test-caption">Controller Test</h2></div><div class="test-span-rest"><p class="muted">${msg}</p></div></div>`;
}

function hasWebHidSwitch1Rumble() {
  return Boolean(state.motionDev && state.motionDev.vendorId === NINTENDO_VID && state.motionDev.productId === 0x2009);
}

async function playWebHidSwitch1Rumble(op) {
  const dev = state.motionDev;
  if (!dev || !dev.opened) throw new Error("Connect Motion Sensor first for WebHID rumble.");
  const len = switch1OutputReportLength(dev) || 63;
  const leftOn = op !== "right";
  const rightOn = op !== "left";
  try {
    for (let i = 0; i < 10; i++) {
      const pkt = buildSwitch1RumblePacket(len, leftOn, rightOn, state.motionRumbleSeq++);
      await dev.sendReport(0x10, pkt);
      await new Promise((r) => setTimeout(r, 100));
    }
  } finally {
    try {
      const stop = buildSwitch1RumblePacket(len, false, false, state.motionRumbleSeq++);
      await dev.sendReport(0x10, stop);
    } catch {
      // Ignore stop errors if controller unplugged mid-pulse.
    }
  }
}

function mountGamepadLive(gp, modeName) {
  const area = $("gamepad-area");
  const hasRumble = Boolean(gp.vibrationActuator) || hasWebHidSwitch1Rumble();
  const showPaddles = supportsPaddles(gp, modeName);
  state.gpControls = showPaddles ? CONTROLS_FULL : CONTROLS_BASE;

  const cleanName = gp.id.replace(/\s*\(.*$/, "").trim() || gp.id;
  const vibText = hasRumble ? "Available" : "Not available here";
  const btn = (op, label) => `<button class="btn secondary sm" data-op="${op}"${hasRumble ? "" : " disabled"}>${label}</button>`;

  area.innerHTML = `<div class="test">
    <div class="test-pic-col">
      <div class="test-pic" id="test-pic">${padSvg(ACCENT, false, "test-g")}</div>
      <h2 class="test-caption">Controller Test</h2>
    </div>
    <div class="test-info">
      <dl class="rows">
        <dt>Active mode</dt><dd id="test-mode"></dd>
        <dt>Device</dt><dd id="test-name"></dd>
        <dt>Mapping</dt><dd id="test-mapping"></dd>
        <dt>Vibration</dt><dd id="test-vibration"></dd>
      </dl>
      <div class="rum">${btn("both", "Vibrate Both")}${btn("left", "Left Motor")}${btn("right", "Right Motor")}</div>
      <p class="res" id="test-res">Vibrates briefly (~1 s). Read-only test</p>
    </div>
    <div class="test-inputs">
      <div class="tg">
        <div><div class="tg-row"><span>LT</span><span class="mono sm" id="test-lt-pct">0%</span></div><i><i id="test-lt"></i></i></div>
        <div><div class="tg-row"><span>RT</span><span class="mono sm" id="test-rt-pct">0%</span></div><i><i id="test-rt"></i></i></div>
      </div>
      <div class="seen" id="test-seen">${state.gpControls.map((c) => `<span data-c="${c}">${CONTROL_LABELS[c] || c}</span>`).join("")}<span class="count-inline done-check" id="test-count" title="All controls checked" aria-label="All controls checked">✓</span></div>
      ${showPaddles ? "" : '<p class="res">PR, PL, L4, R4 work only in Stock / D-Input and Xbox Elite modes</p>'}
    </div>
  </div>`;

  $("test-mode").textContent = modeName;
  $("test-name").textContent = cleanName;
  $("test-mapping").textContent = gp.mapping === "standard" ? "Standard layout" : "Non-standard layout";
  $("test-vibration").textContent = vibText;

  area.querySelectorAll("#test-pic [data-k]").forEach((el) => {
    el.dataset.off = el.getAttribute(el.tagName === "path" ? "stroke" : "fill") || "";
  });
  area.querySelectorAll("[data-op]").forEach((b) => {
    b.onclick = () => runRumble(b.dataset.op);
  });
  paintSeen();
}

function paintSeen() {
  let checked = 0;
  for (const c of state.gpControls) {
    if (state.gpSeen.has(c)) checked++;
  }
  document.querySelectorAll("#test-seen [data-c]").forEach((el) => el.classList.toggle("s", state.gpSeen.has(el.dataset.c)));
  const count = $("test-count");
  if (count) count.classList.toggle("is-done", state.gpControls.length > 0 && checked === state.gpControls.length);
}

async function runRumble(op) {
  const gp = getActiveGamepad();
  const res = $("test-res");
  const useHid = (!gp || !gp.vibrationActuator) && hasWebHidSwitch1Rumble();
  if (state.rumbleBusy || (!useHid && (!gp || !gp.vibrationActuator))) {
    if (res) res.textContent = "Vibration is not available for this controller/browser.";
    return;
  }
  state.rumbleBusy = true;
  document.querySelectorAll("#gamepad-area [data-op]").forEach((b) => { b.disabled = true; });
  try {
    if (useHid) {
      await playWebHidSwitch1Rumble(op);
    } else {
      const strong = op === "right" ? 0 : 1;
      const weak = op === "left" ? 0 : 1;
      await gp.vibrationActuator.playEffect("dual-rumble", {
        duration: 1000,
        strongMagnitude: strong,
        weakMagnitude: weak,
      });
    }
    if (res) res.textContent = "Sent vibration pulse. Did you feel it?";
  } catch (err) {
    if (res) res.textContent = `Vibration error: ${err.message}`;
  } finally {
    state.rumbleBusy = false;
    const hasRumble = Boolean(getActiveGamepad()?.vibrationActuator) || hasWebHidSwitch1Rumble();
    document.querySelectorAll("#gamepad-area [data-op]").forEach((b) => { b.disabled = !hasRumble; });
  }
}

function updateCircSample(bins, x, y) {
  const r = Math.hypot(x, y);
  // Ignore inner travel (< 0.70) so flicking across center doesn't pollute unvisited rim angles.
  if (r < 0.7) return false;
  let ang = Math.atan2(y, x);
  if (ang < 0) ang += Math.PI * 2;
  const idx = Math.floor((ang / (Math.PI * 2)) * CIRC_BINS) % CIRC_BINS;
  const clamped = Math.min(r, 1.4);
  if (clamped > bins[idx]) {
    bins[idx] = clamped;
    return true;
  }
  return false;
}

function errColor(pct, warnAt, errAt) {
  return pct <= warnAt ? "#3fc8b4" : pct <= errAt ? "#e3b25a" : "#e8695b";
}

function errClass(pct, warnAt, errAt) {
  return pct <= warnAt ? "stat-ok" : pct <= errAt ? "stat-warn" : "stat-err";
}

function drawCircCanvas(canvasId, errId, driftId, bins, pos, peakRest) {
  const canvas = $(canvasId);
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  const cx = w / 2;
  const cy = h / 2;
  const rad = 68;
  const step = (Math.PI * 2) / CIRC_BINS;

  ctx.clearRect(0, 0, w, h);

  // Inner concentric guides (50%, 75%) & crosshair
  ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
  ctx.lineWidth = 1;
  for (const frac of [0.5, 0.75]) {
    ctx.beginPath();
    ctx.arc(cx, cy, rad * frac, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(cx - rad - 10, cy);
  ctx.lineTo(cx + rad + 10, cy);
  ctx.moveTo(cx, cy - rad - 10);
  ctx.lineTo(cx, cy + rad + 10);
  ctx.stroke();

  // Compute filled bins, RMS error, and overshoot slivers outside r = 1.0
  let filled = 0;
  let sqErr = 0;
  let firstIdx = -1;
  for (let i = 0; i < CIRC_BINS; i++) {
    const val = bins[i];
    if (val > 0) {
      filled++;
      sqErr += (val - 1) * (val - 1);
      if (firstIdx < 0) firstIdx = i;
    }
  }

  if (firstIdx >= 0) {
    // Soft outer-envelope polygon fill
    ctx.beginPath();
    let started = false;
    for (let i = 0; i <= CIRC_BINS; i++) {
      const idx = i % CIRC_BINS;
      const val = bins[idx];
      if (val > 0) {
        const a = idx * step;
        const px = cx + Math.cos(a) * Math.min(val, 1.24) * rad;
        const py = cy + Math.sin(a) * Math.min(val, 1.24) * rad;
        if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
      }
    }
    ctx.closePath();
    ctx.fillStyle = "rgba(63, 200, 180, 0.14)";
    ctx.fill();

    // Highlight only segments extending outside the ideal unit circle (r > 1.0)
    for (let i = 0; i < CIRC_BINS; i++) {
      const val = bins[i];
      if (val <= 1.0) continue;
      const overPct = (val - 1) * 100;
      const a0 = i * step;
      const a1 = a0 + step + 0.008;
      const rr = Math.min(val, 1.24) * rad;
      ctx.fillStyle = overPct <= 8
        ? "rgba(63, 200, 180, 0.28)"
        : overPct <= 15
          ? "rgba(227, 178, 90, 0.36)"
          : "rgba(232, 105, 91, 0.42)";
      ctx.beginPath();
      ctx.arc(cx, cy, rr, a0, a1);
      ctx.arc(cx, cy, rad, a1, a0, true);
      ctx.closePath();
      ctx.fill();
    }

    // Color-graded outer trace over contiguous visited arcs (gaps stay open)
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    for (let s = 0; s < CIRC_BINS; s++) {
      const i0 = (firstIdx + s) % CIRC_BINS;
      const i1 = (i0 + 1) % CIRC_BINS;
      const v0 = bins[i0];
      const v1 = bins[i1];
      if (v0 <= 0 || v1 <= 0) continue;
      const devPct = Math.max(Math.abs(v0 - 1), Math.abs(v1 - 1)) * 100;
      ctx.strokeStyle = errColor(devPct, 8, 15);
      const a0 = i0 * step;
      const a1 = i1 * step;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a0) * Math.min(v0, 1.24) * rad, cy + Math.sin(a0) * Math.min(v0, 1.24) * rad);
      ctx.lineTo(cx + Math.cos(a1) * Math.min(v1, 1.24) * rad, cy + Math.sin(a1) * Math.min(v1, 1.24) * rad);
      ctx.stroke();
    }
  }

  // Dashed ideal unit circle (r = 1.0) on top
  ctx.strokeStyle = "#9aa1ab";
  ctx.globalAlpha = 0.65;
  ctx.lineWidth = 1.1;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.arc(cx, cy, rad, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;

  // Live stick position line + dot
  const lx = cx + pos[0] * rad;
  const ly = cy + pos[1] * rad;
  ctx.strokeStyle = "rgba(232, 234, 237, 0.35)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(lx, ly);
  ctx.stroke();

  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#101215";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(lx, ly, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  const errEl = $(errId);
  if (errEl) {
    const covPct = Math.round((filled / CIRC_BINS) * 100);
    if (filled < 12) {
      errEl.className = "mono";
      errEl.textContent = covPct > 0 ? `${covPct}% swept` : "—";
    } else {
      const pct = Math.sqrt(sqErr / filled) * 100;
      errEl.className = `mono ${errClass(pct, 8, 15)}`;
      errEl.textContent = covPct < 98 ? `${pct.toFixed(1)}% · ${covPct}%` : `${pct.toFixed(1)}%`;
    }
  }

  const driftEl = $(driftId);
  if (driftEl) {
    const rPct = Math.hypot(pos[0], pos[1]) * 100;
    const peakPct = peakRest * 100;
    driftEl.className = `mono sm ${rPct <= 25 ? errClass(Math.max(rPct, peakPct), 3, 8) : ""}`;
    driftEl.textContent = rPct <= 25
      ? `${rPct.toFixed(1)}% / ${peakPct.toFixed(1)}%`
      : `— / ${peakPct.toFixed(1)}%`;
  }
}

function drawCircPlots() {
  drawCircCanvas("circ-left", "circ-left-err", "circ-left-drift", state.circL, state.circPosL, state.driftPeakL);
  drawCircCanvas("circ-right", "circ-right-err", "circ-right-drift", state.circR, state.circPosR, state.driftPeakR);
  state.gpCircDirty = false;
}

function resetCircularity() {
  state.circL.fill(0);
  state.circR.fill(0);
  state.driftPeakL = 0;
  state.driftPeakR = 0;
  state.restSinceL = 0;
  state.restSinceR = 0;
  const rec = state.gpSessions.get(state.gpLastId);
  if (rec) {
    rec.driftPeakL = 0;
    rec.driftPeakR = 0;
  }
  drawCircPlots();
}

function stopGamepadPolling() {
  if (state.gpRaf) {
    cancelAnimationFrame(state.gpRaf);
    state.gpRaf = 0;
  }
}

function startGamepadPolling() {
  if (state.activeTab !== "diagnostics" || state.gpRaf) return;
  const render = () => {
    if (state.activeTab !== "diagnostics") {
      state.gpRaf = 0;
      return;
    }
    const pads = getConnectedGamepads();
    let gp = getActiveGamepad();
    const usingHidFallback = !gp && Boolean(state.motionGamepad);
    if (usingHidFallback) {
      gp = state.motionGamepad;
    } else if (pads.length >= 2 && gp) {
      const now = performance.now();
      let activeChanged = false;
      let otherActivated = null;
      for (const g of pads) {
        const changed = gamepadDidActivate(g);
        if (g.index === gp.index) {
          if (changed) activeChanged = true;
        } else if (changed && !otherActivated) {
          otherActivated = g;
        }
      }
      if (otherActivated && !activeChanged && now - state.gpAutoSwitchAt > 300) {
        state.gpAutoSwitchAt = now;
        gp = selectGamepad(otherActivated.index);
      }
    }
    renderGamepadSwitcher(pads, gp);
  if (!gp) {
    if (state.gpMode) {
      state.gpMode = "";
      updateBadge();
    }
    const hidDev = state.motionDev || state.tunePad?.device || null;
    if (state.pad) {
      const msg = "Exit bootloader mode (unplug and power on normally) to test the controller.";
      if (state.gpMountedKey !== `empty:${msg}`) mountGamepadEmpty(msg);
    } else if (hidDev) {
      const modeName = detectControllerMode("", {
        vendorId: hidDev.vendorId,
        productId: hidDev.productId,
        tuneInfo: state.tuneInfo,
      });
      const msg = `Connected (${modeName}). Press any button once so the browser unlocks live Gamepad API input.`;
      const key = `hid-wait:${modeName}`;
      if (state.gpMountedKey !== key) {
        state.gpMountedKey = key;
        $("gamepad-area").innerHTML = `<div class="test"><div class="test-pic-col"><div class="test-pic">${padSvg(ACCENT, false, "test-g")}</div><h2 class="test-caption">Controller Test</h2></div><div class="test-span-rest"><dl class="rows"><dt>Active mode</dt><dd>${modeName}</dd><dt>Status</dt><dd>Connected via WebHID</dd></dl><p class="res">${msg}</p></div></div>`;
      }
    } else {
      const msg = "No controller detected yet. Connect by Bluetooth, cable, or 2.4 GHz, then press any button.";
      if (state.gpMountedKey !== `empty:${msg}`) mountGamepadEmpty(msg);
    }
    state.gpRaf = requestAnimationFrame(render);
    return;
  }

  const modeName = usingHidFallback
    ? detectControllerMode("", {
      vendorId: state.motionDev?.vendorId,
      productId: state.motionDev?.productId,
      tuneInfo: state.tuneInfo,
    })
    : detectControllerMode(gp.id, { tuneInfo: state.tuneInfo });
  if (state.gpMode !== modeName) {
    state.gpMode = modeName;
    updateBadge();
  }
  const gpKey = `${gp.index}:${gp.id}`;
  if (gpKey !== state.gpLastId) {
    state.gpLastId = gpKey;
    loadGamepadSession(gpKey);
    state.gpLastSeenSig = "";
    state.gpLastPressedSig = "";
    drawCircPlots();
    paintSeen();
  }
  const liveKey = `live:${gpKey}:${modeName}:${Boolean(gp.vibrationActuator)}:${hasWebHidSwitch1Rumble()}:${supportsPaddles(gp, modeName)}`;
  if (state.gpMountedKey !== liveKey) {
    state.gpMountedKey = liveKey;
    state.gpLastSeenSig = "";
    state.gpLastPressedSig = "";
    mountGamepadLive(gp, modeName);
  }

  const pressed = new Set();
  STD_BUTTONS.forEach((name, i) => {
    if (gp.buttons[i] && gp.buttons[i].pressed) {
      pressed.add(name);
      state.gpSeen.add(name);
    }
  });
  if (modeName.startsWith("8BitDo Stock")) {
    for (const k of PADDLE_KEYS) {
      if (state.motionPaddles[k]) {
        pressed.add(k);
        state.gpSeen.add(k);
      }
    }
  }
  for (const [k, i] of Object.entries(EXTRA_BUTTON_IDX)) {
    if (gp.buttons[i] && gp.buttons[i].pressed) {
      pressed.add(k);
      state.gpSeen.add(k);
    }
  }
  const lx = gp.axes[0] || 0;
  const ly = gp.axes[1] || 0;
  const rx = gp.axes[2] || 0;
  const ry = gp.axes[3] || 0;
  const lt = gp.buttons[6] ? gp.buttons[6].value : 0;
  const rt = gp.buttons[7] ? gp.buttons[7].value : 0;

  if (Math.hypot(lx, ly) > STICK_SEEN) state.gpSeen.add("LS");
  if (Math.hypot(rx, ry) > STICK_SEEN) state.gpSeen.add("RS");
  if (lt > TRIGGER_SEEN) state.gpSeen.add("LT");
  if (rt > TRIGGER_SEEN) state.gpSeen.add("RT");

  // Animate exact padok SVG controls
  document.querySelectorAll("#test-pic [data-k]").forEach((el) => {
    const k = el.dataset.k;
    if (k === "LS" || k === "RS") {
      const [x, y] = k === "LS" ? [lx, ly] : [rx, ry];
      el.setAttribute("transform", `translate(${+(x * STICK_TRAVEL).toFixed(2)} ${+(y * STICK_TRAVEL).toFixed(2)})`);
      el.children[1].setAttribute("fill", pressed.has(k === "LS" ? "L3" : "R3") ? ACCENT : "#424851");
    } else {
      el.setAttribute(el.tagName === "path" ? "stroke" : "fill", pressed.has(k) ? ACCENT : el.dataset.off);
    }
  });
  const pressedSig = Array.from(pressed).sort().join(",");
  if (pressedSig !== state.gpLastPressedSig) {
    state.gpLastPressedSig = pressedSig;
    document.querySelectorAll("#test-seen [data-c]").forEach((el) => el.classList.toggle("now", pressed.has(el.dataset.c)));
  }
  const seenSig = String(state.gpSeen.size);
  if (seenSig !== state.gpLastSeenSig) {
    state.gpLastSeenSig = seenSig;
    paintSeen();
  }
  const ltPct = Math.round(lt * 100);
  const rtPct = Math.round(rt * 100);
  const ltBar = $("test-lt");
  const rtBar = $("test-rt");
  const ltTxt = $("test-lt-pct");
  const rtTxt = $("test-rt-pct");
  if (ltBar) ltBar.style.width = `${ltPct}%`;
  if (rtBar) rtBar.style.width = `${rtPct}%`;
  if (ltTxt) ltTxt.textContent = `${ltPct}%`;
  if (rtTxt) rtTxt.textContent = `${rtPct}%`;

    // Update stick circularity & settled resting center drift/noise
    const prevLx = state.circPosL[0];
    const prevLy = state.circPosL[1];
    const prevRx = state.circPosR[0];
    const prevRy = state.circPosR[1];
    const dlx = lx - prevLx;
    const dly = ly - prevLy;
    const drx = rx - prevRx;
    const dry = ry - prevRy;
    const posChanged =
      Math.abs(dlx) > 0.002 ||
      Math.abs(dly) > 0.002 ||
      Math.abs(drx) > 0.002 ||
      Math.abs(dry) > 0.002;
    state.circPosL[0] = lx;
    state.circPosL[1] = ly;
    state.circPosR[0] = rx;
    state.circPosR[1] = ry;
    const nowMs = performance.now();
    const rl = Math.hypot(lx, ly);
    const rr = Math.hypot(rx, ry);
    let driftChanged = false;
    // Ignore snap-release transit frames: require stick to stay inside r<0.20 at low velocity for >=180 ms.
    if (rl < 0.2 && Math.hypot(dlx, dly) < 0.015) {
      if (!state.restSinceL) state.restSinceL = nowMs;
      if (nowMs - state.restSinceL >= 180 && rl > state.driftPeakL) {
        state.driftPeakL = rl;
        const rec = state.gpSessions.get(state.gpLastId);
        if (rec) rec.driftPeakL = rl;
        driftChanged = true;
      }
    } else {
      state.restSinceL = 0;
    }
    if (rr < 0.2 && Math.hypot(drx, dry) < 0.015) {
      if (!state.restSinceR) state.restSinceR = nowMs;
      if (nowMs - state.restSinceR >= 180 && rr > state.driftPeakR) {
        state.driftPeakR = rr;
        const rec = state.gpSessions.get(state.gpLastId);
        if (rec) rec.driftPeakR = rr;
        driftChanged = true;
      }
    } else {
      state.restSinceR = 0;
    }
    const binL = updateCircSample(state.circL, lx, ly);
    const binR = updateCircSample(state.circR, rx, ry);
    if (posChanged || binL || binR || driftChanged || state.gpCircDirty) {
      drawCircPlots();
    }

    state.gpRaf = requestAnimationFrame(render);
  };
  state.gpRaf = requestAnimationFrame(render);
}

// ============================================================================
// Motion (Gyroscope & Accelerometer) via WebHID
// ============================================================================

function setSignedBar(id, value, scale) {
  const el = $(id);
  if (!el) return;
  const norm = Math.max(-1, Math.min(1, value / scale));
  const half = Math.abs(norm) * 50;
  el.style.left = norm >= 0 ? "50%" : `${50 - half}%`;
  el.style.width = `${half}%`;
}

function formatAccelG(raw, lsbPerG) {
  const g = raw / (lsbPerG || 4096);
  return Math.abs(g) < 0.005 ? "0.00g" : `${g > 0 ? "+" : ""}${g.toFixed(2)}g`;
}

function formatGyroDps(raw, lsbPerDps) {
  const dps = raw / (lsbPerDps || 16.384);
  return Math.abs(dps) < 0.05 ? "0.0°/s" : `${dps > 0 ? "+" : ""}${dps.toFixed(1)}°/s`;
}

function updateMotionUi(sample) {
  if (!sample) return;
  const accelLsb = sample.accelLsb || 4096;
  const gyroLsb = sample.gyroLsb || 16.384;
  $("m-ax").textContent = String(sample.ax);
  $("m-ay").textContent = String(sample.ay);
  $("m-az").textContent = String(sample.az);
  $("m-gx").textContent = String(sample.gx);
  $("m-gy").textContent = String(sample.gy);
  $("m-gz").textContent = String(sample.gz);
  $("m-ax-u").textContent = formatAccelG(sample.ax, accelLsb);
  $("m-ay-u").textContent = formatAccelG(sample.ay, accelLsb);
  $("m-az-u").textContent = formatAccelG(sample.az, accelLsb);
  $("m-gx-u").textContent = formatGyroDps(sample.gx, gyroLsb);
  $("m-gy-u").textContent = formatGyroDps(sample.gy, gyroLsb);
  $("m-gz-u").textContent = formatGyroDps(sample.gz, gyroLsb);
  setSignedBar("m-ax-bar", sample.ax, sample.scaleA);
  setSignedBar("m-ay-bar", sample.ay, sample.scaleA);
  setSignedBar("m-az-bar", sample.az, sample.scaleA);
  setSignedBar("m-gx-bar", sample.gx, sample.scaleG);
  setSignedBar("m-gy-bar", sample.gy, sample.scaleG);
  setSignedBar("m-gz-bar", sample.gz, sample.scaleG);
  const pill = $("motion-source-pill");
  const multiName = getConnectedGamepads().length >= 2 && state.motionDev?.productName
    ? ` · ${state.motionDev.productName}`
    : "";
  pill.textContent = `${sample.source}${multiName}`;
  pill.className = "pill ok";
  const battNote = sample.battery !== null ? ` · raw battery=${sample.battery}` : "";
  $("motion-meta").textContent = `Packets: ${state.motionCount}${battNote}`;
  const rateEl = $("motion-rate");
  if (rateEl) {
    if (state.motionHz > 0) {
      rateEl.hidden = false;
      rateEl.textContent = `${state.motionHz.toFixed(1)} Hz · ${state.motionAvgMs.toFixed(1)} ms`;
    } else {
      rateEl.hidden = true;
      rateEl.textContent = "";
    }
  }
  $("motion-hex").textContent = bytesToHex(sample.raw).match(/.{1,2}/g)?.join(" ") || "—";
}

async function detachMotion() {
  state.motionGen++;
  const prevDev = state.motionDev;
  const prevOnReport = state.motionOnReport;
  const prevOwned = state.motionOwned;
  state.motionDev = null;
  state.motionOwned = false;
  state.motionOnReport = null;
  state.motionAttaching = false;
  state.motionGamepad = null;
  state.motionPaddles = { PR: false, PL: false, L4: false, R4: false };
  state.motionCount = 0;
  state.motionRateTs = [];
  state.motionHz = 0;
  state.motionAvgMs = 0;
  if (prevDev && prevOnReport) {
    prevDev.removeEventListener("inputreport", prevOnReport);
  }
  $("motion-disconnect-btn").disabled = true;
  $("motion-connect-btn").hidden = false;
  const pill = $("motion-source-pill");
  pill.textContent = "Disconnected";
  pill.className = "pill";
  updateBadge();
  if (prevDev && prevOwned) {
    try {
      if (prevDev.opened) await prevDev.close();
    } catch {
      // Ignore unplug close errors.
    }
  }
}

function switch1OutputReportLength(dev) {
  for (const col of dev.collections || []) {
    for (const rep of col.outputReports || []) {
      if (rep.reportId === 0x01 && Array.isArray(rep.items) && rep.items.length) {
        const bits = rep.items.reduce((sum, it) => sum + (it.reportSize || 0) * (it.reportCount || 0), 0);
        const bytes = Math.ceil(bits / 8);
        if (bytes >= 11) return bytes;
      }
    }
  }
  return null;
}

async function sendSwitch1EnableImu(dev) {
  const detectedLen = switch1OutputReportLength(dev);
  // Avoid sending 0x80 USB handshake here (causes ~3s macOS HID stalls against AppleGCHIDUserEventDriver).
  // Match exact descriptor length when known so we never send a wrong-size output report.
  const lengths = detectedLen ? [detectedLen] : [48, 63];
  let lastErr = null;
  for (const len of lengths) {
    try {
      // Switch 1 Pro subcommand 0x40 (Enable IMU) = 0x01 via Output Report 0x01 (48 B BLE, 63 B USB)
      const pkt = new Uint8Array(len);
      pkt.set([0x00, 0x01, 0x40, 0x40, 0x00, 0x01, 0x40, 0x40], 1);
      pkt[9] = 0x40;
      pkt[10] = 0x01;
      await dev.sendReport(0x01, pkt);
      log(`Auto-sent Switch 1 Enable IMU subcommand (0x40 0x01, ${len} B)`);
      return;
    } catch (err) {
      lastErr = err;
    }
  }
  log(`Switch 1 IMU auto-enable failed: ${lastErr ? lastErr.message : "unknown error"}`);
}

function clearMotionUi() {
  for (const ax of ["ax", "ay", "az", "gx", "gy", "gz"]) {
    const val = $(`m-${ax}`);
    const unit = $(`m-${ax}-u`);
    const bar = $(`m-${ax}-bar`);
    if (val) val.textContent = "0";
    if (unit) unit.textContent = ax.startsWith("a") ? "0.00g" : "0.0°/s";
    if (bar) { bar.style.left = "50%"; bar.style.width = "0%"; }
  }
  const meta = $("motion-meta");
  const rate = $("motion-rate");
  const hex = $("motion-hex");
  if (meta) meta.textContent = "Waiting for sensor packets";
  if (rate) { rate.hidden = true; rate.textContent = ""; }
  if (hex) hex.textContent = "—";
}

async function attachMotionDevice(dev, owned) {
  if (state.tunePad && state.tunePad.device === dev) owned = false;
  await detachMotion();
  const gen = ++state.motionGen;
  state.motionAttaching = true;
  clearMotionUi();
  state.motionLast = null;
  state.motionGamepad = null;
  try {
    if (!dev.opened) await dev.open();
  } catch (err) {
    if (gen === state.motionGen) state.motionAttaching = false;
    throw err;
  }
  if (gen !== state.motionGen) {
    if (owned && dev !== state.motionDev) {
      try {
        if (dev.opened) await dev.close();
      } catch {
        // Ignore close errors for superseded attach attempts.
      }
    }
    return;
  }
  const rateTs = [];
  state.motionDev = dev;
  state.motionOwned = owned;
  state.motionAttaching = false;
  state.motionCount = 0;
  state.motionRateTs = rateTs;
  state.motionHz = 0;
  state.motionAvgMs = 0;
  state.motionOnReport = (ev) => {
    if (gen !== state.motionGen || state.motionDev !== dev || ev.target !== dev) return;
    const view = ev.data;
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    if (dev.vendorId === NINTENDO_VID && dev.productId === 0x2009 && (ev.reportId === 0x30 || (ev.reportId === 0 && bytes[0] === 0x30))) {
      const gpSnap = parseSwitch1InputReport(ev.reportId, bytes);
      if (gpSnap) state.motionGamepad = gpSnap;
    } else if (dev.vendorId === VID && dev.productId !== BOOT_PID && (ev.reportId === 0x01 || (ev.reportId === 0 && bytes[0] === 0x01))) {
      const gpSnap = parseDInputInputReport(ev.reportId, bytes);
      if (gpSnap) state.motionGamepad = gpSnap;
    }
    const sample = parseMotionReport(ev.reportId, bytes);
    if (!sample) return;
    state.motionCount++;
    state.motionLast = sample;
    if (sample.paddles) state.motionPaddles = sample.paddles;
    const now = performance.now();
    rateTs.push(now);
    while (rateTs.length > 256 || (rateTs.length > 2 && now - rateTs[0] > 1000)) rateTs.shift();
    if (rateTs.length >= 2) {
      const span = rateTs[rateTs.length - 1] - rateTs[0];
      if (span > 0) {
        state.motionAvgMs = span / (rateTs.length - 1);
        state.motionHz = 1000 / state.motionAvgMs;
      }
    }
    if (now - state.motionLastUi >= 33) {
      state.motionLastUi = now;
      updateMotionUi(sample);
    }
  };
  dev.addEventListener("inputreport", state.motionOnReport);
  $("motion-disconnect-btn").disabled = false;
  $("motion-connect-btn").hidden = true;
  if (dev.vendorId === NINTENDO_VID && dev.productId === 0x2009) {
    await sendSwitch1EnableImu(dev);
    if (gen !== state.motionGen) return;
  }
  const pill = $("motion-source-pill");
  const label = dev.productName || detectControllerMode("", { vendorId: dev.vendorId, productId: dev.productId });
  pill.textContent = `Listening (${label})`;
  pill.className = "pill accent";
  log(`Motion sensor attached: ${label} (VID=0x${dev.vendorId.toString(16)} PID=0x${dev.productId.toString(16)})`);
  updateBadge();
}

async function tryAutoAttachMotion() {
  if (
    !("hid" in navigator) ||
    state.activeTab !== "diagnostics" ||
    state.motionDev ||
    state.motionAttaching ||
    state.motionAutoProbing ||
    state.pad ||
    state.donglePad
  ) return;
  state.motionAutoProbing = true;
  try {
    const devs = await navigator.hid.getDevices();
    if (
      state.activeTab !== "diagnostics" ||
      state.motionDev ||
      state.motionAttaching ||
      state.pad ||
      state.donglePad
    ) return;
    const pads = getConnectedGamepads();
    const active = getActiveGamepad();
    if (state.tunePad) {
      const tuneMatch = pickMotionDeviceForGamepad(active, pads, [state.tunePad.device]);
      if (tuneMatch || !active) {
        await attachMotionDevice(state.tunePad.device, false);
        return;
      }
    }
    const candidate = pickMotionDeviceForGamepad(active, pads, devs);
    if (candidate) {
      const owned = !(state.tunePad && state.tunePad.device === candidate);
      await attachMotionDevice(candidate, owned);
    }
  } catch (err) {
    log(`Motion auto-attach skipped: ${err.message}`);
  } finally {
    state.motionAutoProbing = false;
  }
}

function setupTabs() {
  const tabs = [
    ["tab-btn-firmware", "panel-firmware", "firmware"],
    ["tab-btn-tuning", "panel-tuning", "tuning"],
    ["tab-btn-diagnostics", "panel-diagnostics", "diagnostics"],
  ];
  const activateTab = (name, save = true) => {
    state.activeTab = name;
    if (save) {
      try { localStorage.setItem("u2w_active_tab", name); } catch {}
    }
    for (const [b, p, n] of tabs) {
      const active = n === name;
      $(b).classList.toggle("active", active);
      $(b).setAttribute("aria-selected", String(active));
      $(p).hidden = !active;
    }
    delete document.documentElement.dataset.tab;
    if (name === "diagnostics") {
      startGamepadPolling();
      drawCircPlots();
      tryAutoAttachMotion();
    } else {
      stopGamepadPolling();
    }
  };
  for (const [btnId, , name] of tabs) {
    $(btnId).onclick = () => activateTab(name, true);
  }
  $("goto-firmware-btn").onclick = () => activateTab("firmware", true);
  try {
    const saved = localStorage.getItem("u2w_active_tab");
    if (saved === "tuning" || saved === "diagnostics") activateTab(saved, false);
  } catch {}
}

function scheduleLiveHomeRing(pct) {
  if (state.busy) return;
  state.tunePendingPct = pct;
  if (state.tuneSendTimer) return;
  state.tuneSendTimer = setTimeout(async () => {
    state.tuneSendTimer = null;
    if (!state.tunePad || state.busy || state.tuneSending || state.tunePendingPct === null) return;
    const target = state.tunePendingPct;
    state.tunePendingPct = null;
    state.tuneSending = true;
    try {
      const reply = await state.tunePad.setHomeRing(target, false);
      state.tuneInfo = reply;
      updateTuneUi();
    } catch (err) {
      log(`Live Home Ring preview error: ${err.message}`);
      setStatus(err.message, "err", null);
    } finally {
      state.tuneSending = false;
      if (state.tunePendingPct !== null && state.tunePad && !state.busy) {
        scheduleLiveHomeRing(state.tunePendingPct);
      }
    }
  }, 55);
}

function syncTunePresets(pct) {
  setToggleGroup("#tune-ring-presets button", "ring", pct);
}

function applyTuneInfo(reply) {
  state.tuneInfo = reply;
  const active = decodeHomeRingCfg(reply.activeHrCfg);
  const pct = active.mode === "override" ? active.pct : 100;
  state.tunePreviewPct = pct;
  const tuneEl = $("tune-ring-slider");
  tuneEl.value = String(pct);
  syncRangeFill(tuneEl);
  syncTunePresets(pct);
  const rPct = reply.activeRumblePct ?? 100;
  state.tuneRumblePct = rPct;
  const rumbleEl = $("tune-rumble-slider");
  rumbleEl.value = String(rPct);
  syncRangeFill(rumbleEl);
  setToggleGroup("#tune-rumble-presets button", "rumble", rPct);
  updateTuneUi();
}

function setupOptions() {
  document.querySelectorAll("#opt-variant button").forEach((btn) => {
    btn.onclick = () => {
      state.variant = btn.dataset.value;
      setToggleGroup("#opt-variant button", "value", state.variant);
      updateRingAndReview();
    };
  });
  document.querySelectorAll("#opt-xbox button").forEach((btn) => {
    btn.onclick = () => {
      state.xbox = btn.dataset.value;
      setToggleGroup("#opt-xbox button", "value", state.xbox);
      updateRingAndReview();
    };
  });
  const slider = $("opt-ring-slider");
  syncRangeFill(slider);
  slider.oninput = () => {
    state.homeRing = slider.value;
    syncRangeFill(slider);
    setToggleGroup("#opt-ring-presets button", "ring", state.homeRing);
    updateRingAndReview();
  };
  document.querySelectorAll("#opt-ring-presets button").forEach((btn) => {
    btn.onclick = () => {
      state.homeRing = btn.dataset.ring;
      if (btn.dataset.ring !== "stock") {
        slider.value = btn.dataset.ring;
        syncRangeFill(slider);
      }
      setToggleGroup("#opt-ring-presets button", "ring", state.homeRing);
      updateRingAndReview();
    };
  });

  const appleEl = $("opt-apple-133hz");
  if (appleEl) {
    appleEl.checked = state.apple133hz;
    appleEl.onchange = () => {
      state.apple133hz = Boolean(appleEl.checked);
      updateReviewSummary();
    };
  }
  const tuneSlider = $("tune-ring-slider");
  syncRangeFill(tuneSlider);
  const setRingPreview = (pct) => {
    state.tunePreviewPct = pct;
    tuneSlider.value = String(pct);
    syncRangeFill(tuneSlider);
    syncTunePresets(pct);
    $("tune-ring-label").textContent = `${pct}% PWM`;
    updateRingOrb(pct);
    if (state.tunePad) scheduleLiveHomeRing(pct);
  };
  tuneSlider.oninput = () => setRingPreview(Number(tuneSlider.value));
  document.querySelectorAll("#tune-ring-presets button").forEach((btn) => {
    btn.onclick = () => setRingPreview(Number(btn.dataset.ring));
  });

  const rumbleSlider = $("tune-rumble-slider");
  syncRangeFill(rumbleSlider);
  const setRumblePreview = (pct) => {
    state.tuneRumblePct = pct;
    rumbleSlider.value = String(pct);
    syncRangeFill(rumbleSlider);
    setToggleGroup("#tune-rumble-presets button", "rumble", pct);
    $("tune-rumble-label").textContent = `${pct}%`;
    if (state.tunePad && state.tuneInfo) updateTuneUi();
  };
  rumbleSlider.oninput = () => setRumblePreview(Number(rumbleSlider.value));
  document.querySelectorAll("#tune-rumble-presets button").forEach((btn) => {
    btn.onclick = () => setRumblePreview(Number(btn.dataset.rumble));
  });
}

function setupDialogsAndButtons() {
  $("log-toggle").onclick = () => {
    const panel = $("log-panel");
    const dock = document.querySelector(".dock");
    panel.hidden = !panel.hidden;
    if (dock) dock.classList.toggle("open", !panel.hidden);
    $("log-copy-btn").hidden = panel.hidden || state.logs.length === 0;
    $("log-toggle").textContent = panel.hidden ? "Show Log ▴" : "Hide Log ▾";
  };
  $("log-copy-btn").onclick = () => copyText($("log-output").textContent, $("log-copy-btn"));
  $("help-open").onclick = () => {
    $("help-dialog").showModal();
    $("help-top")?.focus();
  };
  $("help-close-btn").onclick = () => $("help-dialog").close();
  document.querySelectorAll("#help-dialog [data-help]").forEach((btn) => {
    btn.onclick = () => {
      const target = btn.dataset.help;
      document.querySelectorAll("#help-dialog [data-help]").forEach((b) => b.classList.toggle("on", b === btn));
      document.querySelectorAll("#help-dialog [data-hsec]").forEach((sec) => {
        sec.hidden = sec.dataset.hsec !== target;
      });
      const body = $("help-body");
      if (body) body.scrollTop = 0;
    };
  });
  $("backups-open-btn").onclick = async () => {
    await refreshBackupsUi();
    $("backups-dialog").showModal();
  };
  $("backups-close-btn").onclick = () => $("backups-dialog").close();
  $("backup-import-input").onchange = async (ev) => {
    const input = ev.target;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    await runJob(async () => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const img = await loadStockImage(bytes);
      const sha = await sha256Hex(img);
      const rec = { id: `import-${Date.now()}`, name: file.name, sha, bytes: img, createdAt: new Date().toISOString() };
      await saveBackup(rec);
      state.activeBackup = rec;
      await refreshBackupsUi();
      updateReviewSummary();
      setStatus("Imported verified stock v1.10 backup", "ok", null);
    });
  };
  $("confirm-dialog").addEventListener("close", () => {
    if (state.confirmResolve) {
      const r = state.confirmResolve;
      state.confirmResolve = null;
      r(false);
    }
  });
  $("confirm-cancel-btn").onclick = () => {
    $("confirm-dialog").close();
    if (state.confirmResolve) { state.confirmResolve(false); state.confirmResolve = null; }
  };
  $("confirm-ok-btn").onclick = () => {
    const r = state.confirmResolve;
    state.confirmResolve = null;
    $("confirm-dialog").close();
    if (r) r(true);
  };
  $("report-open-btn").onclick = () => {
    const lines = [
      "8BitDo U2W Patcher Web Flasher",
      `UserAgent: ${navigator.userAgent}`,
      `WebHID supported: ${"hid" in navigator}`,
      `Detected mode: ${state.gpMode || "none"}`,
      `Options: variant=${state.variant} xbox=${state.xbox} home-ring=${state.homeRing} apple-133hz=${state.apple133hz}`,
      state.deviceInfo
        ? `BootDevice: PID=0x${state.deviceInfo.pid.toString(16)} bootSha=${state.deviceInfo.bootSha} metaOk=${state.deviceInfo.metaOk} appSha=${state.deviceInfo.curSha} hasTail=${state.deviceInfo.hasTail}`
        : "BootDevice: not connected",
      state.tuneInfo
        ? `TuneDevice: proto=v${state.tuneInfo.protoVer} variant=${state.tuneInfo.variant} xbox=${state.tuneInfo.xboxProfile} wired=${state.tuneInfo.wiredMode} btMode=${state.tuneInfo.btMode} slot=${state.tuneInfo.btSlot} batt=${state.tuneInfo.batteryPct} hrActive=0x${state.tuneInfo.activeHrCfg.toString(16)} hrSaved=0x${state.tuneInfo.savedHrCfg.toString(16)} rumbleActive=${state.tuneInfo.activeRumblePct} rumbleSaved=${state.tuneInfo.savedRumblePct}`
        : "TuneDevice: not connected",
      state.motionLast
        ? `Motion: ${state.motionLast.source} packets=${state.motionCount}`
        : "Motion: none",
      "--- Recent Log ---",
      ...state.logs.slice(-40),
    ];
    $("report-text").textContent = lines.join("\n");
    $("report-dialog").showModal();
  };
  $("report-copy-btn").onclick = () => copyText($("report-text").textContent, $("report-copy-btn"));
  $("report-close-btn").onclick = () => $("report-dialog").close();

  $("circ-reset-btn").onclick = () => resetCircularity();

  $("connect-btn").onclick = () => runJob(async () => {
    const devs = await navigator.hid.requestDevice({ filters: [{ vendorId: VID, productId: BOOT_PID }] });
    if (!devs || devs.length === 0) return;
    const dev = devs[0];
    if (state.donglePad && state.donglePad.device === dev) {
      await state.donglePad.close();
      state.donglePad = null;
      state.dongleInfo = null;
      renderDongleInfo();
    }
    if (state.pad) await state.pad.close();
    state.deviceInfo = null;
    state.pad = new BootPadWebHID(dev);
    try {
      await state.pad.open();
      $("read-btn").disabled = false;
      log("Connected WebHID bootloader 2dc8:3208");
      await readDeviceState();
    } catch (err) {
      if (state.pad) await state.pad.close();
      state.pad = null;
      state.deviceInfo = null;
      $("read-btn").disabled = true;
      renderDeviceInfo();
      updateReviewSummary();
      throw err;
    }
  });
  $("read-btn").onclick = () => runJob(() => readDeviceState());
  $("backup-btn").onclick = () => runJob(async () => {
    const info = state.deviceInfo || await readDeviceState();
    if (info.curSha !== STOCK_IMAGE_SHA256) {
      throw new Error("Controller is not on stock v1.10; refusing to overwrite stock backup slot. Use Full 512 KiB Dump to snapshot current flash.");
    }
    const rec = {
      id: `stock-${info.curSha.slice(0, 12)}`,
      name: "u2w-stock-v1.10.image.bin",
      sha: info.curSha,
      bytes: info.curApp,
      createdAt: new Date().toISOString(),
    };
    await saveBackup(rec);
    state.activeBackup = rec;
    await refreshBackupsUi();
    downloadBytes(rec.name, rec.bytes);
    log("Saved stock v1.10 backup to browser IndexedDB and triggered download.");
    setStatus("Stock v1.10 backup saved", "ok", null);
  });
  $("backup-full-btn").onclick = () => runJob(async () => {
    if (!state.pad) throw new Error("Connect bootloader first");
    const full = await state.pad.readRange(0, FULL_FLASH_SIZE, (d, t) => {
      setStatus("Reading full 512 KiB flash", "busy", (d / t) * 100);
    });
    const sha = await sha256Hex(full);
    log(`full 512 KiB dump SHA-256: ${sha}`);
    downloadBytes("u2w-full-512k.bin", full);
    setStatus("Full 512 KiB dump downloaded", "ok", 100);
  });
  $("dry-run-btn").onclick = () => runJob(() => runPlan(false, false));
  $("install-btn").onclick = () => runJob(() => runPlan(false, true));
  $("restore-dry-btn").onclick = () => runJob(() => runPlan(true, false));
  $("restore-btn").onclick = () => runJob(() => runPlan(true, true));
  $("dongle-connect-btn").onclick = () => runJob(async () => {
    const devs = await navigator.hid.requestDevice({
      filters: [
        { vendorId: VID, productId: DONGLE_APP_PID },
        { vendorId: VID, productId: BOOT_PID },
      ],
    });
    if (!devs || devs.length === 0) return;
    const dev = devs[0];
    if (dev.productId === DONGLE_APP_PID) {
      setStatus("Entering dongle bootloader", "busy", null);
      try {
        const pid = await jumpDongleToBootloader(dev);
        log(`Verified idle dongle PID 0x${pid.toString(16).padStart(4, "0")}; sent bootloader reboot command.`);
      } finally {
        try { await dev.close(); } catch {}
      }
      setStatus("Dongle rebooted to 2dc8:3208 — click Connect Dongle again", "ok", null);
      return;
    }
    if (state.pad && state.pad.device === dev) {
      await state.pad.close();
      state.pad = null;
      state.deviceInfo = null;
      $("read-btn").disabled = true;
      renderDeviceInfo();
      updateReviewSummary();
    }
    if (state.donglePad) await state.donglePad.close();
    state.dongleInfo = null;
    state.donglePad = new BootPadWebHID(dev, {
      minAddr: DONGLE_APP_START,
      maxEnd: DONGLE_ERASE_END,
    });
    try {
      await state.donglePad.open();
      log("Connected WebHID dongle bootloader 2dc8:3208");
      await readDongleState();
    } catch (err) {
      if (state.donglePad) await state.donglePad.close();
      state.donglePad = null;
      state.dongleInfo = null;
      renderDongleInfo();
      throw err;
    }
  });
  $("dongle-install-btn").onclick = () => runJob(() => runDongleFlash(false));
  $("dongle-restore-btn").onclick = () => runJob(() => runDongleFlash(true));
  $("dongle-rf-toggle").onchange = (ev) => {
    state.dongleRf = Boolean(ev.target.checked);
    renderDongleInfo();
  };
  $("download-patched-btn").onclick = () => runJob(async () => {
    const stock = await resolveStockBase();
    const doc = await fetchPatch(state.variant);
    const { image, tail } = await applyPatchObject(stock, doc, { xbox: state.xbox }, state.homeRing, state.apple133hz);
    const hrTag = parseHomeRingOption(state.homeRing).label.replace("%", "pct");
    const hzTag = state.apple133hz ? "-133hz" : "";
    downloadBytes(`u2w-1.10-${state.variant}-${state.xbox}-hr${hrTag}${hzTag}.image.bin`, image);
    if (tail.length > 0) {
      downloadBytes(`u2w-1.10-${state.variant}-${state.xbox}-hr${hrTag}${hzTag}.tail.bin`, tail);
    }
    log(`Downloaded patched ${state.variant} image (${await sha256Hex(image)})`);
    setStatus("Patched image downloaded", "ok", null);
  });

  // Match all 8BitDo PIDs (wired D-Input puts vendor reports 0x02/0x81 inside Gamepad collection 0x01/0x05).
  $("tune-connect-btn").onclick = () => runJob(async () => {
    const devs = await navigator.hid.requestDevice({ filters: [{ vendorId: VID }] });
    if (!devs || devs.length === 0) return;
    const dev = devs.find((d) => d.productId !== BOOT_PID);
    if (!dev) {
      throw new Error("That is bootloader mode (2dc8:3208). Unplug, hold B, and plug USB again for wired D-Input mode.");
    }
    if (state.tunePad) {
      cancelPendingLiveRing();
      if (state.motionDev && !state.motionOwned && state.motionDev === state.tunePad.device) {
        await detachMotion();
      }
      await state.tunePad.close();
    }
    if (state.motionDev === dev) state.motionOwned = false;
    state.tunePad = new TunePadWebHID(dev);
    try {
      await state.tunePad.open();
      log(`Connected WebHID controller 0x${dev.vendorId.toString(16)}:0x${dev.productId.toString(16)}`);
      setStatus("Querying controller live tuning info", "busy", null);
      const info = await state.tunePad.getInfo();
      applyTuneInfo(info);
      log(`U2T v${info.protoVer}: variant=${info.variant} wired=${info.wiredMode} activeHr=0x${info.activeHrCfg.toString(16)} savedHr=0x${info.savedHrCfg.toString(16)}`);
      setStatus("Live Tuning connected", "ok", null);
      if (!state.motionDev) await attachMotionDevice(dev, false);
    } catch (err) {
      if (state.motionDev === dev) await detachMotion();
      if (state.tunePad) await state.tunePad.close();
      state.tunePad = null;
      state.tuneInfo = null;
      updateTuneUi();
      throw err;
    }
  });
  $("tune-refresh-btn").onclick = () => runJob(async () => {
    if (!state.tunePad) return;
    cancelPendingLiveRing();
    const info = await state.tunePad.getInfo();
    applyTuneInfo(info);
    setStatus("Live Tuning refreshed", "ok", null);
  });
  $("tune-save-btn").onclick = () => runJob(async () => {
    if (!state.tunePad) return;
    cancelPendingLiveRing();
    setStatus("Saving Home Ring brightness to flash", "busy", null);
    const reply = await state.tunePad.setHomeRing(state.tunePreviewPct, true);
    applyTuneInfo(reply);
    log(`Saved live Home Ring brightness: ${state.tunePreviewPct}% PWM`);
    setStatus(`Saved Home Ring brightness (${state.tunePreviewPct}% PWM) to controller`, "ok", null);
  });
  $("tune-reset-btn").onclick = () => runJob(async () => {
    if (!state.tunePad) return;
    cancelPendingLiveRing();
    setStatus("Resetting Home Ring to flash default", "busy", null);
    const reply = await state.tunePad.resetHomeRing(true);
    applyTuneInfo(reply);
    log("Reset live Home Ring override to flash default");
    setStatus("Home Ring reset to flash default", "ok", null);
  });
  $("tune-rumble-test-btn").onclick = () => runJob(async () => {
    if (!state.tunePad) return;
    cancelPendingLiveRing();
    const reply = await state.tunePad.setRumble(state.tuneRumblePct, false, true);
    applyTuneInfo(reply);
    setStatus(`Sent rumble test pulse at ${state.tuneRumblePct}%`, "ok", null);
  });
  $("tune-rumble-save-btn").onclick = () => runJob(async () => {
    if (!state.tunePad) return;
    cancelPendingLiveRing();
    setStatus("Saving rumble strength to flash", "busy", null);
    const reply = await state.tunePad.setRumble(state.tuneRumblePct, true, false);
    applyTuneInfo(reply);
    log(`Saved live rumble strength: ${reply.savedRumblePct}%`);
    setStatus(`Saved rumble strength (${reply.savedRumblePct}%) to controller`, "ok", null);
  });
  $("tune-rumble-reset-btn").onclick = () => runJob(async () => {
    if (!state.tunePad) return;
    cancelPendingLiveRing();
    const reply = await state.tunePad.resetRumble(true);
    applyTuneInfo(reply);
    log("Reset rumble strength to 100%");
    setStatus("Rumble strength reset to 100%", "ok", null);
  });

  $("motion-connect-btn").onclick = () => runJob(async () => {
    const active = getActiveGamepad();
    const tuneMatch = state.tunePad
      ? pickMotionDeviceForGamepad(active, getConnectedGamepads(), [state.tunePad.device])
      : null;
    if (state.tunePad && (!active || tuneMatch)) {
      await attachMotionDevice(state.tunePad.device, false);
      setStatus("Listening for IMU packets on connected controller", "ok", null);
      return;
    }
    const devs = await navigator.hid.requestDevice({
      filters: [{ vendorId: VID }, { vendorId: NINTENDO_VID }],
    });
    if (!devs || devs.length === 0) return;
    const dev = devs.find((d) => !(d.vendorId === VID && d.productId === BOOT_PID));
    if (!dev) {
      throw new Error("Bootloader mode does not expose motion sensors. Connect normally via D-Input or Switch mode.");
    }
    await attachMotionDevice(dev, true);
    setStatus("Motion sensor connected", "ok", null);
  });
  $("motion-disconnect-btn").onclick = () => runJob(async () => {
    await detachMotion();
    setStatus("Motion sensor disconnected", "ok", null);
  });
}

function setupDisconnectListener() {
  if (!("hid" in navigator)) return;
  navigator.hid.addEventListener("connect", (ev) => {
    const d = ev.device;
    if (state.activeTab !== "diagnostics" || state.motionDev || state.motionAttaching || state.pad || state.donglePad) return;
    if (!isMotionCapableHid(d)) return;
    // Wait briefly so macOS finishes binding the HID driver before WebHID opens it.
    setTimeout(() => {
      tryAutoAttachMotion();
    }, 800);
  });
  navigator.hid.addEventListener("disconnect", async (ev) => {
    if (state.pad && ev.device === state.pad.device) {
      const pad = state.pad;
      state.pad = null;
      state.deviceInfo = null;
      renderDeviceInfo();
      updateReviewSummary();
      $("read-btn").disabled = true;
      log("Bootloader disconnected");
      setStatus("Bootloader disconnected", "ok", null);
      await pad.close();
    }
    if (state.donglePad && ev.device === state.donglePad.device) {
      const dpad = state.donglePad;
      state.donglePad = null;
      state.dongleInfo = null;
      renderDongleInfo();
      log("Dongle bootloader disconnected");
      setStatus("Dongle disconnected", "ok", null);
      await dpad.close();
    }
    if (state.motionDev && ev.device === state.motionDev) {
      await detachMotion();
      log("Motion sensor disconnected");
    }
    if (state.tunePad && ev.device === state.tunePad.device) {
      const tpad = state.tunePad;
      if (state.tuneSendTimer) {
        clearTimeout(state.tuneSendTimer);
        state.tuneSendTimer = null;
      }
      state.tunePendingPct = null;
      state.tunePad = null;
      state.tuneInfo = null;
      updateTuneUi();
      log("Live Tuning controller disconnected");
      setStatus("Controller disconnected", "ok", null);
      await tpad.close();
    }
  });
}

function detectRecommendedOptions() {
  const plat = String(navigator.userAgentData?.platform || navigator.platform || "").toLowerCase();
  const ua = String(navigator.userAgent || "").toLowerCase();
  const isApple = /mac|iphone|ipad|ipod/.test(plat) || /mac os x|iphone|ipad|ipod/.test(ua);
  const isLinux = /linux|cros/.test(plat) || (/linux|steamdeck|cros/.test(ua) && !/android/.test(ua));
  if (isApple) {
    return { variant: "switch1", xbox: "elite-legacy" };
  }
  if (isLinux) {
    return { variant: "switch2", xbox: "elite" };
  }
  return { variant: "switch2", xbox: "series" };
}

async function init() {
  try {
    if (localStorage.getItem("u2w_has_backup") === "1") applyBackupBtn(true);
  } catch {}
  const osDefaults = detectRecommendedOptions();
  state.variant = osDefaults.variant;
  state.xbox = osDefaults.xbox;
  setToggleGroup("#opt-variant button", "value", state.variant);
  setToggleGroup("#opt-xbox button", "value", state.xbox);
  if (!("hid" in navigator)) {
    $("nohid-banner").hidden = false;
    $("connect-btn").disabled = true;
    $("dongle-connect-btn").disabled = true;
    $("tune-connect-btn").disabled = true;
    $("motion-connect-btn").disabled = true;
    $("backups-open-btn").disabled = true;
    $("backup-btn").disabled = true;
    $("backup-full-btn").disabled = true;
    $("dongle-rf-toggle").disabled = true;
    $("dongle-force").disabled = true;
    $("backup-card")?.classList.add("is-inactive");
    $("dongle-card")?.classList.add("is-inactive");
    $("fw-hero-card")?.classList.add("is-inactive");
    $("tune-hero-card")?.classList.add("is-inactive");
  }
  updateHeroArt();
  setupTabs();
  setupOptions();
  setupDialogsAndButtons();
  setupDisconnectListener();
  window.addEventListener("gamepadconnected", () => {
    const gp = getActiveGamepad();
    if (gp) {
      state.gpMode = detectControllerMode(gp.id, { tuneInfo: state.tuneInfo });
      updateBadge();
    }
    startGamepadPolling();
    if (state.activeTab === "diagnostics") tryAutoAttachMotion();
  });
  window.addEventListener("focus", () => {
    if (state.activeTab === "diagnostics") tryAutoAttachMotion();
  });
  window.addEventListener("gamepaddisconnected", () => {
    const gp = getActiveGamepad();
    state.gpMode = gp ? detectControllerMode(gp.id, { tuneInfo: state.tuneInfo }) : "";
    updateBadge();
  });
  const initGp = getActiveGamepad();
  if (initGp) {
    state.gpMode = detectControllerMode(initGp.id, { tuneInfo: state.tuneInfo });
  }
  updateBadge();
  updateRingAndReview();
  updateTuneUi();
  resetCircularity();
  await refreshBackupsUi().catch((e) => log(`IndexedDB unavailable: ${e.message}`));
  state.backupsReady = true;
  updateReviewSummary();
}

init();
