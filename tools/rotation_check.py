#!/usr/bin/env python3
"""Check the rotation that the U2W sends in wired Switch 2 mode against gravity (Linux, read-only).

    sudo python3 tools/rotation_check.py 90 --save before.json

The controller adds up its gyro into one rotation. Whenever it lies still, the accelerometer shows
which way is up, so turning that direction by the rotation must give the same result every time.
The difference is the error of the rotation in degrees, however the controller was moved in between.
Rotation around the vertical axis (left/right) cannot be checked: gravity does not show it.

Lay the controller down for 5 s, move it, lay it down for 3 s or longer, and repeat.
"""
from __future__ import annotations

import argparse
import json
import math
import struct
import sys

from measure import _read_hidraw, open_device, pick_device, start_switch2

REST_DPS = 3.0         # slower than this counts as lying still
REST_S = 1.5
EDGE_S = 0.4           # left out at both ends of a rest


def bits(data: bytes, start: int, width: int) -> int:
    return int.from_bytes(data, "little") >> start & (1 << width) - 1


def decode(r: bytes) -> tuple[tuple[float, ...], tuple[float, ...], int] | None:
    """(quaternion w x y z, accelerometer in g, 12-bit clock) from a 0x09 report with the 30-byte block."""
    if len(r) < 64 or r[0] != 0x09 or r[0x0F] != 0x1E:
        return None
    rep = r[1:]
    sel = rep[0x13] & 3
    xyzw = [0.0] * 4
    xyzw[(sel + 3) & 3] = 1.0
    for k in range(3):
        xyzw[(sel + k) & 3] = bits(rep, 161 + 31 * k, 25) / (1 << 24) - 1
    n = math.sqrt(sum(c * c for c in xyzw))
    x, y, z, w = (c / n for c in xyzw)
    accel = tuple(struct.unpack_from("<h", rep, 0x21 + 4 * k)[0] / 4096 for k in range(3))
    return (w, x, y, z), accel, rep[0x0F] | (rep[0x10] & 0x0F) << 8


def mul(a, b):
    return (a[0]*b[0] - a[1]*b[1] - a[2]*b[2] - a[3]*b[3], a[0]*b[1] + a[1]*b[0] + a[2]*b[3] - a[3]*b[2],
            a[0]*b[2] - a[1]*b[3] + a[2]*b[0] + a[3]*b[1], a[0]*b[3] + a[1]*b[2] - a[2]*b[1] + a[3]*b[0])


def conj(q):
    return q[0], -q[1], -q[2], -q[3]


def rotate(q, v):
    return mul(mul(q, (0.0, *v)), conj(q))[1:]


def turn(a, b):
    """Rotation from a to b around the controller's own axes, in degrees (x = up/down, y = roll, z = left/right)."""
    d = mul(conj(a), b)
    if d[0] < 0:
        d = tuple(-c for c in d)
    s = math.sqrt(sum(c * c for c in d[1:]))
    k = math.degrees(2 * math.atan2(s, d[0])) / s if s > 1e-12 else 0.0
    return tuple(c * k for c in d[1:])


def mean(vs):
    return tuple(sum(c) / len(vs) for c in zip(*vs))


def find_rests(data):
    """[(first, last)] index pairs of the periods in which the controller lay still."""
    win = 25                                                    # 0.1 s
    still = [False] * len(data)
    for i in range(win, len(data)):
        dt = data[i][0] - data[i - win][0]
        still[i] = math.hypot(*turn(data[i - win][1], data[i][1])) / dt < REST_DPS
    rests, start = [], None
    for i, s in enumerate([*still, False]):
        if s and start is None:
            start = i
        elif not s and start is not None:
            a, b = start, i - 1
            while a < b and data[a][0] < data[start][0] + EDGE_S:
                a += 1
            while b > a and data[b][0] > data[i - 1][0] - EDGE_S:
                b -= 1
            if data[b][0] - data[a][0] >= REST_S - 2 * EDGE_S:
                rests.append((a, b))
            start = None
    return rests


def without_offset(data, offset):
    """The same rotation with a steady offset (deg/s, controller's own axes) taken out, as a console can do."""
    out = [data[0][1]]
    for p, c in zip(data, data[1:]):
        step = [math.radians(w - o * (c[0] - p[0])) for w, o in zip(turn(p[1], c[1]), offset)]
        a = math.hypot(*step)
        k = math.sin(a / 2) / a if a > 1e-12 else 0.5
        out.append(mul(out[-1], (math.cos(a / 2), *(x * k for x in step))))
    return out


def tilt_error(q_ref, up_ref, q, up):
    """(up/down, roll) in degrees: tilt according to the rotation minus tilt according to gravity."""
    said = rotate(conj(q), rotate(q_ref, up_ref))
    return [math.degrees(math.asin(max(-1, min(1, said[1]))) - math.asin(up[1])),
            math.degrees(math.atan2(-said[0], said[2]) - math.atan2(-up[0], up[2]))]


def analyse(data) -> dict:
    out, last, prev = [], None, None
    for a, b in find_rests(data):
        t = data[b][0] - data[a][0]
        up = mean([d[2] for d in data[a:b + 1]])
        g = math.hypot(*up)
        up = tuple(c / g for c in up)
        rest = {"start_s": data[a][0], "seconds": t, "g": g,
                "drift_dps": [c / t for c in turn(data[a][1], data[b][1])],
                "pitch": math.degrees(math.asin(up[1])), "roll": math.degrees(math.atan2(-up[0], up[2]))}
        if prev is not None:
            rest["error"] = tilt_error(data[last[0]][1], last[2], data[a][1], up)
            fixed = without_offset(data[prev:a + 1], out[-1]["drift_dps"])
            rest["error_no_offset"] = tilt_error(fixed[0], last[2], fixed[-1], up)
        last = (b, a, up)
        if prev is not None:
            path = [data[i] for i in range(prev, a + 1, 5)] + [data[a]]
            rest["turned"] = sum(math.hypot(*turn(p[1], q[1])) for p, q in zip(path, path[1:]))
            rest["fastest_dps"] = max(math.hypot(*turn(p[1], q[1])) / (q[0] - p[0])
                                      for p, q in zip(path, path[1:]) if q[0] - p[0] > 0.01) if len(path) > 3 else 0.0
        prev = b
        out.append(rest)
    ticks = sum((q[3] - p[3]) % 4096 for p, q in zip(data, data[1:]))
    return {"rests": out, "clock_hz": ticks / (data[-1][0] - data[0][0]), "reports": len(data)}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("seconds", type=float, nargs="?", default=60)
    ap.add_argument("--path")
    ap.add_argument("--save", help="save the raw reports as JSON")
    ap.add_argument("--load", help="analyse a saved recording instead")
    args = ap.parse_args()
    if args.load:
        with open(args.load) as f:
            raw = [(t, bytes.fromhex(h)) for t, h in json.load(f)]
    else:
        dev = pick_device(args.path)
        if dev.mode != "Switch 2 Pro":
            sys.exit(f"The controller is in {dev.mode} mode. Hold Y while plugging it in.")
        start_switch2(dev)
        raw = _read_hidraw(open_device(dev), args.seconds)
        if args.save:
            with open(args.save, "w") as f:
                json.dump([(t, r.hex()) for t, r in raw], f)
    data = [(t / 1e9, *d) for t, r in raw if (d := decode(r))]
    if len(data) < 100:
        sys.exit(f"Only {len(data)} of {len(raw)} reports have motion data.")
    t0 = data[0][0]
    data = [(t - t0, *rest) for t, *rest in data]
    res = analyse(data)
    print(f"{res['reports']} reports in {data[-1][0]:.1f} s, clock in the reports: {res['clock_hz']:.0f} Hz\n")
    print("Lying still   | before that:       | drift while still (deg/s)   | tilt by gravity | error since the previous rest (deg)")
    print("              | turned  fastest    |                             |                 | as sent          without the offset")
    print("   at    for  |   deg   deg/s      | up/down   roll  left/right  | up/down   roll  | up/down   roll   up/down   roll")
    for r in res["rests"]:
        d = r["drift_dps"]
        moved = f"{r['turned']:6.0f} {r['fastest_dps']:7.0f}" if "turned" in r else " " * 14
        errors = "  ".join(f"{e:+6.2f}" for k in ("error", "error_no_offset") for e in r.get(k, []))
        print(f"{r['start_s']:5.1f}s {r['seconds']:5.1f}s | {moved}     | {d[0]:+7.3f} {d[1]:+7.3f} {d[2]:+7.3f}"
              f"     | {r['pitch']:+6.2f} {r['roll']:+6.2f}   | {errors}")


if __name__ == "__main__":
    main()
