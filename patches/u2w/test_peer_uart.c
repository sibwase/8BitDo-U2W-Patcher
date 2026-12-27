/*
 * Host test: peer_uart.c against a model of the stock peer MCU main loop, including its double read of
 * the DMA counter, and of the radio chip's main loop.
 *
 * The double read alone gives far fewer replays than the ~4 per minute seen on hardware, so the model
 * also lets the counter read 0 for a moment before it reloads (assumed, not verified on the chip). The
 * times are longer than real ones to get enough events. Some tests make the double read slower for the
 * same reason.
 *
 * cc -std=gnu99 -Wall -Wextra -Werror -DHOST_TEST patches/u2w/peer_uart.c patches/u2w/test_peer_uart.c \
 *     -o /tmp/test_peer_uart
 */
#undef NDEBUG
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "s2_state.h"

peer_uart_state_t peer_uart_ram;
_Alignas(4) uint8_t peer_host_tx[600];
uint8_t peer_host_frames;
uint16_t peer_host_rx;
uint32_t peer_host_irq = 1;

/* Time in 0.1 us. One byte at 1 Mbaud = 100. */
static uint64_t now, tx_start, tx_end;
static uint32_t tx_len, tx_done, inits, waits;
static uint8_t wire[600];
static int enabled;

/* ---- peer MCU ---- */
static uint8_t ring[256];
static uint32_t ring_pos;                   /* bytes received since its DMA was started */
static uint64_t peer_t, frame_due;
static uint32_t last_cntr, rd, replays, served;
static uint8_t par[8], par_n;
static uint32_t reads_apart = 2u;            /* 0.2 us */
static uint32_t zero_time;                  /* counter reads 0 for this long before it reloads */
static uint64_t last_byte;
static struct { uint64_t t; uint8_t frame; uint16_t bytes; } out[64];
static uint32_t out_w, out_r;

static void receive_until(uint64_t t) {
    while (tx_done < tx_len && tx_start + (tx_done + 1u) * 100u <= t) {
        ring[ring_pos++ & 255u] = wire[tx_done++];
        last_byte = tx_start + tx_done * 100u;
    }
}
static uint32_t cntr(uint64_t t) {
    receive_until(t);
    if (tx_len && (ring_pos & 255u) == 0u && t - last_byte < zero_time) return 0;
    return 256u - (ring_pos & 255u);
}
static void peer_says(uint8_t frame, uint16_t bytes) {
    peer_t += bytes * 100u;
    out[out_w & 63u].t = peer_t; out[out_w & 63u].frame = frame; out[out_w++ & 63u].bytes = bytes;
    assert(out_w - out_r < 64u);
}
static void parse(uint8_t b) {
    if (par_n == 0 && b != 0xaa) return;
    if (par_n < 8) par[par_n] = b;
    par_n++;
    if (par_n >= 4 && par_n == 4u + par[2] + 2u) {
        par_n = 0;
        if (par[1] == 0x17) { peer_t += 3200; peer_says(0, 18); served++; }    /* I2C read, reply */
    }
}
static void peer_step(void) {                /* one pass of its main loop */
    if (peer_t >= frame_due) {               /* ADC run done: average, send, next run is going */
        frame_due = peer_t + 10500u;
        peer_t += 1500u;
        peer_says(1, 20);
    }
    uint32_t s1 = cntr(peer_t), l = last_cntr;
    peer_t += reads_apart;
    if (l != s1) {
        uint32_t again = cntr(peer_t), n = l - s1;
        if (l < again) n = l + 256u - s1;
        if (n >= 256u) replays++;
        for (uint32_t i = 0; i < n; i++) { parse(ring[rd++ & 255u]); peer_t += 3u; }
        last_cntr = s1;
    }
    peer_t += 40u + (uint32_t)rand() % 20u;
}

/* ---- radio chip ---- */
uint32_t peer_host_tick(void) { now += 5; return (uint32_t)(now * 16u / 10u); }
int peer_host_tx_idle(void) { waits += now < tx_end; return now >= tx_end; }
void stock_uart_init(void) { inits++; }
int stock_uart_start(uint8_t *b) {
    uint32_t n;
    memcpy(&n, b, 4);
    assert(!(n >> 31));
    if (now < tx_end) return 0;
    receive_until(tx_end);
    assert(tx_done == tx_len && n <= 64u);
    memcpy(wire, b + 4, n);
    tx_len = n; tx_done = 0; tx_start = now; tx_end = now + n * 100u;
    return 1;
}
static uint32_t pads;
static void send(uint8_t cmd, uint8_t n) {
    uint8_t m[40] = { 0xaa, cmd, n };
    uint32_t sum = cmd + n;
    for (uint32_t i = 0; i < n; i++) { m[4 + i] = (uint8_t)rand(); sum += m[4 + i]; }
    m[4 + n] = (uint8_t)sum; m[5 + n] = (uint8_t)(sum >> 8);
    if (enabled) {
        s2_peer_uart_send_hook(m, n + 6u);
        uint32_t len;
        memcpy(&len, peer_host_tx, 4);
        assert(!!(len >> 31) == ((len & 0xffu) != n + 6u));   /* only the padded request waits for a frame */
        len &= 0x7fffffffu;
        assert((len == n + 6u || (cmd == 0x17 && len == 42u)) && !memcmp(peer_host_tx + 4, m, n + 6u));
        for (uint32_t i = n + 6u; i < len; i++) assert(peer_host_tx[4 + i] == 0);
        pads += len != n + 6u;
    } else {
        uint32_t len = n + 6u;
        memcpy(peer_host_tx, &len, 4);
        memcpy(peer_host_tx + 4, m, len);
        stock_uart_start(peer_host_tx);
    }
}

/* sync: the main loop asks after a stick frame, else on a plain timer. irq: a prepared request goes out as
 * soon as a stick frame is in (the interrupt), else at once. Returns the number of replays. */
static int irq = 1, irq_long;
static uint32_t run(int fix, uint32_t seconds, uint32_t phase, uint32_t imu_us, int sync, uint32_t *late_replays) {
    now = 1000; tx_start = tx_end = 0; tx_len = tx_done = 0;
    peer_t = 0; frame_due = 9800; replays = served = 0; par_n = 0; out_w = out_r = 0; pads = waits = 0;
    ring_pos = phase; rd = phase; last_cntr = 256u - (phase & 255u);   /* bytes it got before we counted */
    memset(ring, 0, sizeof(ring));
    peer_host_frames = 0; peer_host_rx = 0; enabled = fix;
    memset(&peer_uart_ram, 0xff, sizeof(peer_uart_ram));
    s2_peer_uart_init_hook();
    uint64_t imu = now, led = now;
    uint8_t seen = 0, in_frames = 0;
    uint32_t first = 0, sent = 0;
    *late_replays = 0;
    for (uint64_t end = now + (uint64_t)seconds * 10000000u; now < end;) {
        uint64_t pass = now + 500u + (uint32_t)rand() % (irq_long ? 11000u : 4000u);   /* main loop pass */
        while (now < pass) {
            now = now + 100u < pass ? now + 100u : pass;
            while (peer_t < now) {
                uint32_t r = replays;
                peer_step();
                if (replays != r) { if (first) (*late_replays)++; first = 1; }
            }
            while (out_r != out_w && out[out_r & 63u].t <= now) {
                peer_host_rx = (uint16_t)(peer_host_rx + out[out_r & 63u].bytes);
                if (out[out_r & 63u].frame && irq) s2_peer_uart_frame_end();
                in_frames = (uint8_t)(in_frames + out[out_r++ & 63u].frame);
            }
            if (!irq) s2_peer_uart_frame_end();
        }
        peer_host_frames = in_frames;                               /* counted by the main loop */
        if (now - led >= 300000u) { led = now; send(4, 9); }
        if (now - imu >= imu_us * 10u && (!sync || seen != peer_host_frames || now - imu > imu_us * 10u + 15000u)) {
            imu = now; send(0x17, 0); sent++;
        }
        seen = peer_host_frames;
    }
    assert(served + 64u > sent * 97u / 100u);                   /* requests still get through */
    return replays;
}

/* Replays recorded over wired USB: message sizes and stick frames as the radio chip saw them. In all of
 * them the wrap was 3..6 bytes into the last request before the frames stopped, and one more frame
 * arrived after that request. */
static uint64_t rec_t;
static void rec(uint32_t ms_x10, uint8_t frames, uint16_t bytes, uint8_t cmd, uint8_t n) {
    rec_t += ms_x10 * 1000u;
    if (rec_t < tx_end) rec_t = tx_end;
    now = rec_t;
    peer_host_frames = (uint8_t)(peer_host_frames + frames);
    peer_host_rx = (uint16_t)(peer_host_rx + bytes);
    send(cmd, n);
    s2_peer_uart_frame_end();                                    /* a stick frame comes in */
}
static void test_recorded(void) {
    for (uint32_t kind = 0; kind < 3; kind++) for (uint32_t start = 0; start < 256; start++) {
        now = rec_t = 100000; tx_start = tx_end = 0; tx_len = tx_done = 0; enabled = 1;
        s2_peer_uart_init_hook();
        peer_uart_ram.sent = (uint8_t)start; peer_uart_ram.wrap = (uint8_t)(start + 200u);
        for (uint32_t i = 0; i < 4; i++) rec(25, i & 1u ? 3 : 2, 78, 0x17, 0);
        if (kind == 1) { rec(25, 2, 78, 4, 9); rec(1, 0, 0, 0x17, 0); }      /* LED message right before it */
        else if (kind == 2) { rec(15, 1, 38, 4, 9); rec(10, 1, 20, 0x17, 0); }
        else rec(25, 2, 78, 0x17, 0);
        uint8_t wrap = (uint8_t)(peer_uart_ram.sent - 6u + 4u);              /* true position */
        assert(tx_len == 6u);
        rec(25, 1, 74, 0x17, 0);
        for (uint32_t i = 0; i < 4; i++) rec(25, 0, 90, 0x17, 0);
        int8_t e = (int8_t)(uint8_t)(peer_uart_ram.wrap - wrap);
        if (start == 0) printf("recorded pattern %u: learned position is off by %d bytes\n", kind, e);
        assert(e >= -5 && e <= 12);
        /* From now on the wrap must always fall into padding, whatever LED messages come in between. */
        rec(25, 17, 340, 0x17, 0);
        for (uint32_t i = 0; i < 4000; i++) {
            uint8_t before = peer_uart_ram.sent, cmd = i % 12u == 5u ? 4 : i % 300u == 6u ? 6 : 0x17; /* LEDs: 30 ms */
            rec(cmd == 0x17 ? 25 : 3, 2, 78, cmd, cmd == 4 ? 9 : 0);
            uint32_t at = (uint8_t)(wrap - before);
            if (at > 0u && at <= tx_len) assert(tx_len == 42u && at > 6u);
        }
    }
}

int main(void) {
    setvbuf(stdout, NULL, _IONBF, 0);
    test_recorded();
    srand(1);
    static const struct { const char *name; uint32_t imu_us; int sync; } mode[] = {
        { "400 Hz, after a stick frame", 2500, 1 }, { "333 Hz timer", 3000, 0 }, { "133 Hz timer", 7500, 0 },
    };
    for (uint32_t c = 0; c < 6; c++) {
        uint32_t m = c % 3u;
        zero_time = c < 3 ? 1u : 0u;
        uint32_t stock = 0, fixed = 0, late = 0, l, first_ok = 0, n = 24;
        for (uint32_t k = 0; k < n; k++) {
            uint32_t phase = (uint32_t)rand() & 255u;
            stock += run(0, 40, phase, mode[m].imu_us, mode[m].sync, &l);
            uint32_t r = run(1, 40, phase, mode[m].imu_us, mode[m].sync, &l);
            fixed += r; late += l; first_ok += r == 0;
            assert(inits > 0);
        }
        printf("%s %-28s replays in %u runs of 40 s: stock %u, fixed %u (%u after the first in a run; %u runs without any), "
               "last run: %u padded\n", zero_time ? "counter shows 0:" : "double read only:", mode[m].name, n, stock, fixed, late, first_ok, pads);
        if (zero_time) assert(m < 2 ? stock > 60u && late <= 5u : stock > 30u && fixed < stock);
        else assert(late == 0u);
    }
    zero_time = 1u;
    /* Built-in position: the peer missed the first 165..171 bytes, so no replay is needed to learn it. */
    for (uint32_t lost = 165; lost <= 171; lost++) for (uint32_t m = 0; m < 2; m++) {
        uint32_t l, r = run(1, 60, 256u - lost, mode[m].imu_us, mode[m].sync, &l);
        assert(r == 0u && peer_uart_ram.wrap == 171u);
    }
    printf("position as built in (165..171 bytes lost at power-on): no replays\n");
    /* A request that arrives while the peer sends a stick frame: its next poll may still hit the wrap. */
    reads_apart = 20u;
    for (irq_long = 0; irq_long < 2; irq_long++) for (uint32_t m = 0; m < 3; m++) {
        uint32_t bad = 0, good = 0, l;
        for (uint32_t k = 0; k < 8; k++) {
            irq = 0; bad += run(1, 240, 256u - 168u, mode[m].imu_us, mode[m].sync, &l);
            irq = 1; good += run(1, 240, 256u - 168u, mode[m].imu_us, mode[m].sync, &l);
        }
        printf("slow double read, 32 min, main loop pass up to %s ms, %-28s replays: %u sent at once, %u by the interrupt\n",
               irq_long ? "1.15" : "0.45", mode[m].name, bad, good);
        assert(good == 0u && (!irq_long || m == 2 || bad >= 5u));
    }
    printf("PASS: peer MCU buffer replays are avoided\n");
    return 0;
}
