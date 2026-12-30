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

int s2_peer_imu_needed_eval(int non_ble, int usb_active, uint8_t usb_mode,
                            uint8_t stock_bt, uint8_t map_len, uint8_t imu_enabled);

peer_uart_state_t peer_uart_ram;
_Alignas(4) uint8_t peer_host_tx[600];
uint8_t peer_host_frames;
uint16_t peer_host_rx;
uint32_t peer_host_irq = 1;
uint8_t peer_host_pending, peer_host_pending_time;
int peer_host_imu_needed = 1;

/* Time in 0.1 us. One byte at 1 Mbaud = 100. */
static uint64_t now, tx_start, tx_end;
static uint32_t tx_len, tx_done, inits, waits;
static int force_start_fail;
static uint8_t wire[600];
static int enabled;

/* ---- peer MCU ---- */
static uint8_t ring[256];
static uint32_t ring_pos;                   /* bytes received since its DMA was started */
static uint64_t dma_on;                     /* bytes before this are lost */
static uint64_t peer_t, frame_due;
static uint32_t last_cntr, rd, replays, served, startups;
static uint8_t par[8], par_n;
static uint32_t reads_apart = 2u;            /* 0.2 us */
static uint32_t zero_time;                  /* counter reads 0 for this long before it reloads */
static uint64_t last_byte;
static struct { uint64_t t; uint8_t cmd; uint16_t bytes; } out[64];
static uint32_t out_w, out_r;

static void receive_until(uint64_t t) {
    while (tx_done < tx_len && tx_start + (tx_done + 1u) * 100u <= t) {
        uint8_t b = wire[tx_done++];
        if (tx_start + tx_done * 100u <= dma_on) continue;
        ring[ring_pos++ & 255u] = b;
        last_byte = tx_start + tx_done * 100u;
    }
}
static uint32_t cntr(uint64_t t) {
    receive_until(t);
    if (tx_len && (ring_pos & 255u) == 0u && t - last_byte < zero_time) return 0;
    return 256u - (ring_pos & 255u);
}
static void peer_says(uint8_t cmd, uint16_t bytes) {
    peer_t += bytes * 100u;
    out[out_w & 63u].t = peer_t; out[out_w & 63u].cmd = cmd; out[out_w++ & 63u].bytes = bytes;
    assert(out_w - out_r < 64u);
}
static void parse(uint8_t b) {
    if (par_n == 0 && b != 0xaa) return;
    if (par_n < 8) par[par_n] = b;
    par_n++;
    if (par_n >= 4 && par_n == 4u + par[2] + 2u) {
        par_n = 0;
        if (par[1] == 0x17) { peer_t += 3200; peer_says(0x18, 18); served++; }  /* I2C read, reply */
        if (par[1] == 0x10) { peer_says(0x11, 7); startups++; }
    }
}
static void peer_step(void) {                /* one pass of its main loop */
    if (peer_t >= frame_due) {               /* ADC run done: average, send, next run is going */
        frame_due = peer_t + 10500u;
        peer_t += 1500u;
        peer_says(3, 20);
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
    if (force_start_fail || now < tx_end) return 0;
    receive_until(tx_end);
    assert(tx_done == tx_len && n <= 256u);
    memcpy(wire, b + 4, n);
    tx_len = n; tx_done = 0; tx_start = now; tx_end = now + n * 100u;
    return 1;
}
static uint32_t pads;
static uint8_t first_cmd;                   /* first message that was not held back */
static void send(uint8_t cmd, uint8_t n) {
    uint8_t m[200] = { 0xaa, cmd, n };
    uint32_t sum = cmd + n;
    for (uint32_t i = 0; i < n; i++) { m[4 + i] = (uint8_t)rand(); sum += m[4 + i]; }
    m[4 + n] = (uint8_t)sum; m[5 + n] = (uint8_t)(sum >> 8);
    if (enabled) {
        uint8_t held = peer_uart_ram.hold;
        s2_peer_uart_send_hook(m, n + 6u);
        if (peer_uart_ram.hold) return;                    /* the peer is not up yet */
        if (held) first_cmd = cmd;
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

/* Power-on. The radio chip sends its startup message (cmd 0x10) at 0 and stock resends it 400 ms after the
 * last try until the reply is in; only then it asks for IMU data. The peer receives from dma_us on, and its
 * main loop runs from up_us on (0: its frames never come). extra: bytes it receives that we did not send.
 *
 * sync: the main loop asks after a stick frame, else on a plain timer. irq: a prepared request goes out as
 * soon as a stick frame is in (the interrupt), else at once. Returns the number of replays. */
static int irq = 1, irq_long;
static uint32_t extra;
static uint64_t t_imu;                       /* first IMU request */
static uint32_t run(int fix, uint32_t seconds, uint32_t dma_us, uint32_t up_us, uint32_t imu_us, int sync) {
    const uint64_t t0 = now = 1000;
    tx_start = tx_end = 0; tx_len = tx_done = 0;
    dma_on = now + dma_us * 10ull;
    peer_t = up_us ? now + up_us * 10ull : UINT64_MAX; frame_due = peer_t;
    replays = served = startups = 0; par_n = 0; out_w = out_r = 0; pads = waits = 0;
    memset(ring, 0, sizeof(ring));
    ring_pos = extra; rd = 0; last_cntr = 256u;
    peer_host_frames = (uint8_t)rand(); peer_host_rx = 0; enabled = fix;
    memset(&peer_uart_ram, 0xff, sizeof(peer_uart_ram));
    s2_peer_uart_init_hook();
    uint64_t imu = 0, led = now, resend = now;
    uint8_t seen = 0, in_frames = peer_host_frames;
    uint32_t sent = 0;
    first_cmd = 0; t_imu = 0;
    peer_host_pending = 0x10; peer_host_pending_time = (uint8_t)(peer_host_tick() >> 24);
    uint8_t stamp = peer_host_pending_time;
    send(0x10, 164);
    for (uint64_t end = now + (uint64_t)seconds * 10000000u; now < end;) {
        uint64_t pass = now + 500u + (uint32_t)rand() % (irq_long ? 11000u : 4000u);   /* main loop pass */
        while (now < pass) {
            now = now + 100u < pass ? now + 100u : pass;
            while (peer_t < now) peer_step();
            while (out_r != out_w && out[out_r & 63u].t <= now) {
                uint8_t cmd = out[out_r & 63u].cmd;
                peer_host_rx = (uint16_t)(peer_host_rx + out[out_r++ & 63u].bytes);
                if (cmd == 3 && irq) s2_peer_uart_frame_end();
                in_frames = (uint8_t)(in_frames + (cmd == 3));
                if (cmd == 0x11) { peer_host_pending = 0; if (!imu) imu = now; }
            }
            if (!irq) s2_peer_uart_frame_end();
        }
        peer_host_frames = in_frames;                               /* counted by the main loop */
        if (peer_host_pending && (now - resend > 4000000u || stamp != peer_host_pending_time)) {
            if (stamp != peer_host_pending_time)                    /* must look like long ago to stock */
                assert((uint32_t)(peer_host_tick() - ((uint32_t)peer_host_pending_time << 24)) > 400u * 16000u);
            resend = now; peer_host_pending_time = stamp;
            send(0x10, 164);
        }
        if (now - led >= 300000u) { led = now; send(4, 9); }
        if (imu && now - imu >= imu_us * 10u && (!sync || seen != peer_host_frames || now - imu > imu_us * 10u + 15000u)) {
            if (!t_imu) t_imu = now - t0;
            imu = now; send(0x17, 0); sent++;
        }
        seen = peer_host_frames;
    }
    if (up_us) assert(startups > 0 && sent > 0 && served + 64u > sent * 97u / 100u);   /* requests still get through */
    return replays;
}

int main(void) {
    setvbuf(stdout, NULL, _IONBF, 0);
    srand(1);
    static const struct { const char *name; uint32_t imu_us; int sync; } mode[] = {
        { "400 Hz, after a stick frame", 2500, 1 }, { "333 Hz timer", 3000, 0 }, { "133 Hz timer", 7500, 0 },
    };
    zero_time = 1u;
    /* The start-up time of the peer must not matter: receiving before, during or after our first messages. */
    static const uint32_t dma[] = { 0, 1000, 1690, 3000, 29000, 35000, 95000, 420000 };
    static const uint32_t init[] = { 100, 45000, 560000 };          /* its sensor setup after that */
    for (uint32_t m = 0; m < 3; m++) {
        uint32_t stock = 0, fixed = 0, n = 0;
        uint64_t latest = 0;
        for (uint32_t i = 0; i < 8; i++) for (uint32_t k = 0; k < 3; k++, n++) {
            uint32_t up = dma[i] + init[k];
            stock += run(0, 40, dma[i], up, mode[m].imu_us, mode[m].sync);
            fixed += run(1, 40, dma[i], up, mode[m].imu_us, mode[m].sync);
            assert(first_cmd == 0x10 && startups == 1u);
            s2_peer_uart_frame_end();                       /* a prepared request already counts as sent */
            receive_until(tx_end);
            assert((uint8_t)ring_pos == peer_uart_ram.sent);
            uint64_t wait = t_imu - up * 10ull;
            if (wait > latest) latest = wait;
        }
        printf("%-28s replays in %u power-ons of 40 s: stock %u, fixed %u; first IMU request at most %u ms after the peer is up\n",
               mode[m].name, n, stock, fixed, (unsigned)(latest / 10000u));
        assert(stock > 30u && fixed == 0u && latest < 500000u);
    }
    /* Measured on one controller: the wrap comes 1..4 bytes early. */
    for (extra = 0; extra <= 5; extra++) for (uint32_t m = 0; m < 3; m++)
        assert(run(1, 60, 3000, 48000, mode[m].imu_us, mode[m].sync) == 0u);
    extra = 0;
    printf("0..5 unexpected bytes in the peer's buffer: no replays\n");
    /* No stick frames at all: messages must still go out in the end. */
    run(1, 5, 0, 0, 2500, 1);
    assert(!peer_uart_ram.hold && first_cmd == 0x10 && ring_pos > 170u);
    /* Another message has taken stock's resend slot: do not wait for a startup message that never comes. */
    now = 1000; tx_start = tx_end = 0; tx_len = tx_done = 0; enabled = 1; peer_host_frames = 0;
    s2_peer_uart_init_hook();
    peer_host_pending = 0x10; send(4, 9);
    assert(peer_uart_ram.hold && !tx_len);
    peer_host_frames = 1; send(4, 9);
    assert(peer_uart_ram.hold && !tx_len);
    peer_host_pending = 8; send(4, 9);
    assert(!peer_uart_ram.hold && tx_len == 15u && peer_uart_ram.sent == 15u);
    /* A request that arrives while the peer sends a stick frame: its next poll may still hit the wrap. */
    reads_apart = 20u;
    for (irq_long = 0; irq_long < 2; irq_long++) for (uint32_t m = 0; m < 3; m++) {
        uint32_t bad = 0, good = 0;
        for (uint32_t k = 0; k < 8; k++) {
            irq = 0; bad += run(1, 240, 3000, 48000, mode[m].imu_us, mode[m].sync);
            irq = 1; good += run(1, 240, 3000, 48000, mode[m].imu_us, mode[m].sync);
        }
        printf("slow double read, 32 min, main loop pass up to %s ms, %-28s replays: %u sent at once, %u by the interrupt\n",
               irq_long ? "1.15" : "0.45", mode[m].name, bad, good);
        assert(good == 0u && (!irq_long || m == 2 || bad >= 5u));
    }
    printf("PASS: peer MCU buffer replays are avoided\n");

    /* Regression: busy DMA must preserve TX_ARMED and keep sent accurate across retries. */
    now = 10000; tx_start = tx_end = 0; tx_len = tx_done = 0; force_start_fail = 0;
    memset(ring, 0, sizeof(ring)); ring_pos = 0; dma_on = 0;
    peer_host_frames = 10; peer_host_pending = 0;
    s2_peer_uart_init_hook();
    peer_uart_ram.hold = 0;
    peer_uart_ram.sent = 230;
    ring_pos = 230;
    const uint8_t imu_msg[6] = { 0xaa, 0x17, 0x00, 0x00, 0x17, 0x00 };
    const uint8_t led_msg[15] = { 0xaa, 0x04, 0x09, 0x00, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0x3a, 0x00 };
    s2_peer_uart_send_hook(imu_msg, sizeof(imu_msg));
    uint32_t armed_len = 0;
    memcpy(&armed_len, peer_host_tx, 4);
    assert(armed_len == (42u | 0x80000000u) && peer_uart_ram.sent == 230u); /* not transmitted yet */
    /* Busy longer than TX_WAIT_TICKS: frame_end returns 1 and send_hook must NOT overwrite TX_BUF or advance sent. */
    tx_end = now + 20000u;
    assert(s2_peer_uart_frame_end() == 1);
    memcpy(&armed_len, peer_host_tx, 4);
    assert(armed_len == (42u | 0x80000000u));
    s2_peer_uart_send_hook(led_msg, sizeof(led_msg));
    memcpy(&armed_len, peer_host_tx, 4);
    assert(armed_len == (42u | 0x80000000u) && peer_host_tx[5] == 0x17 && peer_uart_ram.sent == 230u);
    /* Short busy window: send_hook waits, flushes armed IMU (42 B), waits for it, then sends LED (15 B). */
    now = 40000; tx_end = now + 1000u; tx_len = tx_done = 0;
    s2_peer_uart_send_hook(led_msg, sizeof(led_msg));
    receive_until(tx_end);
    memcpy(&armed_len, peer_host_tx, 4);
    assert(armed_len == sizeof(led_msg) && peer_host_tx[5] == 0x04);
    assert((uint8_t)ring_pos == peer_uart_ram.sent && peer_uart_ram.sent == (uint8_t)(230u + 42u + 15u));

    /* Regression: failed start on unpadded message must NOT advance sent. */
    now = 60000; tx_end = 0; tx_len = tx_done = 0;
    uint8_t prev_sent = peer_uart_ram.sent;
    force_start_fail = 1;
    s2_peer_uart_send_hook(led_msg, sizeof(led_msg));
    force_start_fail = 0;
    assert(peer_uart_ram.sent == prev_sent);

    /* Regression: cold-boot watchdog (while hold != 0) keeps hold counting down and keeps padding enabled. */
    s2_peer_uart_init_hook();
    uint32_t inits_before = inits;
    peer_uart_ram.hold = 87u;
    s2_peer_uart_watchdog_hook();
    assert(inits == inits_before + 1u);
    assert(peer_uart_ram.hold == 87u && peer_uart_ram.sent == 0u && peer_uart_ram.resets == 0u);
    peer_uart_ram.hold = 0u;
    peer_uart_ram.sent = 230u;
    s2_peer_uart_send_hook(imu_msg, sizeof(imu_msg));
    memcpy(&armed_len, peer_host_tx, 4);
    assert(armed_len == (42u | 0x80000000u) && peer_uart_ram.sent == 230u);

    /* Regression: mid-session watchdog (hold == 0) cancels TX_ARMED, stays unheld, and disables padding at once. */
    inits_before = inits;
    s2_peer_uart_watchdog_hook();
    memcpy(&armed_len, peer_host_tx, 4);
    assert(inits == inits_before + 1u && armed_len == 0u);
    assert(peer_uart_ram.resets == 1u && peer_uart_ram.sent == 0u && peer_uart_ram.hold == 0u);
    peer_uart_ram.sent = 230u;
    s2_peer_uart_send_hook(imu_msg, sizeof(imu_msg));
    memcpy(&armed_len, peer_host_tx, 4);
    assert(armed_len == sizeof(imu_msg) && peer_uart_ram.sent == (uint8_t)(230u + sizeof(imu_msg)));
    s2_peer_uart_init_hook();
    assert(peer_uart_ram.resets == 0u);

    /* Regression: unneeded BLE IMU polls are dropped, PENDING_CMD cleared, and LED traffic keeps sent exact. */
    now = 90000; tx_end = 0; tx_len = tx_done = 0;
    peer_uart_ram.hold = 0u;
    peer_uart_ram.sent = 40u;
    peer_host_imu_needed = 0;
    peer_host_pending = 0x17u;
    s2_peer_uart_send_hook(imu_msg, sizeof(imu_msg));
    assert(tx_len == 0u && peer_host_pending == 0u && peer_uart_ram.sent == 40u);
    peer_host_pending = 0x10u; /* never clear non-IMU pending command */
    s2_peer_uart_send_hook(imu_msg, sizeof(imu_msg));
    assert(tx_len == 0u && peer_host_pending == 0x10u && peer_uart_ram.sent == 40u);
    s2_peer_uart_send_hook(led_msg, sizeof(led_msg));
    assert(tx_len == sizeof(led_msg) && peer_uart_ram.sent == (uint8_t)(40u + sizeof(led_msg)));
    peer_host_imu_needed = 1;

    /* Regression: unpadded busy wait times out cleanly without touching TX_BUF or leaving IRQs off. */
    now = 100000; tx_end = now + 20000u; tx_len = 15u; tx_done = 0u;
    peer_host_tx[0] = 15u; peer_host_tx[1] = 0u; peer_host_tx[2] = 0u; peer_host_tx[3] = 0u;
    peer_host_tx[5] = 0x04u;
    prev_sent = peer_uart_ram.sent;
    s2_peer_uart_send_hook(imu_msg, sizeof(imu_msg));
    assert(peer_host_irq == 1u && peer_host_tx[5] == 0x04u && peer_uart_ram.sent == prev_sent);

    /* Regression: truth table for s2_peer_imu_needed_eval across 2.4G, BT, wired D-Input, and wired Switch 1. */
    assert(s2_peer_imu_needed_eval(1, 0, 0u, 5u, 198u, 0u) == 1); /* 2.4G always polls */
    assert(s2_peer_imu_needed_eval(0, 1, 1u, 0u, 113u, 0u) == 1); /* BT switch + wired D-Input + Switch 1 slot */
    assert(s2_peer_imu_needed_eval(0, 1, 1u, 5u, 198u, 0u) == 1); /* BT switch + wired D-Input + Xbox series slot */
    assert(s2_peer_imu_needed_eval(0, 1, 1u, 6u, 219u, 0u) == 1); /* BT switch + wired D-Input + Xbox elite slot */
    assert(s2_peer_imu_needed_eval(0, 1, 2u, 5u, 198u, 1u) == 1); /* BT switch + wired Switch 1 IMU on + Xbox slot */
    assert(s2_peer_imu_needed_eval(0, 1, 2u, 5u, 198u, 0u) == 0); /* BT switch + wired Switch 1 IMU off */
    assert(s2_peer_imu_needed_eval(0, 1, 0u, 0u, 113u, 1u) == 1); /* USB charging/XInput + BT Switch 1 IMU on */
    assert(s2_peer_imu_needed_eval(0, 1, 0u, 1u, 113u, 0u) == 1); /* USB charging/XInput + BT Stock 8BitDo */
    assert(s2_peer_imu_needed_eval(0, 0, 0u, 0u, 113u, 1u) == 1); /* BT Switch 1 0x30 IMU on */
    assert(s2_peer_imu_needed_eval(0, 0, 0u, 0u, 113u, 0u) == 0); /* BT Switch 1 0x30 IMU off / 0x3F */
    assert(s2_peer_imu_needed_eval(0, 0, 0u, 1u, 113u, 0u) == 1); /* BT Stock 8BitDo */
    assert(s2_peer_imu_needed_eval(0, 0, 0u, 5u, 198u, 1u) == 0); /* BT Xbox series (no IMU field) */
    assert(s2_peer_imu_needed_eval(0, 0, 0u, 5u, 219u, 1u) == 0); /* BT Xbox elite (no IMU field) */
    assert(s2_peer_imu_needed_eval(0, 0, 0u, 5u, 113u, 0u) == 1); /* BT Xbox elite-legacy (raw IMU bytes 22..33) */
    printf("PASS: peer UART retry, TX_BUF guard, IMU gating, and watchdog fallback\n");
    return 0;
}
