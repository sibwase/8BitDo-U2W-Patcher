#!/usr/bin/env python3
"""Run the compiled Switch 2 report code of a build and compare it with the same code on the PC.

    python3 patches/u2w/test_s2_target.py                      # the last switch2 build in build/

The host tests only show that the source is right. The TC32 compiler is an old GCC that can generate wrong
code: with -fno-ira-share-spill-slots it lost a term of the rotation, and nothing but this test shows that.
This simulates the machine code of s2_proto.c instruction by instruction and compares everything it sends, writes
to flash and leaves in its state with the host build: reports with random motion and with a controller lying
still, and random commands, pairing, rumble, disconnects and saved bonds.
"""
from __future__ import annotations

import argparse
import re
import subprocess
import sys
import tempfile
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

PATCHES = Path(__file__).resolve().parent
sys.path.insert(0, str(PATCHES))
from build import STOCK_SYMS, find_tc32_bin  # noqa: E402

M32 = 0xFFFFFFFF
STATE, USB_MODE, USB_ACTIVE, TICK = 0x845F08, 0x84651B, 0x846524, 0x800740
RETURN = 0xFFFFFFFE
ARG, FLASH_READ, FLASH_WRITE = 0x846000, 0x100, 0x104      # addresses the code does not use

HOST = r"""
#include <stdlib.h>
/* Every call into the code is one line, followed by what the code did and by the state it left:
 *   R <state>                  new run; B <buttons> = the inputs of the next calls
 *   C <function> <args> [hex]  call; the last argument can be a buffer
 *   E <what> <arg> <hex> <rc>  something it sent: n = Bluetooth, b = USB bulk, u = USB report, r = rumble,
 *                              a = advertising, w = flash write, e = flash erase
 *   S <state> */
static void hex(const uint8_t *p, unsigned n) { for (unsigned i = 0; i < n; i++) printf("%02x", p[i]); }
static void event(char k, unsigned arg, const uint8_t *p, unsigned n, int rc) {
    printf("E %c %u x", k, arg); hex(p, n); printf(" %d\n", rc);
}
static int busy(void) { return rand() % 10 == 0; }
int __wrap_host_gatt_notify(uint16_t c, uint16_t h, const uint8_t *p, int n) {
    (void)c; int rc = busy() ? 0x81 : 0; event('n', h, p, (unsigned)n, rc); return rc;
}
int __wrap_host_usb_bulk_send(const uint8_t *p, uint8_t n) { int rc = busy() ? -1 : 0; event('b', 0, p, n, rc); return rc; }
int __wrap_host_usb_send(const uint8_t *p, uint32_t n, uint8_t id) { event('u', id, p, n, 1); return 1; }
int __wrap_host_set_adv_data(const uint8_t *p, uint8_t n) { int rc = busy() ? 12 : 0; event('a', 0, p, n, rc); return rc; }
void __wrap_host_set_rumble(uint8_t l, uint8_t r, uint8_t d) { uint8_t v[3] = { l, r, d }; event('r', 0, v, 3, 0); }
void __real_host_flash_write(uint32_t, uint32_t, const uint8_t *);
void __wrap_host_flash_write(uint32_t a, uint32_t n, const uint8_t *p) { event('w', a, p, n, 0); __real_host_flash_write(a, n, p); }
void __real_host_flash_erase(uint32_t);
void __wrap_host_flash_erase(uint32_t a) { event('e', a, 0, 0, 0); __real_host_flash_erase(a); }

static void state(char k) { printf("%c ", k); hex((uint8_t *)&g_s2_test_state, S2_STATE_BYTES); puts(""); }
static void inputs(int usb) {
    printf("B %d %u %u %u %u %u %u %u", usb, mock_sys_tick, mock_btn, mock_raw_btn, mock_ls, mock_rs, mock_trig, mock_bat);
    for (int k = 0; k < 6; k++) printf(" %d", mock_imu[k]);
    puts("");
}
static void sample(int usb) {
    inputs(usb);
    puts("C s2_motion_sample");
    s2_motion_sample();
    state('S');
}
static void report(int usb) {
    g_sw1_test_usb = (uint8_t)usb;
    inputs(usb);
    puts("C s2_send_input_report");
    s2_send_input_report();
    state('S');
}
static void start(void) {
    memset(&g_s2_test_state, 0, sizeof(g_s2_test_state));
    memset(&s2_offset_ram, 0, sizeof(s2_offset_ram));
    memset(mock_bond_flash, 0xff, sizeof(mock_bond_flash));
    mock_sys_tick = (uint32_t)rand() * 2u;
}

static void motion(void) {
    s2_state_t *s = &g_s2_test_state;
    for (int run = 0; run < 10; run++) {
        int kind = run % 5;     /* 4: lying still long enough to learn the offset, then moving */
        start();
        s->cccd_pro2[0] = 1u;
        s->enabled_features = 0x2fu;
        state('R');
        int lim = kind == 0 ? 32767 : kind == 1 ? 8000 : 1500;
        for (int i = 0; i < (kind == 4 ? 1080 : 60); i++) {
            for (int k = 0; k < 6; k++) mock_imu[k] = (int16_t)(rand() % (2 * lim + 1) - lim);
            if (kind == 0 && i % 4 == 0) for (int k = 3; k < 6; k++) mock_imu[k] = rand() & 1 ? 32767 : -32768;
            if (kind == 4 && i < 1050) {
                static const int16_t rest[2][6] = { { -470, 7, 4190, -7, -4, 8 }, { -470, 7, 4190, -120, 190, 150 } };
                for (int k = 0; k < 6; k++) mock_imu[k] = (int16_t)(rest[run / 5][k] + rand() % 7 - 3);
            }
            mock_sys_tick += 20000u + (uint32_t)rand() % 120000u + (rand() % 50 ? 0u : 1600000u);
            sample(run & 1);
            if (rand() % 3) mock_sys_tick += (uint32_t)rand() % 60000u, report(run & 1);
        }
    }
}

static void call(const char *fn, int a, const uint8_t *p, unsigned n) {
    printf("C %s %d x", fn, a); hex(p, n); printf(" %u\n", n);
}
static void everything(void) {
    static const uint8_t cmds[] = { 0x15, 0x15, 0x15, 0x15, 0x15, 0x02, 0x02, 0x07, 0x16, 0x11, 0x18, 0x0c, 0x0c,
                                    0x10, 0x03, 0x01, 0x0a, 0x0a, 0x55 };
    static const uint8_t pair[4] = { 1, 4, 2, 3 };
    s2_state_t *s = &g_s2_test_state;
    for (int run = 0; run < 12; run++) {
        unsigned step = 0;
        start();
        s->have_ltk = rand() & 1 ? S2_BOND_VALID : 0u;
        s->flags = S2_FLAG_PAIRING_OPEN;
        state('R');
        for (int i = 0; i < 150; i++) {
            int usb = rand() % 3 == 0, what = rand() % 16;
            uint8_t p[80];
            mock_sys_tick += (uint32_t)rand() % 2000000u;
            mock_btn = (uint32_t)rand() ^ (uint32_t)rand() << 16; mock_raw_btn = (uint32_t)rand() << 4;
            mock_ls = (uint32_t)rand() * 2u; mock_rs = (uint32_t)rand() * 2u; mock_trig = (uint16_t)rand();
            mock_bat = (uint8_t)(rand() % 101);
            for (unsigned k = 0; k < sizeof(p); k++) p[k] = (uint8_t)rand();
            g_sw1_test_usb = (uint8_t)usb;
            if (what < 9) {
                int via = rand() % 4 == 0;
                uint8_t *c = p + (via ? 33 : 0);
                unsigned n = (via ? 33u : 0u) + 8u + (rand() % 8 ? 20u : (unsigned)rand() % 20u);
                c[0] = cmds[(unsigned)rand() % sizeof(cmds)]; c[2] = (uint8_t)(rand() & 1); c[3] = (uint8_t)(rand() % 6);
                if (c[0] == 0x15u && rand() % 6) c[3] = pair[step++ & 3u];
                if (c[0] == 0x02u) { c[8] &= 0x7fu; c[12] = (uint8_t)(rand() & 0xff); c[13] = (uint8_t)(0x30 + rand() % 3); c[14] = 1u; c[15] = 0u; }
                if (c[0] == 0x0au) { c[3] = 2u; c[8] &= 7u; }
                if (c[0] == 0x0cu) c[8] |= 0x26u;
                inputs(usb); call("s2_handle_command_bytes", via, p, n);
                s2_handle_command_bytes((uint8_t)via, p, (uint16_t)n);
            } else if (what < 12) {
                p[2] = (uint8_t)(3 + 33); p[3] = 0u; p[9] = (uint8_t)(rand() & 2);
                p[10] = (uint8_t)(rand() % 5 ? 0x40 | (p[10] & 0x3f) : 0); p[26] = (uint8_t)(rand() % 5 ? 0x40 | (p[26] & 0x3f) : 0);
                inputs(usb); call("s2_vib_write_cb", 0, p, 48);
                s2_vib_write_cb(p);
            } else if (what < 14) {
                if (rand() % 3 == 0) sample(usb);
                if (rand() % 3 == 0) s->cccd_pro2[0] ^= 1u;
                s->cccd_common[0] = 1u;
                state('T'); report(usb);
                continue;
            } else if (what == 14) {
                int c = rand() & 1, e = rand() & 1, o = rand() & 1;
                inputs(usb); printf("C s2_service_ble %u %d %d %d\n", mock_sys_tick >> 16, c, e, o);
                s2_service_ble((uint16_t)(mock_sys_tick >> 16), (uint8_t)c, (uint8_t)e, (uint8_t)o);
            } else {
                int o = rand() & 1;
                inputs(usb); printf("C s2_on_ble_disconnect %u %d\n", mock_sys_tick >> 16, o);
                s2_on_ble_disconnect((uint16_t)(mock_sys_tick >> 16), (uint8_t)o);
                state('S');
                s->flags |= S2_FLAG_PAIRING_OPEN;
                step = 0;
                state('T');
                continue;
            }
            state('S');
        }
    }
}

int main(int argc, char **argv) {
    (void)argc;
    srand((unsigned)atoi(argv[2]));
    if (argv[1][0] == 'm') motion(); else everything();
    return 0;
}
"""
WRAPPED = ("gatt_notify", "usb_bulk_send", "usb_send", "set_adv_data", "set_rumble", "flash_write", "flash_erase")


def sx(v: int, n: int) -> int:
    return v - (1 << n) if v >> (n - 1) & 1 else v


class Cpu:
    """The TC32 instructions the compiler uses: Thumb-1 under other names."""

    def __init__(self, dis: str, dump: str, syms: dict[str, int], stubs: dict[int, object]):
        self.code: dict[int, tuple] = {}
        self.mem: dict[int, int] = {}
        for line in dis.splitlines():
            m = re.match(r"^ +([0-9a-f]+):\t((?:[0-9a-f]{4} ?|[0-9a-f]{8} ?)+)\s*\t([^\t]+)(?:\t([^;]*))?", line)
            if not m:
                continue
            if m[3].startswith("t"):
                self.code[int(m[1], 16)] = (m[3].strip(), self.operands((m[4] or "").strip()),
                                            len(m[2].replace(" ", "")) // 2, m[0])
        for m in re.finditer(r"^ ([0-9a-f]+) ((?:[0-9a-f]{2,8} ){1,4})", dump, re.M):
            for i, b in enumerate(bytes.fromhex(m[2])):
                self.mem[int(m[1], 16) + i] = b
        self.syms, self.stubs = syms, stubs
        self.r = [0] * 16
        self.n = self.z = self.c = self.v = 0

    @staticmethod
    def reg(t: str) -> int:
        return {"ip": 12, "sp": 13, "lr": 14, "pc": 15}.get(t) or int(t[1:])

    def operands(self, text: str):
        text = re.sub(r"<[^>]*>", "", text).strip()
        out = []
        for t in re.findall(r"\{[^}]*\}|\[[^\]]*\]|[^,\s\[{]+", text):
            if t[0] == "{":
                regs = []
                for p in t[1:-1].split(","):
                    a, _, b = p.strip().partition("-")
                    regs += range(self.reg(a), self.reg(b or a) + 1)
                out.append(("list", regs))
            elif t[0] == "[":
                p = [x.strip() for x in t[1:-1].split(",")]
                off = p[1] if len(p) > 1 else "#0"
                out.append(("mem", self.reg(p[0]), ("imm", int(off[1:])) if off[0] == "#" else ("reg", self.reg(off))))
            elif t[0] == "#":
                out.append(("imm", int(t[1:])))
            elif re.fullmatch(r"r\d+!?|ip|sp|lr|pc", t):
                out.append(("reg", self.reg(t.rstrip("!"))))
            else:
                out.append(("addr", int(t, 16)))
        return out

    def load(self, a: int, n: int) -> int:
        if a % n:
            raise RuntimeError(f"unaligned {n}-byte access at {a:#x}")
        return sum(self.mem.get(a + i, 0) << 8 * i for i in range(n))

    def store(self, a: int, v: int, n: int) -> None:
        if a % n:
            raise RuntimeError(f"unaligned {n}-byte access at {a:#x}")
        for i in range(n):
            self.mem[a + i] = v >> 8 * i & 255

    def val(self, o) -> int:
        return o[1] if o[0] == "imm" else self.r[o[1]]

    def nz(self, v: int) -> int:
        v &= M32
        self.n, self.z = v >> 31, int(v == 0)
        return v

    def add(self, a: int, b: int, c: int = 0) -> int:
        t = a + b + c
        self.c = t >> 32
        self.v = (~(a ^ b) & (a ^ t)) >> 31 & 1
        return self.nz(t)

    def cond(self, c: str) -> bool:
        n, z, cy, v = self.n, self.z, self.c, self.v
        return bool({"eq": z, "ne": not z, "cs": cy, "cc": not cy, "mi": n, "pl": not n, "vs": v, "vc": not v,
                     "hi": cy and not z, "ls": not cy or z, "ge": n == v, "lt": n != v,
                     "gt": not z and n == v, "le": z or n != v}[c])

    def run(self, name: str, *args: int) -> int:
        r = self.r
        r[:4] = [*args, 0, 0, 0, 0][:4]
        r[13], r[14] = 0x847E00, RETURN
        pc, steps = self.syms[name], 0
        while pc != RETURN:
            steps += 1
            if steps > 300000:
                raise RuntimeError("does not end")
            if pc in self.stubs:
                r[0] = (self.stubs[pc](self) or 0) & M32
                r[1] = r[2] = r[3] = r[12] = 0xDEADBEEF     # a function may change these
                pc = r[14] & ~1
                continue
            if pc not in self.code:
                raise RuntimeError(f"no code at {pc:#x}")
            op, o, size, text = self.code[pc]
            nxt = pc + size
            if op in ("tadds", "tsubs", "tands", "tors", "txors", "tbclrs", "tmuls", "taddcs", "tsubcs",
                      "tshftls", "tshftrs", "tasrs"):
                d = o[0][1]
                a, b = (r[d], self.val(o[1])) if len(o) == 2 else (self.val(o[1]), self.val(o[2]))
                if op == "tadds":
                    r[d] = self.add(a, b)
                elif op == "tsubs":
                    r[d] = self.add(a, ~b & M32, 1)
                elif op == "taddcs":
                    r[d] = self.add(a, b, self.c)
                elif op == "tsubcs":
                    r[d] = self.add(a, ~b & M32, self.c)
                elif op in ("tshftls", "tshftrs", "tasrs"):
                    b &= 255
                    if b and op == "tshftls":
                        self.c = a >> 32 - b & 1 if b <= 32 else 0
                        a = a << b
                    elif b and op == "tshftrs":
                        self.c = a >> b - 1 & 1
                        a >>= b
                    elif b:
                        self.c = sx(a, 32) >> min(b, 32) - 1 & 1
                        a = sx(a, 32) >> min(b, 31)
                    r[d] = self.nz(a)
                else:
                    r[d] = self.nz({"tands": a & b, "tors": a | b, "txors": a ^ b, "tbclrs": a & ~b, "tmuls": a * b}[op])
            elif op == "tmovs":
                r[o[0][1]] = self.nz(self.val(o[1]))
            elif op == "tmov":
                r[o[0][1]] = self.val(o[1])
            elif op == "tnegs":
                r[o[0][1]] = self.add(0, ~self.val(o[1]) & M32, 1)
            elif op == "tmovns":
                r[o[0][1]] = self.nz(~self.val(o[1]))
            elif op in ("tadd", "tsub"):        # no flags
                a, b = (r[o[0][1]], self.val(o[1])) if len(o) == 2 else (self.val(o[1]), self.val(o[2]))
                r[o[0][1]] = (a + b if op == "tadd" else a - b) & M32
            elif op == "tcmp":
                self.add(r[o[0][1]], ~self.val(o[1]) & M32, 1)
            elif op == "tnand":                 # and, flags only
                self.nz(r[o[0][1]] & self.val(o[1]))
            elif op.startswith(("tloadr", "tstorer")):
                _, base, off = o[1]
                a = ((pc + 4 & ~3) if base == 15 else r[base]) + self.val(off) & M32
                kind = op[6:] if op[1] == "l" else op[7:]
                n = {"": 4, "h": 2, "sh": 2, "b": 1, "sb": 1}[kind]
                if op[1] == "s":
                    self.store(a, r[o[0][1]], n)
                else:
                    v = self.load(a, n)
                    r[o[0][1]] = sx(v, 8 * n) & M32 if kind[:1] == "s" else v
            elif op in ("tstorem", "tloadm"):
                a = r[o[0][1]]
                for k in o[1][1]:
                    if op == "tstorem":
                        self.store(a, r[k], 4)
                    else:
                        r[k] = self.load(a, 4)
                    a += 4
                if op == "tstorem" or o[0][1] not in o[1][1]:
                    r[o[0][1]] = a
            elif op == "tpush":
                r[13] -= 4 * len(o[0][1])
                for i, k in enumerate(o[0][1]):
                    self.store(r[13] + 4 * i, r[k], 4)
            elif op == "tpop":
                for i, k in enumerate(o[0][1]):
                    v = self.load(r[13] + 4 * i, 4)
                    if k == 15:
                        nxt = v & ~1
                    else:
                        r[k] = v
                r[13] += 4 * len(o[0][1])
            elif op == "tjl":
                r[14] = nxt | 1
                nxt = o[0][1]
            elif op == "tjex":
                nxt = r[o[0][1]] & ~1
            elif op == "tj":
                nxt = o[0][1]
            elif op[:2] == "tj" and len(op) == 4:
                nxt = o[0][1] if self.cond(op[2:]) else nxt
            else:
                raise RuntimeError(f"unknown instruction: {text}")
            pc = nxt
        return r[0]


def aes128(key: bytes, block: bytes) -> bytes:
    def x2(a: int) -> int:
        return (a << 1 ^ (a >> 7) * 0x11B) & 255

    sbox = [0x63] * 256
    p = q = 1
    while True:                         # p goes through all values, q is its inverse
        p ^= x2(p)
        for n in (1, 2, 4):
            q ^= q << n & 255
        q ^= (q >> 7) * 9
        sbox[p] = (q ^ (q << 1 | q >> 7) & 255 ^ (q << 2 | q >> 6) & 255
                   ^ (q << 3 | q >> 5) & 255 ^ (q << 4 | q >> 4) & 255 ^ 0x63)
        if p == 1:
            break
    s, k, rcon = [a ^ b for a, b in zip(block, key)], list(key), 1
    for rnd in range(10):
        s = [sbox[s[(i + 4 * (i % 4)) % 16]] for i in range(16)]
        if rnd < 9:
            s = [x2(s[i]) ^ x2(s[n]) ^ s[n] ^ s[i & 12 | (i + 2) % 4] ^ s[i & 12 | (i + 3) % 4]
                 for i in range(16) for n in [i & 12 | (i + 1) % 4]]
        for i in range(16):
            k[i] ^= k[i - 4] if i > 3 else sbox[k[12 + (i + 1) % 4]] ^ (rcon if i == 0 else 0)
        rcon = x2(rcon)
        s = [a ^ b for a, b in zip(s, k)]
    return bytes(s)


def compare(job: tuple[str, str, dict[str, int], str]) -> tuple[int, str]:
    dis, dump, syms, text = job
    lines = text.splitlines()
    st = STOCK_SYMS
    want: list[list[str]] = []          # what the host build did in this call
    flash: dict[int, int] = {}
    inp = [0] * 14

    def blob(c: Cpu, a: int, n: int) -> bytes:
        return bytes(c.mem.get(a + i, 0) for i in range(n))

    def event(kind: str, arg: int, data: bytes) -> int:
        got = f"{kind} {arg} x{data.hex()}"
        if not want or " ".join(want[0][:3]) != got:
            raise RuntimeError(f"differs\n  host   {' '.join(want[0][:3]) if want else 'nothing'}\n  target {got}")
        return int(want.pop(0)[3])

    def get_imu(c: Cpu) -> None:
        for p, v in zip([*c.r[:4], c.load(c.r[13], 4), c.load(c.r[13] + 4, 4)], inp[8:]):
            c.store(p, v, 2)

    def put(c: Cpu, a: int, data: bytes) -> None:
        for i, b in enumerate(data):
            c.mem[a + i] = b

    def aes(c: Cpu) -> None:            # the stock function takes and gives the bytes in reverse order
        put(c, c.r[2], aes128(blob(c, c.r[0], 16)[::-1], blob(c, c.r[1], 16)[::-1])[::-1])

    def erase(c: Cpu) -> None:
        event("e", c.r[0], b"")
        for i in range(0x1000):
            flash.pop(c.r[0] + i, None)

    def write(c: Cpu) -> None:
        data = blob(c, c.r[2], c.r[1])
        event("w", c.r[0], data)
        for i, b in enumerate(data):
            flash[c.r[0] + i] = flash.get(c.r[0] + i, 255) & b

    nothing = lambda c: 0  # noqa: E731
    cpu = Cpu(dis, dump, syms, {
        st["stock_get_imu"]: get_imu,
        st["stock_fill_bytes"]: lambda c: put(c, c.r[0], bytes([c.r[1] & 255]) * c.r[2]),
        st["stock_copy_bytes"]: lambda c: put(c, c.r[0], blob(c, c.r[1], c.r[2])),
        st["stock_compare_bytes"]: lambda c: int(blob(c, c.r[0], c.r[2]) != blob(c, c.r[1], c.r[2])),
        st["stock_ll_tx_fifo_num"]: nothing, st["stock_is_non_ble"]: nothing,
        st["stock_get_battery_pct"]: lambda c: inp[7],
        st["stock_gatt_notify"]: lambda c: event("n", c.r[1], blob(c, c.r[2], c.r[3])),
        st["stock_usb_ep4_send"]: lambda c: event("u", c.r[2], blob(c, c.r[0], c.r[1])),
        st["stock_ll_set_adv_data"]: lambda c: event("a", 0, blob(c, c.r[0], c.r[1])),
        st["stock_set_rumble"]: lambda c: event("r", 0, bytes(c.r[:3])),
        st["stock_flash_enable_writes"]: nothing, st["stock_flash_protect"]: nothing,
        st["stock_flash_erase_sector"]: erase, st["stock_aes_ll_encrypt"]: aes, FLASH_WRITE: write,
        FLASH_READ: lambda c: put(c, c.r[2], bytes(flash.get(c.r[0] + i, 255) for i in range(c.r[1]))),
        syms["s2_usb_bulk_send"]: lambda c: event("b", 0, blob(c, c.r[0], c.r[1])),
    })
    calls = 0
    k = 0
    while k < len(lines):
        kind, *f = lines[k].split()
        k += 1
        if kind in "RT":
            if kind == "R":
                flash.clear()
                for a in [a for a in cpu.mem if a >= 0x800000]:
                    del cpu.mem[a]
                put(cpu, 0x8449E4, bytes.fromhex("09b6bcd817e4"))       # Bluetooth address
                cpu.store(0x844904, FLASH_READ | 1, 4)
                cpu.store(0x84490C, FLASH_WRITE | 1, 4)
            put(cpu, STATE, bytes.fromhex(f[0]))
        elif kind == "B":
            inp[:] = map(int, f)
            cpu.mem[USB_MODE], cpu.mem[USB_ACTIVE] = (2, 1) if inp[0] else (0, 0)
            for a, v in zip((TICK, 0x846D44, 0x845FE8, 0x846D48, 0x846D4C), inp[1:6]):
                cpu.store(a, v, 4)
            cpu.store(0x846D50, inp[6], 2)
        elif kind == "C":
            call = lines[k - 1]
            while lines[k][0] == "E":
                want.append(lines[k].split()[1:])
                k += 1
            args = []
            for x in f[1:]:
                if x[0] == "x":
                    put(cpu, ARG, bytes.fromhex(x[1:]))
                    args.append(ARG)
                else:
                    args.append(int(x))
            if f[0] == "s2_vib_write_cb":
                args = [ARG]
            calls += 1
            try:
                cpu.run(f[0], *args)
                if want:
                    raise RuntimeError(f"did not do: {' '.join(want[0])}")
                got = blob(cpu, STATE, len(lines[k]) // 2 - 1).hex()
                if got != lines[k].split()[1]:
                    raise RuntimeError(f"leaves another state\n  host   {lines[k].split()[1]}\n  target {got}")
            except RuntimeError as exc:
                return calls, f"{call}\n  {exc}"
    return calls, ""


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--build", type=Path, default=PATCHES / "build", help="build folder with patch.elf")
    ap.add_argument("--src", type=Path, default=PATCHES, help="folder with the sources of that build")
    args = ap.parse_args()
    tools = find_tc32_bin()
    dis, dump, nm = (subprocess.run([tools / f"tc32-elf-{t}", args.build / "patch.elf"], check=True, capture_output=True,
                                    text=True).stdout if t == "nm" else
                     subprocess.run([tools / "tc32-elf-objdump", t, args.build / "patch.elf"], check=True,
                                    capture_output=True, text=True).stdout for t in ("-d", "-s", "nm"))
    syms = {p[2]: int(p[0], 16) for line in nm.splitlines() if len(p := line.split()) == 3}
    with tempfile.TemporaryDirectory() as tmp:
        c = Path(tmp) / "host.c"
        test = (args.src / "test_s2_proto.c").read_text()
        if "s2_offset_ram" not in test:
            test = test.replace("s2_state_t g_s2_test_state;", "s2_state_t g_s2_test_state;\nstatic int s2_offset_ram;")
        c.write_text(test.replace("int main(void)", "int tests(void)") + HOST)
        subprocess.run(["cc", "-std=gnu99", "-w", "-DHOST_TEST", f"-I{args.src}", c, *(args.src / f for f in
                        ("csa2.c", "s2_cfg.c", "s2_gatt.c", "s2_proto.c")), *(f"-Wl,--wrap=host_{w}" for w in WRAPPED),
                        "-o", Path(tmp) / "host"], check=True)
        jobs = [(dis, dump, syms, subprocess.run([Path(tmp) / "host", what, str(seed)], check=True, capture_output=True,
                                                 text=True).stdout) for what in ("motion", "everything") for seed in (1, 2)]
    with ProcessPoolExecutor(4) as pool:
        results = list(pool.map(compare, jobs))
    for _, error in results:
        if error:
            print("FAIL: the compiled code does something else than the source:", error)
            return 1
    print(f"PASS: {sum(n for n, _ in results)} calls into the compiled code do the same as on the host!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
