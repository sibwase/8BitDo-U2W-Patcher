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
 * Where does it wrap? The Telink bootloader restarts the peer at every power-on, so its buffer starts
 * empty, but bytes sent before its UART is up are lost. In 6 replays recorded over USB (two power-ons)
 * the wrap was at byte 166..169 of our count; WRAP_START assumes that. The 170-byte startup message
 * (cmd 0x10) is probably what gets lost. If the guess is wrong, a replay tells: the wrap was in the
 * message sent just before stick frames stopped. One more frame may still arrive after that message
 * (it did in all 6).
 */
#include "s2_state.h"

#ifdef HOST_TEST
extern peer_uart_state_t peer_uart_ram;
extern uint8_t  peer_host_tx[], peer_host_frames;
extern uint16_t peer_host_rx;
extern uint32_t peer_host_tick(void);
extern int      peer_host_tx_idle(void);
extern uint32_t peer_host_irq;
#define TX_BUF       peer_host_tx
#define TX_IDLE()    peer_host_tx_idle()
#define TICK()       peer_host_tick()
#define STICK_FRAMES peer_host_frames
#define RX_BYTES     peer_host_rx
#define IRQ_EN       peer_host_irq
#else
extern peer_uart_state_t peer_uart_ram;                     /* link.ld */
#define TX_BUF       ((uint8_t *)0x00846d88u)               /* stock TX DMA buffer: u32 length, data */
#define TX_IDLE()    (*(volatile uint8_t *)0x0080009eu & 1u)
#define TICK()       (*(volatile uint32_t *)0x00800740u)
#define STICK_FRAMES (*(volatile uint8_t *)0x008463fcu)     /* stick frames from the peer MCU */
#define RX_BYTES     (*(volatile uint16_t *)0x008462e4u)    /* bytes from the peer MCU */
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
#define IMU_REQ_LEN    6u
#define PAD_LEN        36u      /* 0.36 ms; the peer is busy for ~0.46 ms */
#define PAD_WHEN_LEFT  30u      /* start early: an LED message (15) may come before the next request */
#define WRAP_START     171u     /* wrap position after power-on, incl. a margin like WRAP_BIAS */
#define WRAP_BIAS      2u       /* the wrap may be up to ~5 bytes beyond the learned position, or ~12 before it */
#define FRAME_TIME     66u      /* 1.05 ms between stick frames, in 16 us units */
#define TWO_FRAMES     106u     /* 1.7 ms: normally brings two or more stick frames */
#define REPLAY_BYTES   160u     /* received without any stick frame; normally at most ~50 */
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
    s->sent = s->suspect = s->frames = 0u;
    s->wrap = WRAP_START;
    s->rx_mark = s->t_sent = 0u;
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
    uint8_t frames = STICK_FRAMES;
    uint16_t rx = RX_BYTES;
    uint32_t pad = 0u, t0 = TICK();
    uint8_t *p = TX_BUF;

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
        (uint8_t)(s->wrap - s->sent - IMU_REQ_LEN) <= PAD_WHEN_LEFT) pad = PAD_LEN;
    uint8_t half = (uint8_t)((len + 1u) / 2u);
    uint8_t news = (uint8_t)(frames - s->frames);
    uint16_t now = (uint16_t)(t0 >> 8);
    uint16_t dt = (uint16_t)(now - s->t_sent);
    s->t_sent = now;
    if (news) {
        s->frames = frames;
        s->rx_mark = rx;
        /* Only one frame in this time: it may be the last one, still on its way when the previous
         * message stopped the others. Keep that message. */
        if (news > 1u || dt < TWO_FRAMES) s->suspect = (uint8_t)(s->sent + half + WRAP_BIAS);
    } else if (dt < FRAME_TIME) {
        s->suspect = (uint8_t)(s->suspect + half + WRAP_BIAS);   /* no frame due yet: either message */
    } else if ((uint16_t)(rx - s->rx_mark) >= REPLAY_BYTES) {
        s->wrap = s->suspect;
    }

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
