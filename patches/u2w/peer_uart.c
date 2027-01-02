/*
 * U2W v1.10 controller: keep stock peer MCU firmware from replaying its UART buffer ("stick freeze").
 *
 * The CH32X035 receives into a 256-byte circular DMA buffer. Its poll (RAM 0x2000198a) reads the DMA
 * counter twice; when the buffer wraps between the two reads it takes all 256 bytes for new and answers
 * ~35 old IMU requests (cmd 0x17) again. Each blocks it for ~0.5 ms, so the sticks stop for ~17 ms.
 *
 * It does not poll while it serves an IMU request. So shortly before the buffer wraps, send an IMU
 * request with zero bytes behind it (its parser skips anything but 0xaa between messages): the wrap
 * then falls into the time it is busy. That only holds when the peer takes the request at once. While
 * it builds and sends a stick frame it does not, and its first poll after that can still hit the wrap
 * (seen once in 5 minutes). So the UART interrupt sends this request as soon as a stick frame has come
 * in; the main loop, with passes of up to 1 ms, notices that too late.
 *
 * Where does it wrap? Exactly every 256 bytes that the peer has received since its DMA was started. The
 * Telink bootloader restarts the peer at every power-on, and what we send before its UART is up is lost;
 * how much that is depends on the start-up timing of both chips. So send nothing until its first stick
 * frame has come in: from then on it receives everything, and the count starts at 0 on every controller.
 *
 * The first message must be the stock startup message (cmd 0x10, 170 bytes). IMU requests only start
 * after its reply, so until then nothing can hide a wrap; LED messages before it would move the first
 * wrap into it. Stock has sent it by then and we dropped it, so make stock's resend timer (400 ms) expire.
 */
#include "s2_state.h"

#ifdef HOST_TEST
extern peer_uart_state_t peer_uart_ram;
extern uint8_t  peer_host_tx[], peer_host_frames;
extern uint16_t peer_host_rx;
extern uint32_t peer_host_tick(void);
extern int      peer_host_tx_idle(void);
extern uint32_t peer_host_irq;
extern uint8_t  peer_host_pending, peer_host_pending_time;
extern int      peer_host_imu_needed;
#define TX_BUF       peer_host_tx
#define TX_IDLE()    peer_host_tx_idle()
#define TICK()       peer_host_tick()
#define STICK_FRAMES peer_host_frames
#define RX_BYTES     peer_host_rx
#define PENDING_CMD  peer_host_pending
#define PENDING_TIME peer_host_pending_time
#define IRQ_EN       peer_host_irq
#else
extern peer_uart_state_t peer_uart_ram;                     /* link.ld */
#define TX_BUF       ((uint8_t *)0x00846d88u)               /* stock TX DMA buffer: u32 length, data */
#define TX_IDLE()    (*(volatile uint8_t *)0x0080009eu & 1u)
#define TICK()       (*(volatile uint32_t *)0x00800740u)
#define STICK_FRAMES (*(volatile uint8_t *)0x008463fcu)     /* stick frames from the peer MCU */
#define RX_BYTES     (*(volatile uint16_t *)0x008462e4u)    /* bytes from the peer MCU */
#define PENDING_CMD  (*(volatile uint8_t *)0x008462e8u)     /* message that stock resends until the reply is in */
#define PENDING_TIME (*(volatile uint8_t *)0x008463f6u)     /* when it was sent: bits 24..31 of the tick */
#define IRQ_EN       (*(volatile uint8_t *)0x00800643u)
#define RX_RING      ((const volatile uint8_t *)0x008461e4u) /* stock receive ring, 256 bytes */
#endif
#define TX_LEN       (*(volatile uint32_t *)(void *)TX_BUF)
#ifndef S2_RF_DIAG
#define TX_ARMED     0x80000000u    /* in TX_LEN: ready, to be sent after the next stick frame */
#else
#define TX_ARMED     0u             /* no room for the interrupt hook: send it at once */
#endif

#define CMD_IMU        0x17u
#define CMD_STARTUP    0x10u
#define IMU_REQ_LEN    6u
#define PAD_LEN        36u      /* 0.36 ms; the peer is busy for ~0.46 ms */
#define PAD_WHEN_LEFT  30u      /* start early: an LED message (15) may come before the next request */
#define WRAP_POS       1u       /* the wrap may be up to ~5 bytes beyond this position, or ~12 before it; on one
                                 * controller it was 1..4 bytes before the expected one */
#define HOLD_MAX       100u     /* ~3 s of LED messages (every 30 ms): then send even without any stick frame */
#define TX_WAIT_TICKS  (600u * 16u)

extern void stock_uart_init(void);
extern int  stock_uart_start(uint8_t *dma_buf);             /* 0 = still sending, nothing done */
#ifndef HOST_TEST
extern uint8_t stock_is_non_ble(void);
#endif

/* Put peer UART code in .cave_ext on device builds so .cave stays roomy alongside Home Ring + U2T. */
#ifdef HOST_TEST
#define PEER_EXT_CODE
#else
#define PEER_EXT_CODE __attribute__((noinline, section(".cave.ext.text")))
#endif

/* Hooked at 0xd8ee (first UART init after boot; RAM is not cleared). */
#ifndef S2_RF_DIAG  /* that build has more room in .cave */
PEER_EXT_CODE
#endif
void s2_peer_uart_init_hook(void) {
    peer_uart_state_t *s = &peer_uart_ram;
    s->sent = 0u;
    s->hold = HOLD_MAX;
    s->frames = STICK_FRAMES;
    s->resets = 0u;
    TX_LEN = 0u;
    stock_uart_init();
}

/* Hooked at RAM 0x17e0 (stock UART watchdog after 400 ms without stick frames).
 * Cold boot (hold != 0): the peer may still be initializing its sensors (>400 ms) and no bytes
 * have been sent yet, so keep holding without tripping the fallback.
 * Mid-session (hold == 0): cancel any armed packet, re-init UART, and disable padding immediately
 * so we never send 36-byte zero bursts at a desynced ring position or add an extra hold blackout. */
PEER_EXT_CODE void s2_peer_uart_watchdog_hook(void) {
    peer_uart_state_t *s = &peer_uart_ram;
    uint32_t irq = IRQ_EN;
    IRQ_EN = 0u;
    TX_LEN = 0u;
#ifndef HOST_TEST
    __asm__ volatile("" ::: "memory");
#endif
    IRQ_EN = irq;
    stock_uart_init();
    s->sent = 0u;
    s->frames = STICK_FRAMES;
    if (!s->hold) s->resets = 1u;
}

#define USB_MODE_REG   (*(const volatile uint8_t *)0x0084651bu)
#define USB_ACTIVE_REG (*(const volatile uint8_t *)0x00846524u)

/* Return 0 when BLE is in a mode that never reads IMU samples (Xbox series/elite or Switch 1 0x3F). */
PEER_EXT_CODE int s2_peer_imu_needed_eval(int non_ble, int usb_active, uint8_t usb_mode,
                                          uint8_t stock_bt, uint8_t map_len, uint8_t imu_enabled) {
    if (non_ble) return 1;                                  /* 2.4G / USB: keep 400 Hz / gated 133 Hz */
    if (usb_active) {
        if (usb_mode == USB_MODE_DINPUT) return 1;          /* Wired D-Input with rear switch on BT */
        if (usb_mode == USB_MODE_SWITCH) return imu_enabled != 0u; /* Wired Switch 1 with rear switch on BT */
    }
    if (stock_bt >= S2_BT_ELITE_LATCH && stock_bt < S2_BT_SW1_LATCH) {
        return map_len == 113u;                             /* elite-legacy (0b05) carries raw IMU bytes 22..33 */
    }
    if (stock_bt == 0u || stock_bt >= S2_BT_SW1_LATCH) {
        return imu_enabled != 0u;                           /* Switch 1/2 BLE: poll only while host enabled motion */
    }
    return 1;                                               /* Stock 8BitDo BLE: Steam Input uses gyro */
}

PEER_EXT_CODE static int peer_imu_needed(void) {
#ifdef HOST_TEST
    return peer_host_imu_needed;
#else
#if defined(UNIFIED_MODE)
    uint8_t motion_on = (USB_ACTIVE_REG && USB_MODE_REG == USB_MODE_SWITCH) || (!USB_ACTIVE_REG && S2_STOCK_BT == 0u)
        ? (uint8_t)((S2_PSTATE->enabled_features & S2_FEATURE_MOTION) != 0u)
        : SW1_STATE->imu_enabled;
#elif defined(SW1_MODE)
    uint8_t motion_on = SW1_STATE->imu_enabled;
#else
    uint8_t motion_on = (uint8_t)((S2_PSTATE->enabled_features & S2_FEATURE_MOTION) != 0u);
#endif
    return s2_peer_imu_needed_eval(
        stock_is_non_ble() != 0u,
        USB_ACTIVE_REG != 0u,
        USB_MODE_REG,
        S2_STOCK_BT,
        *(const volatile uint8_t *)0x0001b92cu,
        motion_on);
#endif
}

#ifndef S2_RF_DIAG
/* Send the waiting message, if any. Called with interrupts off. Returns 1 if still armed. */
PEER_EXT_CODE int s2_peer_uart_frame_end(void) {
    uint32_t len = TX_LEN;
    if (len & TX_ARMED) {
        uint32_t n = len & ~TX_ARMED;
        TX_LEN = n;
        if (stock_uart_start(TX_BUF)) {
            peer_uart_ram.sent = (uint8_t)(peer_uart_ram.sent + n);
            return 0;
        }
        TX_LEN = len;                                           /* DMA busy: keep armed so we retry instead of losing sync */
        return 1;
    }
    return 0;
}

#ifndef HOST_TEST
/* In the UART receive interrupt, after new bytes were stored (hooks.s). */
PEER_EXT_CODE void s2_peer_uart_rx(void) {
    uint8_t start = (uint8_t)(RX_BYTES - 20u);
    /* Stick frame header: 0xaa, cmd 0x03, payload length 0x0e (20 bytes total). */
    if (RX_RING[start] == 0xaau && RX_RING[(uint8_t)(start + 1u)] == 3u &&
        RX_RING[(uint8_t)(start + 2u)] == 14u) s2_peer_uart_frame_end();
}
#endif
#endif

/* Hooked at 0x10530 (replaces `tjl 0xfd8c`): every message to the peer MCU goes through here. */
void s2_peer_uart_send_hook(const uint8_t *msg, uint32_t len) {
    peer_uart_state_t *s = &peer_uart_ram;
    uint32_t pad = 0u, t0 = TICK();
    uint8_t *p = TX_BUF;

    if (s->hold) {
        if (STICK_FRAMES == s->frames && --s->hold) return;     /* the peer is not up yet */
        if (PENDING_CMD == CMD_STARTUP && msg[1] != CMD_STARTUP) {
            PENDING_TIME = (uint8_t)((t0 >> 24) ^ 0x80u);       /* long ago: stock resends it in its next pass */
            return;
        }
        s->hold = 0u;
    }

    if (len == IMU_REQ_LEN && msg[1] == CMD_IMU && !peer_imu_needed()) {
        if (PENDING_CMD == CMD_IMU) PENDING_CMD = 0u;           /* prevent stock 400 ms resend timer from retrying */
        return;
    }

#ifndef S2_RF_DIAG
    /* Spin with IRQs on while an active DMA drains, then take IRQ_EN off across flush + TX_BUF write. */
    uint32_t irq = 0u;
    for (;;) {
        while ((TX_LEN & TX_ARMED) == 0u && !TX_IDLE()) {
            if ((uint32_t)(TICK() - t0) >= TX_WAIT_TICKS) return;
        }
        irq = IRQ_EN;
        IRQ_EN = 0u;
        int still_armed = s2_peer_uart_frame_end();
        if (!still_armed && TX_IDLE()) break;
        IRQ_EN = irq;
        if ((uint32_t)(TICK() - t0) >= TX_WAIT_TICKS) return;
    }
#else
    /* Stock overwrites the buffer and drops the message when the last one is still being sent. */
    while (!TX_IDLE() && (uint32_t)(TICK() - t0) < TX_WAIT_TICKS) {}
    if (!TX_IDLE()) return;                                     /* never seen; stock drops it as well */
#endif

    if (!s->resets && len == IMU_REQ_LEN && msg[1] == CMD_IMU &&
        (uint8_t)(WRAP_POS - s->sent - IMU_REQ_LEN) <= PAD_WHEN_LEFT) pad = PAD_LEN;

    p += 4;
    for (uint32_t i = 0; i < len; i++) *p++ = msg[i];
    for (uint32_t i = 0; i < pad; i++) *p++ = 0u;
    len += pad;
#ifndef S2_RF_DIAG
    if (pad) {
        TX_LEN = len | TX_ARMED;
    } else
#endif
    {
        TX_LEN = len;
        if (stock_uart_start(TX_BUF)) s->sent = (uint8_t)(s->sent + len);
    }
#ifndef S2_RF_DIAG
#ifndef HOST_TEST
    __asm__ volatile("" ::: "memory");
#endif
    IRQ_EN = irq;
#endif
}
