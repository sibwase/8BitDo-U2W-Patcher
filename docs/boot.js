/* SPDX-License-Identifier: MIT */
try {
  const t = localStorage.getItem("u2w_active_tab");
  if (t === "tuning" || t === "diagnostics") {
    document.documentElement.dataset.tab = t;
  }
} catch {}
