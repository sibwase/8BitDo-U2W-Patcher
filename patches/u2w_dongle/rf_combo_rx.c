/*
 * U2W dongle v1.06: accept combined stick + IMU packets (see ../u2w/rf_combo.h).
 *
 * Placed in the erased tail of the last app sector (0xee00..0xf000). Runs only when the controller
 * sends something, so a dongle without a controller still behaves like stock (USB flashing included).
 */
#include "../u2w/rf_combo.h"

typedef struct {
    uint8_t imu[RF_IMU_LEN];
    uint8_t pending;            /* 1 = imu[] not yet handed to the stock IMU buffer */
} rf_combo_rx_t;

#ifdef HOST_TEST
extern uint8_t *dongle_host_rx, dongle_host_len, dongle_host_ready, dongle_host_irq, dongle_host_imu[], dongle_host_ack[];
extern rf_combo_rx_t dongle_host_state;
#define RX_BUF   dongle_host_rx
#define RX_LEN   dongle_host_len
#define RX_READY dongle_host_ready
#define IRQ_EN   dongle_host_irq
#define USB_IMU  dongle_host_imu
#define ACK_BUF  dongle_host_ack
#define STATE    (&dongle_host_state)
#else
#define RX_BUF   (*(uint8_t *volatile *)0x008432b8u)
#define RX_LEN   (*(volatile uint8_t *)0x008432c9u)     /* RF length of the current packet */
#define RX_READY (*(volatile uint8_t *)0x008432a4u)     /* packet accepted, main loop owns it */
#define ACK_BUF  ((volatile uint8_t *)0x008436e4u)      /* ACK payload template of stock 0xaec */
#define IRQ_EN   (*(volatile uint8_t *)0x00800643u)
#define USB_IMU  ((volatile uint8_t *)0x00843bbcu)      /* sample used by the USB reports */
/* Unused RAM above stock .bss (ends 0x843bec). Boot fills it with 0xff, so pending is tested == 1. */
#define STATE    ((volatile rf_combo_rx_t *)0x00843bf0u)
#endif

extern void stock_rx_stick(void);

/* RF IRQ, hooked at 0x12c4 (replaces `tjl 0xc64`, the stick packet handler, which also ACKs).
 * No new packet is dispatched until the main loop has cleared RX_READY.
 * Stock sums ACK byte 5 but never writes it, so it stays set for every later ACK. */
void rf_combo_rx(void) {
    int have_imu = 0;
    ACK_BUF[RF_COMBO_ACK_OFF] = RF_COMBO_CAP;
    if (RX_LEN == RF_COMBO_LEN) have_imu = rf_combo_unpack(RX_BUF + 5, (uint8_t *)STATE->imu);
    stock_rx_stick();
    if (have_imu && RX_READY == 1u) STATE->pending = 1u;
}

/* Main loop, hooked at 0x1536 right after stock has published the stick data of packet `type`.
 * Stock publishes a standalone IMU packet after this hook: a sample pending now came with a newer
 * packet that the RF IRQ has just accepted, so leave it for that packet's own pass. */
void rf_combo_main(uint32_t type) {
    if (STATE->pending != 1u || type == 0x76u || type == 0x77u) return;
    uint8_t irq = IRQ_EN;       /* RX_READY is already clear: keep the RF IRQ from tearing the copy */
    IRQ_EN = 0u;
    for (uint32_t i = 0; i < RF_IMU_LEN; i++) USB_IMU[i] = STATE->imu[i];
    STATE->pending = 0u;
    IRQ_EN = irq;
}
