/*
 * Combined stick + IMU packets on the U2W 2.4G link (shared by controller, dongle and host tests).
 *
 * Stock stick packet (19 bytes): type, id[2], data[14], sum16 of bytes 0..16.
 * Combined packet (31 bytes):    the same 19 bytes, then imu[12]; sum16 also covers the IMU bytes.
 * 31 bytes is the longest packet stock v1.10 / v1.06 already exchange (types 0xbd / 0xbe).
 *
 * The controller only sends combined packets while the dongle advertises RF_COMBO_CAP in ACK byte 5,
 * which stock leaves 0 and covers with the ACK checksum. Any stock / patched pairing therefore keeps
 * using separate packets.
 */
#ifndef RF_COMBO_H
#define RF_COMBO_H

#include <stdint.h>

#define RF_COMBO_CAP     0xc1u
#define RF_COMBO_ACK_OFF 5u
#define RF_SUM_OFF       17u
#define RF_STICK_LEN     19u
#define RF_IMU_LEN       12u
#define RF_COMBO_LEN     (RF_STICK_LEN + RF_IMU_LEN)

/* pkt: a complete stock stick packet with room for RF_COMBO_LEN bytes. */
static inline void rf_combo_pack(uint8_t *pkt, const uint8_t *imu) {
    uint32_t sum = pkt[RF_SUM_OFF] | ((uint32_t)pkt[RF_SUM_OFF + 1u] << 8);
    for (uint32_t i = 0; i < RF_IMU_LEN; i++) {
        pkt[RF_STICK_LEN + i] = imu[i];
        sum += imu[i];
    }
    pkt[RF_SUM_OFF] = (uint8_t)sum;
    pkt[RF_SUM_OFF + 1u] = (uint8_t)(sum >> 8);
}

/* Verify a combined packet and turn it back into a stock stick packet (stock sum restored).
 * Returns 0 and leaves pkt / imu alone when the checksum does not match. */
static inline int rf_combo_unpack(uint8_t *pkt, uint8_t *imu) {
    uint32_t stick = 0, sum;
    for (uint32_t i = 0; i < RF_SUM_OFF; i++) stick += pkt[i];
    sum = stick;
    for (uint32_t i = 0; i < RF_IMU_LEN; i++) sum += pkt[RF_STICK_LEN + i];
    if (sum != (pkt[RF_SUM_OFF] | ((uint32_t)pkt[RF_SUM_OFF + 1u] << 8))) return 0;
    for (uint32_t i = 0; i < RF_IMU_LEN; i++) imu[i] = pkt[RF_STICK_LEN + i];
    pkt[RF_SUM_OFF] = (uint8_t)stick;
    pkt[RF_SUM_OFF + 1u] = (uint8_t)(stick >> 8);
    return 1;
}

#endif
