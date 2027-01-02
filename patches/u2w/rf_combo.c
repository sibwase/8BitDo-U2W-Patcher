/*
 * U2W v1.10 controller: attach the latest IMU sample to 2.4G stick packets (see rf_combo.h).
 *
 * Stock queues stick (type 5) and IMU (type 6) packets in one 4-slot ring and sends the oldest once
 * per exchange until it is ACKed. With a capable dongle the IMU sample is kept outside the ring and
 * attached when a stick packet is built; it gets its own packet when the ring is empty, and once
 * every 256 combined packets because only standalone IMU packets carry the battery level.
 *
 * All hooks run in the main loop, so the state needs no locking.
 */
#include "rf_combo.h"
#include "s2_state.h"

#ifdef HOST_TEST
extern uint8_t rf_host_ram[];             /* mocks 0x846000..0x848000 */
extern uint8_t *rf_host_rx;
extern uint32_t rf_host_tick;
#define RF_TICK rf_host_tick
extern rf_combo_state_t rf_combo_ram;
#define RF_MEM(a) (&rf_host_ram[(a) - 0x00846000u])
#define RF_RX_BUF rf_host_rx
#else
extern rf_combo_state_t rf_combo_ram;     /* link.ld: reserved above the stack */
#define RF_MEM(a) ((uint8_t *)(a))
#define RF_TICK (*(volatile uint32_t *)0x00800740u)
#define RF_RX_BUF (*(uint8_t *volatile *)0x0084616cu)
#endif

/* Put combined-RF code in .cave_ext on device builds so .cave stays roomy alongside Home Ring + U2T. */
#ifdef HOST_TEST
#define RF_CODE
#else
#define RF_CODE __attribute__((section(".cave.ext.text")))
#endif

#define RF_TYPE_IMU         6u
#define RF_STICK_DATA_LEN   16u     /* stock copies 16 bytes; the sum overwrites the last two */
#define RF_COMBO_MAX_FAILS  3u      /* unACKed combined packets before one plain attempt */
#define RF_ACK_TIMEOUT_US   590u    /* stock's own value for its 28-byte type 0xae */

/* IMU poll timing in 16 MHz ticks. */
#define RF_IMU_POLL_STOCK_LINK 48000u   /* 3 ms: separate IMU packets cost stick rate */
#define RF_IMU_POLL_COMBO      40000u   /* 2.5 ms = 400 Hz */
#define RF_IMU_POLL_MAX_WAIT   24000u   /* poll anyway when no stick frame arrives for this long */

/* Button/stick scan timing; the scan also queues the stick packet. */
#define RF_SCAN_STOCK      16000u   /* 1 ms */
#define RF_SCAN_NEW_FRAME  4800u    /* 0.3 ms: at least this long after the last scan */
#define RF_SCAN_NO_FRAME   24000u   /* 1.5 ms: buttons, when no stick frame arrives */

#define RF_STICK_FRAMES (*(volatile uint8_t *)RF_MEM(0x008463fcu)) /* stick frames from the peer MCU */
#define RF_USB_ACTIVE  (*(volatile uint8_t *)RF_MEM(0x00846524u))
#define RF_TX_HDR      RF_MEM(0x00846fd8u)              /* u32 DMA length, u8 RF length, payload */
#define RF_TX_TOTAL    (*(volatile uint32_t *)RF_MEM(0x00846168u))
#define RF_CHAN_IDX    (*(volatile uint8_t  *)RF_MEM(0x00846178u))
#define RF_CHAN_STATE  (*(volatile uint8_t  *)RF_MEM(0x00846179u))
#define RF_RING_TAIL   (*(volatile uint32_t *)RF_MEM(0x008461d0u))
#define RF_RING_HEAD   (*(volatile uint32_t *)RF_MEM(0x008461d4u))
#define RF_RING_TYPE(n) (*(volatile uint8_t *)RF_MEM(0x00847034u + ((n) & 3u) * 20u))
#define RF_CHAN_TX     ((volatile uint16_t  *)RF_MEM(0x0084701au))

extern int   stock_rf_24g_tx(uint32_t type, const void *buf, uint32_t len, uint32_t arg);
extern void *stock_rf_ring_head(void);
extern void  stock_rf_stick_send(const uint8_t *data, uint32_t len);
extern void  stock_rf_stick_build(uint8_t *pkt, const uint8_t *data, uint32_t len);
extern void  stock_rf_start(const uint8_t *pkt, uint32_t len, uint32_t timeout_us);
extern void  stock_rf_set_link(uint32_t up);

#ifdef S2_RF_DIAG
/* --rf-diagnostics: the 12 IMU bytes of every packet carry these counters instead (little endian):
 *  0 stick frames received when the stick packet was queued    1 stick packets refused so far
 *  2 u16 bytes received from the peer MCU                      4 u16 us of the last stick frame
 *  6 u16 us of the last IMU reply                              8 u16 us of the last IMU request
 * 10 IMU replies (high nibble), stick frames (low nibble)     11 longest main loop pass, 16 us units */
#define RF_NOW_US ((uint16_t)(RF_TICK >> 4))

RF_CODE static void rf_diag_fill(uint8_t *p, const uint8_t *tag) {
    rf_combo_state_t *s = &rf_combo_ram;
    p[0] = tag[0];
    p[1] = tag[1];
    p[2] = *RF_MEM(0x008462e4u);            /* write index of the stock UART RX ring */
    p[3] = *RF_MEM(0x008462e5u);
    p[4] = (uint8_t)s->t_frame;   p[5] = (uint8_t)(s->t_frame >> 8);
    p[6] = (uint8_t)s->t_reply;   p[7] = (uint8_t)(s->t_reply >> 8);
    p[8] = (uint8_t)s->t_request; p[9] = (uint8_t)(s->t_request >> 8);
    p[10] = (uint8_t)(s->replies << 4 | (s->frames & 15u));
    p[11] = s->max_pass;
    s->max_pass = 0u;
}

/* After each attempt to queue a stick packet. Bytes 14 and 15 of its data are never transmitted
 * (the packet sum replaces them), so they can hold the state at that moment. */
RF_CODE void s2_rf_diag_stick(int queued) {
    rf_combo_state_t *s = &rf_combo_ram;
    if (!queued) {
        s->refused++;
        return;
    }
    volatile uint8_t *slot = &RF_RING_TYPE(RF_RING_HEAD - 1u);
    slot[16] = s->tag[0] = RF_STICK_FRAMES;
    slot[17] = s->tag[1] = s->refused;
}

RF_CODE static void rf_diag_pass(int new_frame) {
    rf_combo_state_t *s = &rf_combo_ram;
    uint16_t now = RF_NOW_US;
    uint16_t pass = (uint16_t)(now - s->t_pass) >> 4;
    s->t_pass = now;
    if (pass > 255u) pass = 255u;
    if (pass > s->max_pass) s->max_pass = (uint8_t)pass;
    if (new_frame) s->t_frame = now;
}
#endif

RF_CODE void s2_rf_combo_init(void) {
#ifdef S2_RF_DIAG
    for (uint32_t i = 0; i < sizeof(rf_combo_ram); i++) ((volatile uint8_t *)&rf_combo_ram)[i] = 0u;
#endif
    rf_combo_ram.cap = 0u;
    rf_combo_ram.fresh = 0u;
    rf_combo_ram.inflight = 0u;
    rf_combo_ram.fails = 0u;
    rf_combo_ram.since = 0u;
    rf_combo_ram.frames = 0u;
    rf_combo_ram.late = 0u;
    rf_combo_ram.scanned = 0u;
}

RF_CODE static uint32_t rf_imu_poll_due(uint32_t elapsed);

/* Called from s2_imu_poll on every main loop pass: is it time to ask the peer MCU for an IMU sample?
 * Serving a request blocks the peer for ~0.5 ms, so stick frames arrive unevenly at this rate; that is
 * fine as long as every frame is scanned (s2_rf_scan_interval). Asking right after a stick frame has
 * not been shown to beat a plain 2.5 ms timer; without that scan change it was worse. */
RF_CODE uint32_t s2_rf_imu_poll_due(uint32_t elapsed) {
#ifdef S2_RF_DIAG
    rf_diag_pass(RF_STICK_FRAMES != rf_combo_ram.frames);
    uint32_t due = rf_imu_poll_due(elapsed);
    if (due) rf_combo_ram.t_request = RF_NOW_US;
    return due;
#else
    return rf_imu_poll_due(elapsed);
#endif
}

RF_CODE static uint32_t rf_imu_poll_due(uint32_t elapsed) {
    return rf_combo_ram.cap ? s2_imu_poll_400_due(elapsed) : elapsed > RF_IMU_POLL_STOCK_LINK;
}

/* 400 Hz, each poll right after a stick frame. Also used by wired D-Input (s2_usb_imu_poll), where the
 * 2.4G poller does not run. */
RF_CODE uint32_t s2_imu_poll_400_due(uint32_t elapsed) {
    rf_combo_state_t *s = &rf_combo_ram;
    uint8_t frames = RF_STICK_FRAMES;
    int new_frame = frames != s->frames;
    s->frames = frames;
    if (elapsed < RF_IMU_POLL_COMBO + RF_IMU_POLL_MAX_WAIT) {
        uint32_t t = elapsed + s->late;
        if (t < RF_IMU_POLL_COMBO || (!new_frame && t < RF_IMU_POLL_COMBO + RF_IMU_POLL_MAX_WAIT)) return 0u;
        t -= RF_IMU_POLL_COMBO;
        s->late = (uint16_t)(t < RF_IMU_POLL_MAX_WAIT ? t : RF_IMU_POLL_MAX_WAIT);
    } else {
        s->late = 0u;
    }
    return 1u;
}

/* Called from RAM 0x794 on every main loop pass: ticks that must have passed since the last scan.
 * Stock scans once per ms and sends the newest stick frame. Frames arrive about as often, but not
 * evenly while the peer MCU also serves IMU requests, so two could fall between scans and one was lost. */
#ifndef HOST_TEST
__attribute__((section(".text.rf_scan")))
#endif
uint32_t s2_rf_scan_interval(uint32_t elapsed) {
    rf_combo_state_t *s = &rf_combo_ram;
    uint8_t frames = RF_STICK_FRAMES;
    uint32_t limit = !s->cap && !RF_USB_ACTIVE ? RF_SCAN_STOCK : frames != s->scanned ? RF_SCAN_NEW_FRAME : RF_SCAN_NO_FRAME;
    if (elapsed > limit) s->scanned = frames;
    return limit;
}

/* A standalone sample is still queued: nothing newer may overtake it. */
static inline int rf_imu_queued(void) {
    for (uint32_t n = RF_RING_TAIL; n != RF_RING_HEAD; n++)
        if (RF_RING_TYPE(n) == RF_TYPE_IMU) return 1;
    return 0;
}

/* Hooked at 0xe4d6 (IMU reply callback 0xe4cc, replaces `tjl 0x1360`). */
RF_CODE int s2_rf_imu_tx_hook(uint32_t type, const uint8_t *imu, uint32_t len, uint32_t arg) {
    rf_combo_state_t *s = &rf_combo_ram;
    if (!s->cap || len != RF_IMU_LEN) return stock_rf_24g_tx(type, imu, len, arg);
#ifdef S2_RF_DIAG
    uint8_t diag[RF_IMU_LEN];
    s->replies++;
    s->t_reply = RF_NOW_US;
    rf_diag_fill(diag, s->tag);
    imu = diag;
#endif
    for (uint32_t i = 0; i < RF_IMU_LEN; i++) s->imu[i] = imu[i];
    if (s->since == 0u && !rf_imu_queued() && stock_rf_24g_tx(type, imu, len, arg)) {
        s->since = 1u;
        s->fresh = 0u;
    } else {
        s->fresh = 1u;
    }
    return 1;
}

/* Hooked at RAM 0x02ee (2.4G scheduler, replaces `tjl 0x13d8`): runs once before every exchange. */
RF_CODE void *s2_rf_ring_head_hook(void) {
    rf_combo_state_t *s = &rf_combo_ram;
    if (s->inflight) {                    /* the last combined packet was never ACKed */
        if (s->inflight == 1u) s->fresh = 1u;   /* resend its sample, or a newer one */
        s->inflight = 0u;
        if (s->fails < RF_COMBO_MAX_FAILS) s->fails++;
    }
    void *head = stock_rf_ring_head();
    if (head || !s->fresh) return head;
    if (stock_rf_24g_tx(RF_TYPE_IMU, s->imu, RF_IMU_LEN, 0u)) {
        s->fresh = 0u;
        s->since = 1u;
    }
    return stock_rf_ring_head();
}

/* Hooked at RAM 0x0372 (replaces `tjl 0xe40`): send the queued stick packet, with IMU if there is any. */
RF_CODE void s2_rf_stick_send_hook(const uint8_t *data, uint32_t len) {
    rf_combo_state_t *s = &rf_combo_ram;
#ifdef S2_RF_DIAG
    int fresh = 1;                        /* counters go with every stick packet */
#else
    int fresh = s->fresh;
#endif
    if (!s->cap || !fresh || s->fails >= RF_COMBO_MAX_FAILS || len != RF_STICK_DATA_LEN ||
        rf_imu_queued()) {
        stock_rf_stick_send(data, len);
        return;
    }
    uint8_t pkt[RF_COMBO_LEN + 1u];
    stock_rf_stick_build(pkt, data, len);
#ifdef S2_RF_DIAG
    uint8_t diag[RF_IMU_LEN];
    rf_diag_fill(diag, data + 14);
    rf_combo_pack(pkt, diag);
    s->inflight = s->fresh ? 1u : 2u;     /* 2: no IMU sample to resend */
    s->since = (uint8_t)(s->since + s->fresh);
#else
    rf_combo_pack(pkt, s->imu);
    s->inflight = 1u;
    s->since++;
#endif
    s->fresh = 0u;

    /* Same bookkeeping as stock 0xe40. */
    *(volatile uint32_t *)RF_TX_HDR = RF_COMBO_LEN + 1u;
    ((volatile uint8_t *)RF_TX_HDR)[4] = RF_COMBO_LEN;
    RF_CHAN_TX[RF_CHAN_IDX]++;
    RF_TX_TOTAL++;
    if (RF_CHAN_STATE == 1u) RF_CHAN_STATE = 2u;
    stock_rf_start(pkt, RF_COMBO_LEN, RF_ACK_TIMEOUT_US);
}

/* Hooked at RAM 0x0cae (replaces `tjl 0xfea4`): an ACK with a valid checksum has arrived. */
RF_CODE void s2_rf_ack_hook(uint32_t up) {
    rf_combo_state_t *s = &rf_combo_ram;
    s->inflight = 0u;
    s->fails = 0u;
    s->cap = RF_RX_BUF[5u + RF_COMBO_ACK_OFF] == RF_COMBO_CAP;
    stock_rf_set_link(up);
}
