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
    TX_LEN = 0u;
    stock_uart_init();
}

#ifndef S2_RF_DIAG
/* Send the waiting message, if any. Called with interrupts off. */
PEER_EXT_CODE void s2_peer_uart_frame_end(void) {
    uint32_t len = TX_LEN;
    if (len & TX_ARMED) {
        TX_LEN = len & ~TX_ARMED;
        stock_uart_start(TX_BUF);
    }
}

#ifndef HOST_TEST
/* In the UART receive interrupt, after new bytes were stored (hooks.s). */
PEER_EXT_CODE void s2_peer_uart_rx(void) {
    uint8_t start = (uint8_t)(RX_BYTES - 20u);
    if (RX_RING[start] == 0xaau && RX_RING[(uint8_t)(start + 1u)] == 3u) s2_peer_uart_frame_end();  /* a stick frame came in last */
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

    /* Another message before the padded request is on its way: do not keep it waiting. */
#ifndef S2_RF_DIAG
    uint32_t irq = IRQ_EN;
    IRQ_EN = 0u;
    s2_peer_uart_frame_end();
    IRQ_EN = irq;
#endif

    /* Stock overwrites the buffer and drops the message when the last one is still being sent. */
    while (!TX_IDLE() && (uint32_t)(TICK() - t0) < TX_WAIT_TICKS) {}

    if (msg[1] == CMD_IMU && len == IMU_REQ_LEN &&
        (uint8_t)(WRAP_POS - s->sent - IMU_REQ_LEN) <= PAD_WHEN_LEFT) pad = PAD_LEN;

    if (!TX_IDLE()) return;                                     /* never seen; stock drops it as well */
    p += 4;
    for (uint32_t i = 0; i < len; i++) *p++ = msg[i];
    for (uint32_t i = 0; i < pad; i++) *p++ = 0u;
    len += pad;
    s->sent = (uint8_t)(s->sent + len);
#ifndef HOST_TEST
    __asm__ volatile("" ::: "memory");                          /* data first: the interrupt may take it at once */
#endif
    TX_LEN = pad ? len | TX_ARMED : len;
    if (!pad || !TX_ARMED) stock_uart_start(TX_BUF);            /* do not look at TX_LEN: it may be sent already */
}
