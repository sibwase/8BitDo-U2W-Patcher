/*
 * End-to-end host test: controller (rf_combo.c) and dongle (../u2w_dongle/rf_combo_rx.c) hooks run
 * against small models of the stock ring, packet builder, RX handler and ACK.
 *
 * cc -std=gnu99 -Wall -Wextra -Werror -DHOST_TEST patches/u2w/rf_combo.c \
 *     patches/u2w_dongle/rf_combo_rx.c patches/u2w/test_rf_combo.c -o /tmp/test_rf_combo
 */
#undef NDEBUG
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "rf_combo.h"
#include "s2_state.h"

/* ---- controller side model ---- */
_Alignas(4) uint8_t rf_host_ram[0x2000];
uint8_t *rf_host_rx;
uint32_t rf_host_tick;
rf_combo_state_t rf_combo_ram;
_Static_assert(sizeof(rf_combo_state_t) <= S2_RF_COMBO_RAM, "link.ld: rf_combo_ram");
#define MEM(a) (&rf_host_ram[(a) - 0x846000u])

typedef struct { uint8_t type, len, data[18]; } slot_t;
#define ring ((slot_t *)MEM(0x847034u))
#define tail (*(uint32_t *)MEM(0x8461d0u))
#define head (*(uint32_t *)MEM(0x8461d4u))
static uint8_t pad_battery, usb_battery;
static uint8_t air[64];
static uint32_t air_len, air_timeout;

int stock_rf_24g_tx(uint32_t type, const void *buf, uint32_t len, uint32_t arg) {
    (void)arg;
    if (head - tail > 3u) return 0;
    ring[head & 3u].type = (uint8_t)type;
    ring[head & 3u].len = (uint8_t)len;
    memcpy(ring[head & 3u].data, buf, len);
    head++;
    return 1;
}
void *stock_rf_ring_head(void) { return head == tail ? NULL : &ring[tail & 3u]; }

static uint32_t put_sum(uint8_t *p, uint32_t n) {
    uint32_t s = 0;
    for (uint32_t i = 0; i < n; i++) s += p[i];
    p[n] = (uint8_t)s;
    p[n + 1] = (uint8_t)(s >> 8);
    return s;
}
void stock_rf_stick_build(uint8_t *pkt, const uint8_t *data, uint32_t len) {
    pkt[0] = 0x73; pkt[1] = 0x11; pkt[2] = 0x22;
    memcpy(pkt + 3, data, len);
    put_sum(pkt, 17);
}
void stock_rf_start(const uint8_t *pkt, uint32_t len, uint32_t timeout_us) {
    memcpy(air, pkt, len);
    air_len = len;
    air_timeout = timeout_us;
}
void stock_rf_stick_send(const uint8_t *data, uint32_t len) {
    uint8_t p[20];
    stock_rf_stick_build(p, data, len);
    stock_rf_start(p, 19, 390);
}
static uint32_t link_up;
void stock_rf_set_link(uint32_t up) { link_up = up; }

/* ---- dongle side model ---- */
typedef struct { uint8_t imu[12]; uint8_t pending; } rx_state_t;
uint8_t *dongle_host_rx, dongle_host_len, dongle_host_ready, dongle_host_irq = 1, dongle_host_imu[12], dongle_host_ack[9];
rx_state_t dongle_host_state;
void rf_combo_rx(void);
void rf_combo_main(uint32_t type);

static uint8_t rx_buf[64], ack_buf[64], stick_out[14];
static int dongle_patched, acked;

static void make_ack(void) {
    dongle_host_ack[0] = 0xb1;      /* stock 0xaec: writes bytes 0..4, sums 0..6 */
    memset(dongle_host_ack + 1, 0, 4);
    put_sum(dongle_host_ack, 7);
    memcpy(ack_buf + 5, dongle_host_ack, 9);
    acked = 1;
}
static int sum_ok(const uint8_t *p, uint32_t n) {
    uint32_t s = 0;
    for (uint32_t i = 0; i < n; i++) s += p[i];
    return s == (uint32_t)(p[n] | p[n + 1] << 8);
}
void stock_rx_stick(void) {
    if (!sum_ok(rx_buf + 5, 17)) return;
    memcpy(stick_out, rx_buf + 8, 14);
    dongle_host_ready = 1;
    make_ack();
}

/* ---- one RF exchange ---- */
enum { LOSE_TX = 1, LOSE_ACK = 2, CORRUPT = 4 };
static uint32_t n_combo, n_plain, n_imu, n_poll;

static void exchange(int fault) {
    uint8_t *h = s2_rf_ring_head_hook();
    acked = 0;
    air_len = 0;
    if (!h) { /* stock 5-byte poll */
        n_poll++;
        if (!(fault & LOSE_TX)) make_ack();
    } else if (h[0] == 5) {
        s2_rf_stick_send_hook(h + 2, h[1]);
        assert(air_len == 19 || air_len == RF_COMBO_LEN);
        assert(air_timeout == (air_len == 19 ? 390u : 590u));
        if (air_len == 19) n_plain++; else n_combo++;
    } else {
        assert(h[0] == 6 && h[1] == 12);
        n_imu++;
        if (!(fault & LOSE_TX)) {
            if (dongle_patched) rf_combo_main(0x76);
            memcpy(dongle_host_imu, h + 2, 12);
            usb_battery = pad_battery;
            make_ack();
        }
    }
    if (air_len && !(fault & LOSE_TX)) {
        memcpy(rx_buf + 5, air, air_len);
        if (fault & CORRUPT) rx_buf[5 + (uint32_t)rand() % air_len] ^= (uint8_t)(1 + rand() % 255);
        dongle_host_len = (uint8_t)air_len;
        if (dongle_patched) rf_combo_rx(); else stock_rx_stick();
        dongle_host_ready = 0;                  /* stock main loop: publish sticks, then our hook */
        if (dongle_patched) rf_combo_main(0x73);
        assert(dongle_host_irq == 1);
    }
    if (acked && !(fault & LOSE_ACK)) {
        assert(sum_ok(ack_buf + 5, 7));
        rf_host_rx = ack_buf;
        s2_rf_ack_hook(1);
        if (h) tail++;
    }
}

static uint32_t now;     /* ms since reset() */

static void reset(int patched) {
    now = 0;
    memset(rf_host_ram, 0, sizeof(rf_host_ram));
    memset(&rf_combo_ram, 0xff, sizeof(rf_combo_ram));       /* RAM is not clear at boot */
    memset(&dongle_host_state, 0xff, sizeof(dongle_host_state));
    memset(dongle_host_imu, 0, 12);
    memset(dongle_host_ack, 0, sizeof(dongle_host_ack));
    usb_battery = 0;
    memset(stick_out, 0, sizeof(stick_out));
    n_combo = n_plain = n_imu = n_poll = 0;
    dongle_patched = patched;
    dongle_host_rx = rx_buf;
    s2_rf_combo_init();
}
static void push_imu(uint32_t seq) {
    uint8_t d[12] = { 0 };
    memcpy(d, &seq, 4);
    memset(d + 4, 0xff, 8);
    s2_rf_imu_tx_hook(6, d, 12, 0);
}
static void push_stick(uint32_t seq) {
    uint8_t d[16];
    memset(d, 0xee, sizeof(d));
    memcpy(d, &seq, 4);
    if (s2_rf_stick_may_queue(head, tail, (const uint8_t *)ring)) stock_rf_24g_tx(5, d, 16, 0);
}
int s2_rf_stick_may_queue(uint32_t h, uint32_t t, const volatile uint8_t *r) { (void)r; return h - t < 2u; }
static uint32_t got_imu(void) { uint32_t v; memcpy(&v, dongle_host_imu, 4); return v; }
static uint32_t got_stick(void) { uint32_t v; memcpy(&v, stick_out, 4); return v; }

static void test_wire(void) {
    uint8_t p[RF_COMBO_LEN], ref[RF_COMBO_LEN], d[16], imu[12], out[12];
    for (int n = 0; n < 2000; n++) {
        for (int i = 0; i < 16; i++) d[i] = (uint8_t)(n ? rand() : 0xff);
        for (int i = 0; i < 12; i++) imu[i] = (uint8_t)(n ? rand() : 0xff);
        stock_rf_stick_build(p, d, 16);
        memcpy(ref, p, 19);
        rf_combo_pack(p, imu);
        assert(sum_ok(p, 17) == (memcmp(imu, (uint8_t[12]){ 0 }, 12) == 0));
        uint8_t bad[RF_COMBO_LEN];
        memcpy(bad, p, sizeof(p));
        bad[rand() % RF_COMBO_LEN] ^= (uint8_t)(1 + rand() % 255);
        memset(out, 0x5a, 12);
        assert(!rf_combo_unpack(bad, out) && out[0] == 0x5a && out[11] == 0x5a);
        assert(rf_combo_unpack(p, out) && !memcmp(out, imu, 12) && !memcmp(p, ref, 19));
    }
}

/* 1 kHz exchanges, sticks always moving, IMU every imu_ms; returns delivered IMU samples. */
static uint32_t run(uint32_t ms, uint32_t imu_ms, int loss_pct) {
    uint32_t seen = 0, last_imu = got_imu(), last_stick = got_stick(), stale = 0;
    for (uint32_t end = now + ms; now < end;) {
        uint32_t t = ++now;
        push_stick(t);
        if (t % imu_ms == 0) push_imu(t);
        int f = 0;
        if (rand() % 100 < loss_pct) f = 1 << (rand() % 3);
        exchange(f);
        uint32_t i = got_imu(), s = got_stick();
        assert(i >= last_imu && s >= last_stick && i <= t && s <= t);   /* never goes back in time */
        stale = i != last_imu ? 0 : stale + 1;
        assert(stale < 100);
        seen += i != last_imu;
        last_imu = i;
        last_stick = s;
    }
    return seen;
}

/* Main loop passes every 0.1 ms, stick frames every frame_us (0 = none); returns polls per second. */
static uint32_t poll_rate(uint32_t frame_us, uint32_t *max_gap_us, uint32_t *unsynced) {
    uint32_t last = 0, next = frame_us, polls = 0;
    *max_gap_us = *unsynced = 0;
    for (uint32_t us = 0; us < 10000000u; us += 100u) {
        int frame = frame_us && us >= next;
        if (frame) { next += frame_us; (*MEM(0x8463fcu))++; }
        if (!s2_rf_imu_poll_due((us - last) * 16u)) continue;
        if (us - last > *max_gap_us) *max_gap_us = us - last;
        *unsynced += !frame;
        last = us;
        polls++;
    }
    return polls / 10u;
}

static void test_poll(void) {
    uint32_t gap, un, r;
    reset(1);
    r = poll_rate(1050, &gap, &un);
    assert(r >= 320 && r <= 334);                       /* no combined packets: stock-link rate */
    rf_combo_ram.cap = 1;
    for (uint32_t f = 900; f <= 1200; f += 50) {
        r = poll_rate(f, &gap, &un);
        assert(r >= 398 && r <= 401 && gap <= 3 * f + 200u && un <= 1);
    }
    r = poll_rate(0, &gap, &un);                        /* stick frames stop: IMU keeps going */
    assert(r >= 240 && gap <= 4100);
    assert(s2_rf_imu_poll_due(0xffffffffu) == 1u);
    printf("PASS: IMU polls follow stick frames at 400 Hz, with a fallback\n");
}

/* Stick frames every ~1.07 ms with IMU delays, uneven main loop passes: how many frames get scanned? */
static uint32_t scan_rate(int cap, int usb) {
    reset(1);
    rf_combo_ram.cap = (uint8_t)cap;
    *MEM(0x846524u) = (uint8_t)usb;
    uint32_t last = 0, next = 1070, base = 1070, got = 0, frames = 0;
    uint8_t taken = 0;
    for (uint32_t us = 0; us < 10000000u; us += rand() % 3 ? 100u : 550u) {
        while (us >= next) {
            (*MEM(0x8463fcu))++; frames++; base += 1070;
            next = base + (rand() % 5 < 2 ? (uint32_t)rand() % 600u : 0u);
        }
        uint32_t limit = s2_rf_scan_interval((us - last) * 16u);
        assert(cap || usb || limit == 16000u);
        if ((us - last) * 16u <= limit) continue;
        assert(us - last <= 2100u);
        last = us;
        got += *MEM(0x8463fcu) != taken;
        taken = *MEM(0x8463fcu);
    }
    return got * 1000u / frames;
}

static void test_scan(void) {
    uint32_t a = scan_rate(0, 0), b = scan_rate(1, 0), c = scan_rate(0, 1);
    printf("scanned stick frames: stock timer %u.%u%%, on arrival %u.%u%%, cable %u.%u%%\n",
           a / 10, a % 10, b / 10, b % 10, c / 10, c % 10);
    assert(b > 970u && b > a + 50u);
    assert(c > 970u && c > a + 50u);
}

#ifdef S2_RF_DIAG
/* Known traffic in, the same numbers out of the 12 IMU bytes. */
static void test_diag(void) {
    reset(1);
    uint32_t frames = 0, req = 0, due_at = 0, last = 0, refused = 0, seen = 0, fr_us = 0, rep_us = 0, rq_us = 0, rep = 0;
    uint16_t bytes = 0;
    uint8_t want[4][2];                     /* per ring slot, when its stick packet was queued */
    for (uint32_t us = 0; us < 2000000u; us += 50u) {
        rf_host_tick = us * 16u;
        if (us % 1050u == 0) { frames++; bytes += 20; (*MEM(0x8463fcu))++; }
        if (req && us >= due_at) {
            req = 0; bytes += 18; rep++; rep_us = us;
            uint8_t d[12] = { 0 };
            memcpy(MEM(0x8462e4u), &bytes, 2);
            s2_rf_imu_tx_hook(6, d, 12, 0);
        }
        memcpy(MEM(0x8462e4u), &bytes, 2);
        uint8_t old = rf_combo_ram.frames;
        if (s2_rf_imu_poll_due((us - last) * 16u)) { last = us; req = 1; due_at = us + 600u; rq_us = us; }
        if (old != (uint8_t)frames) fr_us = us;
        if (us % 1000u == 0) {
            uint8_t d[16];
            memset(d, 0xee, sizeof(d));
            int ok = us % 50000u != 0 && s2_rf_stick_may_queue(head, tail, (const uint8_t *)ring) && stock_rf_24g_tx(5, d, 16, 0);
            s2_rf_diag_stick(ok);
            refused += !ok;
            if (ok) { want[(head - 1u) & 3u][0] = (uint8_t)frames; want[(head - 1u) & 3u][1] = (uint8_t)refused; }
            uint32_t n = n_combo, sent = tail & 3u;
            exchange(0);
            if (n_combo == n) continue;
            const uint8_t *p = dongle_host_imu;
            assert(p[0] == want[sent][0] && p[1] == want[sent][1]);
            assert((p[2] | p[3] << 8) == bytes && (p[4] | p[5] << 8) == (uint16_t)fr_us);
            assert((p[6] | p[7] << 8) == (uint16_t)rep_us && (p[8] | p[9] << 8) == (uint16_t)rq_us);
            assert(p[10] == (uint8_t)(rep << 4 | (frames & 15u)) && p[11] == 3u);   /* 50 us passes */
            seen++;
        }
    }
    assert(seen > 1900u && refused >= 40u && rep > 780u);
    printf("PASS: diagnostic counters arrive unchanged in %u packets\n", seen);
}
#endif

int main(void) {
    srand(1);
#ifdef S2_RF_DIAG
    test_diag();
    return 0;
#endif
    test_wire();
    test_poll();
    test_scan();
    printf("PASS: combined packets round-trip and corrupt ones are rejected\n");

    /* Stock dongle: exactly the old separate packets. */
    reset(0);
    uint32_t n = run(3000, 3, 0);
    assert(n_combo == 0 && n_imu >= 999 && n >= 999 && !rf_combo_ram.cap);
    uint32_t old_sticks = n_plain;
    printf("PASS: stock dongle: %u stick + %u IMU packets in 3000 exchanges\n", n_plain, n_imu);

    /* Patched dongle: IMU rides along and costs no exchanges. */
    reset(1);
    n = run(3000, 3, 0);
    assert(n >= 998 && n_imu <= 6 && n_combo >= 990 && n_combo + n_plain >= 2990);
    assert(n_combo + n_plain > old_sticks + 900);
    printf("PASS: patched dongle: %u stick packets, %u of them with IMU\n", n_combo + n_plain, n_combo);

    /* Faster IMU polling (500 Hz here) costs no stick packets either. */
    reset(1);
    n = run(3000, 2, 0);
    assert(n >= 1480 && n_combo + n_plain >= 2980);
    reset(1);
    run(3000, 3, 0);

    /* Battery level still gets through while the sticks keep moving. */
    for (int b = 1; b < 4; b++) {
        pad_battery = (uint8_t)b;
        run(1000, 3, 0);
        assert(usb_battery == b);
    }
    printf("PASS: battery level updates while the sticks move\n");

    /* Bookkeeping and timeout of a combined packet. */
    assert(*(uint32_t *)MEM(0x846168u) == n_combo && *(uint16_t *)MEM(0x84701au) == (uint16_t)n_combo);
    assert(*(uint32_t *)MEM(0x846fd8u) == 32 && *MEM(0x846fdcu) == 31);

    /* Sticks idle: IMU gets its own packets, idle slots still carry polls. */
    n_imu = n_poll = 0;
    for (uint32_t t = 8000; t < 8300; t++) {
        if (t % 3 == 0) push_imu(t);
        exchange(0);
    }
    assert(n_imu == 100 && n_poll >= 195);
    printf("PASS: idle sticks fall back to separate IMU packets\n");

    /* Lost packets, lost ACKs and corruption in both directions of trust. */
    for (int patched = 0; patched <= 1; patched++) {
        reset(patched);
        n = run(20000, 3, 30);
        assert(n > (patched ? 6000u : 3000u));
        printf("PASS: 30%% bad exchanges, %s dongle: %u IMU samples delivered\n",
               patched ? "patched" : "stock", n);
    }

    /* A combined packet that is lost resends the newest sample, not the old one. */
    reset(1);
    push_stick(0); exchange(0);
    push_imu(9); exchange(0);                   /* the first sample always goes separately */
    assert(rf_combo_ram.cap && got_imu() == 9 && n_combo == 0);
    push_stick(1); push_imu(10); exchange(LOSE_TX);
    push_imu(11); exchange(0);
    assert(got_imu() == 11 && got_stick() == 1 && !rf_combo_ram.fresh && head == tail);

    /* Dongle restored to stock while the controller stays on: must recover by itself. */
    push_stick(2); push_imu(12);
    dongle_patched = 0;
    memset(dongle_host_ack, 0, sizeof(dongle_host_ack));    /* rebooted */
    for (int i = 0; i < 4; i++) exchange(0);
    assert(got_stick() == 2 && !rf_combo_ram.cap);
    exchange(0);
    assert(got_imu() == 12 && link_up == 1);
    printf("PASS: recovers from loss and from a dongle that lost support\n");

    /* A queued standalone sample is not overtaken by a newer one on a stick packet. */
    reset(1);
    push_stick(0); exchange(0);
    push_stick(1); push_imu(1); push_imu(2);
    exchange(0); assert(air_len == 19);
    exchange(0); assert(got_imu() == 1);
    push_stick(2); exchange(0); assert(air_len == RF_COMBO_LEN && got_imu() == 2);

    /* RF IRQ delivers a newer combined packet while the main loop still handles a standalone one. */
    uint32_t old = 5, new = 6;
    memcpy(dongle_host_state.imu, &new, 4);
    dongle_host_state.pending = 1;
    rf_combo_main(0x77);
    memcpy(dongle_host_imu, &old, 4);           /* stock publishes the standalone sample here */
    assert(dongle_host_state.pending == 1);
    rf_combo_main(0x73);
    assert(got_imu() == new && dongle_host_state.pending == 0);
    printf("PASS: samples are never published out of order\n");
    return 0;
}
