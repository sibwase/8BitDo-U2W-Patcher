/*
 * Nintendo Switch 2 Pro Controller BLE protocol implementation for U2W v1.10:
 *   - Compact AES-128-ECB for 0x15/02 LTK confirmation (B2)
 *   - 0x15 pairing state machine (01 addr, 04 keys, 02 confirm, 03 finalise)
 *   - Telink LL_ENC_REQ LTK callback feeding LTK = A1 ^ B1 to blc_ll_ltkReqReply
 *   - Simulated Pro Controller 2 SPI flash reads (0x02) + init commands
 *   - 63-byte Pro Controller 2 input report (0x09 on handle 0x000e)
 */

#include <stdint.h>
#include "s2_state.h"

#ifdef UNIFIED_MODE
#undef S2_STATE
#define S2_STATE S2_PSTATE
#endif

#ifdef HOST_TEST
#include <string.h>
#define record_copy(dst, src, len) memcpy((dst), (src), (len))
#define record_zero(dst, len) memset((dst), 0, (len))
#define record_equal(a, b, len) (memcmp((a), (b), (len)) == 0)
#else
extern void stock_copy_bytes(void *dst, const void *src, unsigned len);
extern void stock_fill_bytes(void *dst, unsigned value, unsigned len);
extern int stock_compare_bytes(const void *a, const void *b, unsigned len);
#define record_copy(dst, src, len) stock_copy_bytes((dst), (src), (len))
#define record_zero(dst, len) stock_fill_bytes((dst), 0u, (len))
#define record_equal(a, b, len) (stock_compare_bytes((a), (b), (len)) == 0)
#endif

#ifdef HOST_TEST
extern int host_gatt_notify(uint16_t conn_h, uint16_t att_h, const uint8_t *p, int len);
extern int host_ll_ltk_reply(uint16_t conn_h, const uint8_t *ltk);
extern int host_ll_ltk_neg_reply(uint16_t conn_h);
extern int  host_set_adv_data(const uint8_t *p, uint8_t len);
extern void host_get_local_bdaddr(uint8_t out[6]);
extern uint32_t host_get_buttons(void);
extern uint32_t host_get_raw_buttons(void);
extern uint32_t host_get_lstick_raw(void);
extern uint32_t host_get_rstick_raw(void);
extern uint16_t host_get_triggers_raw(void);
extern uint8_t  host_get_battery_pct(void);
extern void     host_get_imu(int16_t *ax, int16_t *ay, int16_t *az,
                             int16_t *gx, int16_t *gy, int16_t *gz);
extern uint32_t host_get_system_tick(void);
extern void     host_flash_read(uint32_t addr, uint32_t len, uint8_t *buf);
extern void     host_flash_write(uint32_t addr, uint32_t len, const uint8_t *buf);
extern void     host_flash_erase(uint32_t addr);
extern void     host_set_rumble(uint8_t left, uint8_t right, uint8_t duration);
#define CALL_GATT_NOTIFY(c, h, p, l)  host_gatt_notify((c), (h), (p), (l))
#define CALL_LTK_REPLY(c, k)          host_ll_ltk_reply((c), (k))
#define CALL_LTK_NEG_REPLY(c)         host_ll_ltk_neg_reply((c))
#define CALL_SET_ADV_DATA(p, l)       host_set_adv_data((p), (l))
#define CALL_GET_BAT_PCT()            host_get_battery_pct()
#define CALL_GET_IMU(ax,ay,az,gx,gy,gz) host_get_imu((ax),(ay),(az),(gx),(gy),(gz))
#define CALL_GET_TICK()               host_get_system_tick()
extern int host_usb_send(const uint8_t *p, uint32_t len, uint8_t report_id);
extern int host_usb_bulk_send(const uint8_t *p, uint8_t len);
#define CALL_USB_SEND(p, l, id)       host_usb_send((p), (l), (id))
#define CALL_USB_BULK_SEND(p, l)      host_usb_bulk_send((p), (l))
#else
extern int  stock_gatt_notify(uint16_t conn_h, uint16_t att_h, const uint8_t *p, int len);
extern int  stock_ll_ltk_reply(uint16_t conn_h, const uint8_t *ltk);
extern int  stock_ll_ltk_neg_reply(uint16_t conn_h);
extern int  stock_ll_set_adv_data(const uint8_t *p, uint8_t len);
extern uint8_t stock_get_battery_pct(void);
extern uint8_t stock_is_non_ble(void);
extern void stock_get_imu(int16_t *ax, int16_t *ay, int16_t *az,
                          int16_t *gx, int16_t *gy, int16_t *gz);
extern void stock_flash_erase_sector(uint32_t addr);
extern void stock_flash_enable_writes(void);
extern void stock_flash_protect(void);
extern uint8_t stock_ll_tx_fifo_num(void);
extern void stock_set_rumble(uint8_t left, uint8_t right, uint8_t duration);
#define CALL_GATT_NOTIFY(c, h, p, l)  stock_gatt_notify((c), (h), (p), (l))
#define CALL_LTK_REPLY(c, k)          stock_ll_ltk_reply((c), (k))
#define CALL_LTK_NEG_REPLY(c)         stock_ll_ltk_neg_reply((c))
#define CALL_SET_ADV_DATA(p, l)       stock_ll_set_adv_data((p), (l))
#define CALL_GET_BAT_PCT()            stock_get_battery_pct()
#define CALL_GET_IMU(ax,ay,az,gx,gy,gz) stock_get_imu((ax),(ay),(az),(gx),(gy),(gz))
#define CALL_GET_TICK()               (*(const volatile uint32_t *)0x00800740u)
extern int  stock_usb_ep4_send(const uint8_t *buf, uint32_t len, uint8_t report_id);
extern int  s2_usb_bulk_send(const uint8_t *p, uint8_t len);
#define CALL_USB_SEND(p, l, id)       stock_usb_ep4_send((p), (l), (id))
#define CALL_USB_BULK_SEND(p, l)      s2_usb_bulk_send((p), (l))
#endif

/* Wired Pro Controller 2 (latch 2 in switch2/unified builds); never in the bond-diagnostics build. */
#ifdef S2_BOND_DIAGNOSTICS
#define S2_USB_ON() 0
#else
#define S2_USB_ON() S2_USB_ACTIVE()
#endif

/* =========================================================================
 * Compact AES-128-ECB (encrypt only) for Switch 2 pairing confirmation B2
 * ========================================================================= */

#ifdef HOST_TEST
static const uint8_t aes_sbox[256] = {
    0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
    0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
    0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
    0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
    0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
    0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
    0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
    0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
    0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
    0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
    0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
    0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
    0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
    0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
    0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
    0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16,
};

static uint8_t xtime(uint8_t x) {
    return (uint8_t)((x << 1) ^ ((x & 0x80u) ? 0x1bu : 0x00u));
}

static void aes128_ecb_encrypt(const uint8_t key[16], const uint8_t in[16], uint8_t out[16]) {
    uint8_t rk[16];
    uint8_t s[16];
    uint8_t rcon = 1u;

    for (int i = 0; i < 16; i++) {
        rk[i] = key[i];
        s[i] = in[i] ^ rk[i];
    }

    for (int round = 1; round <= 10; round++) {
        /* SubBytes */
        for (int i = 0; i < 16; i++) {
            s[i] = aes_sbox[s[i]];
        }
        /* ShiftRows */
        uint8_t t;
        t = s[1];  s[1]  = s[5];  s[5]  = s[9];  s[9]  = s[13]; s[13] = t;
        t = s[2];  s[2]  = s[10]; s[10] = t;
        t = s[6];  s[6]  = s[14]; s[14] = t;
        t = s[15]; s[15] = s[11]; s[11] = s[7];  s[7]  = s[3];  s[3]  = t;

        /* MixColumns (rounds 1..9) */
        if (round < 10) {
            for (int c = 0; c < 16; c += 4) {
                uint8_t a0 = s[c], a1 = s[c+1], a2 = s[c+2], a3 = s[c+3];
                uint8_t u = a0 ^ a1 ^ a2 ^ a3;
                s[c]   = a0 ^ u ^ xtime(a0 ^ a1);
                s[c+1] = a1 ^ u ^ xtime(a1 ^ a2);
                s[c+2] = a2 ^ u ^ xtime(a2 ^ a3);
                s[c+3] = a3 ^ u ^ xtime(a3 ^ a0);
            }
        }

        /* On-the-fly key schedule */
        uint8_t k0 = aes_sbox[rk[13]] ^ rcon;
        uint8_t k1 = aes_sbox[rk[14]];
        uint8_t k2 = aes_sbox[rk[15]];
        uint8_t k3 = aes_sbox[rk[12]];
        rcon = xtime(rcon);
        rk[0] ^= k0; rk[1] ^= k1; rk[2] ^= k2; rk[3] ^= k3;
        for (int i = 4; i < 16; i++) {
            rk[i] ^= rk[i - 4];
        }

        /* AddRoundKey */
        for (int i = 0; i < 16; i++) {
            s[i] ^= rk[i];
        }
    }

    for (int i = 0; i < 16; i++) {
        out[i] = s[i];
    }
}

#else
extern void stock_aes_ll_encrypt(const uint8_t *key, const uint8_t *in, uint8_t *out);
#endif

/* =========================================================================
 * Simulated Pro Controller 2 SPI flash (command 0x02)
 *
 * Layout and nominal stick/IMU calibration blocks derived from public
 * Switch 2 Pro Controller documentation (ndeadly/switch2_controller_research,
 * novakpetya/linux-switch2), with zeroed gyro bias for the U2W IMU.
 * ========================================================================= */

/* Cold constants live in .cave_tail: the 336 zero bytes at 0x286b0..0x28800 that pad the
 * app after the peer image and its checksum (inside the last app sector, written and
 * verified by tools/flash.py). The stock Telink BLE OTA writer that could address it is
 * never enabled in v1.10 (see 8bitdo-custom-firmware notes/u2w-cave-space-research.md). */
#ifdef HOST_TEST
#define S2_TAIL_DATA
#else
#define S2_TAIL_DATA __attribute__((section(".cave.tail.data")))
#endif

/* 0x013000..0x01303f; also the USB vendor request c0 03 reply (device info). */
const uint8_t s2_usb_info_013000[64] S2_TAIL_DATA = {
    0x01, 0x00, 0x48, 0x45, 0x4a, 0x37, 0x31, 0x30, 0x30, 0x31, 0x31, 0x32, 0x31, 0x32, 0x34, 0x37,
    0x00, 0x00, 0x7e, 0x05, 0x69, 0x20, 0x01, 0x06, 0x01, 0x23, 0x23, 0x23, 0xa0, 0xa0, 0xa0, 0xe6,
    0xe6, 0xe6, 0x32, 0x32, 0x32, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
};
/* Bytes 4..15 are 3 LE float32 gyro zero-bias values; zero them for U2W IMU. */
static const uint8_t kFlash_013040[4] S2_TAIL_DATA = { 0x3b, 0xe0, 0xd3, 0x41 };
static const uint8_t kFlash_013080[49] S2_TAIL_DATA = {
    0x01, 0xad, 0xd9, 0x9a, 0x55, 0x56, 0x65, 0xa0, 0x00, 0x0a, 0xa0, 0x00, 0x0a, 0xe2, 0x20, 0x0e,
    0xe2, 0x20, 0x0e, 0x9a, 0xad, 0xd9, 0x9a, 0xad, 0xd9, 0x0a, 0xa5, 0x50, 0x0a, 0xa5, 0x50, 0x2f,
    0xf6, 0x62, 0x2f, 0xf6, 0x62, 0x0a, 0xff, 0xff, 0xb3, 0x67, 0x83, 0x2e, 0x66, 0x5e, 0x3a, 0x06,
    0x5f,
};
/* 0x0130c0..0x0130e7 matches 0x013080..0x0130a7; only bytes 40..48 differ. */
static const uint8_t kFlash_0130C0_tail[9] S2_TAIL_DATA = {
    0x2c, 0x08, 0x84, 0xd1, 0x65, 0x63, 0x2a, 0x26, 0x62,
};
#ifdef HOST_TEST
#define S2_EXT_CODE
#define S2_EXT_DATA
#else
#define S2_EXT_CODE __attribute__((noinline, section(".cave.ext.text")))
#define S2_EXT_DATA __attribute__((section(".cave.ext.rodata")))
#endif

static const uint8_t kFlash_013100_tail[12] = {
    0xa6, 0xf2, 0x62, 0xbd, 0xa8, 0x00, 0x08, 0x3d, 0x2f, 0xed, 0x20, 0x41,
};

#define S2_OFFSET_CODE __attribute__((noinline))

S2_EXT_CODE static uint8_t sim_flash_byte(uint32_t a) {
    unsigned off = a - 0x013000u;
    unsigned byte = off & 63u;
    switch (off >> 6) {
    case 0: return s2_usb_info_013000[byte];
    case 1:
        if (byte < 4u) return kFlash_013040[byte];
        if (byte < 16u) return 0u;
        break;
    case 2:
        if (byte < 49u) return kFlash_013080[byte];
        break;
    case 3:
        if (byte < 40u) return kFlash_013080[byte];
        if (byte < 49u) return kFlash_0130C0_tail[byte - 40u];
        break;
    case 4:
        if (byte < 12u) return 0u;
        if (byte < 24u) return kFlash_013100_tail[byte - 12u];
        break;
    }
    return 0xffu;
}

/* =========================================================================
 * Pairing constants & response sender
 * ========================================================================= */

static const uint8_t kControllerKeyB1[16] = {
    0x5c, 0xf6, 0xee, 0x79, 0x2c, 0xdf, 0x05, 0xe1,
    0xba, 0x2b, 0x63, 0x25, 0xc4, 0x1a, 0x5f, 0x10,
};

enum {
    S2_CONST_EMPTY   = 0u,
    S2_CONST_OK1     = 1u,
    S2_CONST_Z1      = 2u,
    S2_CONST_Z4      = 3u,
    S2_CONST_Z24     = 4u,
    S2_CONST_11_01   = 5u,
    S2_CONST_11_03   = 6u,
    S2_CONST_18_01   = 7u,
    S2_CONST_FW_INFO = 8u,
    S2_CONST_NFC     = 9u,
};

/* Reply kinds; values are stored in pending_rsp_valid / pending_q.valid. */
enum {
    S2_RSP_INLINE = 1u, /* data = payload bytes (<= 17 when queued) */
    S2_RSP_FLASH  = 2u, /* data = [rlen, addr0..3] */
    S2_RSP_CONST  = 3u, /* data = [const_id] */
};

static const uint8_t *s2_const_payload(uint8_t id, uint8_t *len_out) {
    /* All constant payloads, overlapped where their bytes coincide. */
    static const uint8_t kBlob[76] = {
        /*  0: OK1 / 11_01 */ 0x01,
        /*  1: zeros (Z1/Z4/Z24), last two also start 18_01 */
        0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
        /* 25: 18_01 tail */ 0x40,0xf0,0x00,0x00,0x60,0x00,
        /* 31: 11_03 */
        0x01,0x20,0x03,0x00,0x00,0x0a,0xe8,0x1c,0x3b,0x79,0x7d,0x8b,0x3a,0x0a,0xe8,
        0x9c,0x42,0x58,0xa0,0x0b,0x42,0x0a,0xe8,0x9c,0x41,0x58,0xa0,0x0b,0x41,
        /* 60: FW_INFO */
        0x02,0x01,0x04,0x02,0x0c,0x00,0x00,0x00,0x00,0x02,0x03,0x00,
        /* 72: NFC */ 0x61,0x12,0x50,0x0d,
    };
    static const uint8_t kTable[10][2] = { /* { offset, length } */
        { 0u,  0u  }, /* S2_CONST_EMPTY   */
        { 0u,  1u  }, /* S2_CONST_OK1     */
        { 1u,  1u  }, /* S2_CONST_Z1      */
        { 1u,  4u  }, /* S2_CONST_Z4      */
        { 1u,  24u }, /* S2_CONST_Z24     */
        { 0u,  4u  }, /* S2_CONST_11_01   */
        { 31u, 29u }, /* S2_CONST_11_03   */
        { 23u, 8u  }, /* S2_CONST_18_01   */
        { 60u, 12u }, /* S2_CONST_FW_INFO */
        { 72u, 4u  }, /* S2_CONST_NFC     */
    };
    if (id >= 10u) id = 0u;
    *len_out = kTable[id][1];
    return &kBlob[kTable[id][0]];
}

/* Build a reply directly in the notification buffer and send it. */
static int s2_emit_response(
    uint8_t kind,
    uint8_t via_vib_cmd,
    uint8_t cmd,
    uint8_t transport,
    uint8_t sub,
    const uint8_t *data,
    uint8_t len
) {
    /* Max response: 14 (prefix) + 8 (hdr) + 72 (8 + 64B flash read) = 94 bytes */
    uint8_t out[96];
    unsigned pos = via_vib_cmd ? 14u : 0u;
    if (via_vib_cmd) {
        record_zero(out, 14u);
    }
    uint8_t usb = (uint8_t)(S2_USB_ON() && !via_vib_cmd);
    uint8_t *hdr = out + pos;
    hdr[0] = cmd;
    hdr[1] = 0x01u;
    hdr[2] = transport;
    hdr[3] = sub;
    hdr[4] = usb ? 0x00u : 0x10u;
    hdr[5] = usb ? 0xf8u : 0x78u;
    hdr[6] = 0u;
    hdr[7] = 0u;
    pos += 8u;
    if (kind == S2_RSP_FLASH) {
        uint8_t rlen = data[0] > 64u ? 64u : data[0];
        uint32_t addr = (uint32_t)data[1]
                      | ((uint32_t)data[2] << 8)
                      | ((uint32_t)data[3] << 16)
                      | ((uint32_t)data[4] << 24);
        uint8_t *payload = out + pos;
        payload[0] = rlen;
        payload[1] = 0u;
        payload[2] = 0u;
        payload[3] = 0u;
        record_copy(&payload[4], &data[1], 4u);
        for (unsigned i = 0u; i < rlen; i++) {
            payload[8u + i] = sim_flash_byte(addr + i);
        }
        pos += 8u + rlen;
    } else {
        if (kind == S2_RSP_CONST) {
            data = s2_const_payload(data[0], &len);
        }
        /* Inline payloads are at most 17 bytes, constants at most 29. */
        record_copy(&out[pos], data, len);
        pos += len;
    }

    uint16_t handle = via_vib_cmd ? S2_H_CMD_RESP2 : S2_H_CMD_RESP1;
    int rc = usb ? CALL_USB_BULK_SEND(out, pos) : CALL_GATT_NOTIFY(BLS_CONN_HANDLE, handle, out, (int)pos);
    if (rc == 0 && cmd == 0x15u && sub == 0x03u && (S2_STATE->have_ltk & S2_BOND_DIRTY)) {
        S2_STATE->have_ltk |= S2_BOND_READY;
    }
    return rc;
}

static void s2_set_pending(
    uint8_t kind, uint8_t via_vib_cmd, uint8_t cmd, uint8_t transport,
    uint8_t sub, const uint8_t *data, uint8_t len
) {
    s2_proto_state_t *s = S2_STATE;
    s->pending_rsp_valid = kind;
    if (via_vib_cmd) s->flags |= S2_FLAG_PENDING_VIB;
    else s->flags &= (uint8_t)~S2_FLAG_PENDING_VIB;
    s->pending_cmd = cmd;
    s->pending_transport = transport;
    s->pending_sub = sub;
    s->pending_len = len;
    record_copy(s->pending_data, data, len);
}

static void s2_flush_pending_response(void) {
    s2_proto_state_t *s = S2_STATE;
    if (s->pending_rsp_valid == 0u) {
        return;
    }
    if (s2_emit_response(
            s->pending_rsp_valid, (s->flags & S2_FLAG_PENDING_VIB) != 0u,
            s->pending_cmd, s->pending_transport, s->pending_sub,
            s->pending_data, s->pending_len) != 0) {
        return;
    }
    if (s->pending_q.valid != 0u) {
        /* Promote second FIFO entry into slot 0 (1 byte for const, 5 bytes for flash read). */
        s2_set_pending(s->pending_q.valid, s->pending_q.via_vib, s->pending_q.cmd,
                       s->pending_q.transport, s->pending_q.sub, s->pending_q.data,
                       s->pending_q.valid == S2_RSP_FLASH ? 5u : 1u);
        s->pending_q.valid = 0u;
    } else {
        s->pending_rsp_valid = 0u;
    }
}

/*
 * Send a reply in FIFO order. A blocked slot 0 is retried first; if it is
 * still blocked, flash/const replies take the second FIFO slot (dropped when
 * that is full too) and inline replies are dropped. A reply that fails to
 * send now is kept in slot 0 for retry.
 */
static void s2_send_reply(
    uint8_t kind,
    uint8_t via_vib_cmd,
    uint8_t cmd,
    uint8_t transport,
    uint8_t sub,
    const uint8_t *data,
    uint8_t len
) {
    s2_proto_state_t *s = S2_STATE;
    if (s->pending_rsp_valid != 0u) {
        s2_flush_pending_response();
        if (s->pending_rsp_valid != 0u) {
            if (kind != S2_RSP_INLINE && s->pending_q.valid == 0u) {
                s->pending_q.valid = kind;
                s->pending_q.cmd = cmd;
                s->pending_q.transport = transport;
                s->pending_q.sub = sub;
                s->pending_q.via_vib = via_vib_cmd;
                record_copy(s->pending_q.data, data, len);
            }
            return;
        }
    }
    if (s2_emit_response(kind, via_vib_cmd, cmd, transport, sub, data, len) != 0
        && len <= sizeof(s->pending_data)) {
        s2_set_pending(kind, via_vib_cmd, cmd, transport, sub, data, len);
    }
}

static __attribute__((noinline)) void s2_get_local_bdaddr(uint8_t out[6]) {
#ifdef HOST_TEST
    host_get_local_bdaddr(out);
#else
    /* L8: Telink LL public BD_ADDR at 0x008449e4 */
    const volatile uint8_t *mac = (const volatile uint8_t *)0x008449e4u;
    record_copy(out, (const void *)mac, 6u);
#endif
}

/* =========================================================================
 * Pairing (0x15) & general command dispatcher
 * ========================================================================= */

/* Keep in .cave on this fork: .cave_ext already holds Home Ring and live U2T tuning. */
static void s2_handle_pairing(
    uint8_t via_vib_cmd,
    uint8_t transport,
    uint8_t sub,
    const uint8_t *payload,
    uint16_t len
) {
    s2_proto_state_t *s = S2_STATE;
    /* Replacing an existing console bond over BLE requires an active Pair-button window.
     * Wired (USB transport) pairing is always accepted, like a real Pro Controller 2. */
    if ((s->have_ltk & S2_BOND_VALID) && (s->flags & S2_FLAG_PAIRING_OPEN) == 0u &&
        !(transport == 0u && S2_USB_ON())) {
        s->pairing_stage = 0u;
        return;
    }
#ifdef S2_BOND_DIAGNOSTICS
    s->bond_diagnostics |= 0x01u;  /* Received a pairing command. */
#endif

    if (sub == 0x01u) { /* EXCHANGE_ADDRESSES */
        if (len < 8u) {
            s->pairing_stage = 0u;
            return;
        }
        record_copy(s->scratch.pair.pending_host_addr, &payload[2], 6u);
        s->pairing_stage = 1u;

        uint8_t reply[9];
        reply[0] = 0x01u;
        reply[1] = 0x04u;
        reply[2] = 0x01u;
        s2_get_local_bdaddr(&reply[3]);
        s2_send_reply(S2_RSP_INLINE, via_vib_cmd, 0x15u, transport, 0x01u, reply, 9u);
    } else if (sub == 0x04u) { /* EXCHANGE_KEYS */
        if (s->pairing_stage < 1u || len < 17u) {
            s->pairing_stage = 0u;
            return;
        }
        for (int i = 0; i < 16; i++) {
            s->scratch.pair.pending_ltk[i] = (uint8_t)(payload[1 + i] ^ kControllerKeyB1[i]);
        }
        s->pairing_stage = 2u;

        uint8_t reply[17];
        reply[0] = 0x01u;
        record_copy(&reply[1], kControllerKeyB1, 16u);
        s2_send_reply(S2_RSP_INLINE, via_vib_cmd, 0x15u, transport, 0x04u, reply, 17u);
    } else if (sub == 0x02u) { /* CONFIRM_LTK */
        /* A console that already holds an LTK for this controller skips 0x04 over USB and
         * confirms its stored key: answer with ours (a mismatch makes it re-key via 0x04). */
        if (s->pairing_stage == 1u && transport == 0u && S2_USB_ON() &&
            (s->have_ltk & S2_BOND_VALID)) {
            record_copy(s->scratch.pair.pending_ltk, s->ltk, 16u);
            s->pairing_stage = 2u;
        }
        if (s->pairing_stage < 2u || len < 17u) {
            s->pairing_stage = 0u;
            return;
        }
        uint8_t reply[17];
        reply[0] = 0x01u;
#ifdef HOST_TEST
        uint8_t key_rev[16];
        uint8_t blk_rev[16];
        for (int i = 0; i < 16; i++) {
            key_rev[i] = s->scratch.pair.pending_ltk[15 - i];
            blk_rev[i] = payload[1 + (15 - i)];
        }
        aes128_ecb_encrypt(key_rev, blk_rev, &reply[1]);
#else
        /* Stock aes_ll_encryption is BLE e() with LSB-first operands:
         * out = rev(AES(rev(key), rev(in))). It stores result words, so
         * use an aligned buffer and undo the final reversal here. */
        uint32_t e_le[4];
        stock_aes_ll_encrypt(s->scratch.pair.pending_ltk, &payload[1], (uint8_t *)e_le);
        for (int i = 0; i < 16; i++) reply[1 + i] = ((const uint8_t *)e_le)[15 - i];
#endif
        s->pairing_stage = 3u;
        s2_send_reply(S2_RSP_INLINE, via_vib_cmd, 0x15u, transport, 0x02u, reply, 17u);
    } else if (sub == 0x03u) { /* FINALISE */
        if (s->pairing_stage < 3u) {
            return;
        }
        record_copy(s->ltk, s->scratch.pair.pending_ltk, 16u);
        record_copy(s->host_addr, s->scratch.pair.pending_host_addr, 6u);
        s->have_ltk = S2_BOND_VALID | S2_BOND_DIRTY;
#ifdef S2_BOND_DIAGNOSTICS
        s->bond_diagnostics |= 0x02u;  /* Pairing reached finalization. */
#endif
        s->flags &= (uint8_t)~(S2_FLAG_BOND_ATTEMPTED | S2_FLAG_PAIRING_OPEN);
        s->pairing_stage = 0u;
        s->scratch.imu.valid = 0u;

        static const uint8_t kOk1Id = S2_CONST_OK1;
        s2_send_reply(S2_RSP_CONST, via_vib_cmd, 0x15u, transport, 0x03u, &kOk1Id, 1u);
    }
}

#define S2_FEATURE_RUMBLE      0x20u
#define S2_RUMBLE_REPORT_SIZE  33u
#define S2_RUMBLE_HOLD_TICKS   5u /* 50 ms at the stock 10 ms motor tick */

#ifdef HOST_TEST
#define CALL_SET_RUMBLE host_set_rumble
#else
#define CALL_SET_RUMBLE u2w_rumble
#endif

static void s2_stop_rumble(void) {
    if (S2_STATE->flags & S2_FLAG_RUMBLE_ACTIVE) {
        CALL_SET_RUMBLE(0u, 0u, 1u);
        S2_STATE->flags &= (uint8_t)~S2_FLAG_RUMBLE_ACTIVE;
    }
}

/* Combine the two bands and take the peak of the grip's 5 ms samples.
 * The U2W motor driver takes one scalar amplitude per grip. */
static uint8_t s2_rumble_level(const uint8_t *block) {
    uint16_t peak = 0u;
    unsigned count = (block[0] >> 4) & 3u;
    for (unsigned i = 0; i < count; i++) {
        const uint8_t *sample = block + 1u + i * 5u;
        uint16_t low = (sample[1] >> 2) | ((uint16_t)(sample[2] & 0x0fu) << 6);
        uint16_t high = (sample[3] >> 6) | ((uint16_t)sample[4] << 2);
        uint16_t combined = low + high;
        if (combined > peak) peak = combined;
    }
    if (peak == 0u) return 0u;
    uint16_t scaled = (uint16_t)((peak + 1u) >> 1);
    return scaled > 255u ? 255u : (uint8_t)scaled;
}

static void s2_apply_rumble(const uint8_t *report, uint16_t len) {
    if (len < S2_RUMBLE_REPORT_SIZE || (report[0] != 0u && report[0] != 2u) ||
        (S2_STATE->enabled_features & S2_FEATURE_RUMBLE) == 0u) return;

    const uint8_t *left = report + 1u;
    const uint8_t *right = report + 17u;
    /* Zero headers also appear in command-only writes. */
    if (left[0] == 0u && right[0] == 0u) return;
    if ((left[0] && (left[0] & 0xc0u) != 0x40u) ||
        (right[0] && (right[0] & 0xc0u) != 0x40u)) return;

    uint8_t left_level = s2_rumble_level(left);
    uint8_t right_level = s2_rumble_level(right);
    if (left_level || right_level) {
        /* Hold each pulse for 50 ms so 5 ms BLE bursts reach the 10 ms stock
         * motor tick and complete the ERM spin-up; silence lets it expire. */
        CALL_SET_RUMBLE(left_level, right_level, S2_RUMBLE_HOLD_TICKS);
        S2_STATE->flags |= S2_FLAG_RUMBLE_ACTIVE;
    }
}

static void s2_handle_vibration_cmd(uint8_t sub, const uint8_t *payload, uint16_t plen) {
    if (sub != 0x02u || plen < 1u) return;
    uint8_t sample = payload[0];
    if (sample == 0u) {
        s2_stop_rumble();
        return;
    }
    static const uint8_t kBuzz[5][2] = {
        { 160u, 20u }, { 255u, 80u }, { 110u, 8u }, { 150u, 12u }, { 180u, 15u },
    };
    unsigned index = sample <= 5u ? sample - 1u : 3u;
    CALL_SET_RUMBLE(kBuzz[index][0], kBuzz[index][0], kBuzz[index][1]);
    S2_STATE->flags |= S2_FLAG_RUMBLE_ACTIVE;
}

void s2_handle_command_bytes(uint8_t via_vib_cmd, const uint8_t *data, uint16_t len) {
    s2_proto_state_t *s = S2_STATE;

    if (via_vib_cmd) {
        if (len < S2_RUMBLE_REPORT_SIZE + 8u) {
            return;
        }
        data += S2_RUMBLE_REPORT_SIZE;
        len -= S2_RUMBLE_REPORT_SIZE;
    }
    if (len < 8u) {
        return;
    }

    uint8_t cmd = data[0];
    uint8_t transport = data[2];
    uint8_t sub = data[3];
    const uint8_t *payload = data + 8u;
    uint16_t plen = (uint16_t)(len - 8u);

    if (cmd == 0x15u) {
        s2_handle_pairing(via_vib_cmd, transport, sub, payload, plen);
        return;
    }

    /* Every reply is one constant payload except a well-formed flash read. */
    uint8_t kind = S2_RSP_CONST;
    uint8_t desc[5];
    uint8_t id = S2_CONST_EMPTY;
    if (cmd == 0x02u) { /* FLASH_READ */
        if (plen >= 8u) {
            kind = S2_RSP_FLASH;
            desc[0] = payload[0] > 64u ? 64u : payload[0];
            record_copy(&desc[1], &payload[4], 4u);
        }
    } else if (cmd == 0x07u) {
        id = S2_CONST_Z1;
    } else if (cmd == 0x16u) {
        id = S2_CONST_Z24;
    } else if (cmd == 0x11u) {
        id = sub == 0x01u ? S2_CONST_11_01 : S2_CONST_11_03;
    } else if (cmd == 0x18u) {
        if (sub == 0x01u) id = S2_CONST_18_01;
    } else if (cmd == 0x0cu) { /* FEATURE_SELECT */
        if (plen >= 1u) {
            if (sub == 0x02u) {
                s->feature_mask = payload[0];
                s->enabled_features = payload[0];
            } else if (sub == 0x04u) {
                s->enabled_features |= s->feature_mask ? (uint8_t)(payload[0] & s->feature_mask) : payload[0];
            } else if (sub == 0x05u) {
                s->enabled_features &= (uint8_t)(~payload[0]);
            }
        }
        if ((s->enabled_features & S2_FEATURE_RUMBLE) == 0u) s2_stop_rumble();
        id = S2_CONST_Z4;
    } else if (cmd == 0x10u) { /* FIRMWARE_INFO (FW 2.1.4 | Pro2 0x02 | BT 12.0.0 | DSP 2.3.0) */
        id = S2_CONST_FW_INFO;
    } else if (cmd == 0x03u && sub == 0x0du) { /* USB init: reply 01 00 00 00, start Report 0x09 */
        id = S2_CONST_11_01;
        S2_USB->stream = 1u;
#ifndef HOST_TEST
        *(volatile uint8_t *)0x00846519u = 2u; /* stock "link ready" gates stock_usb_ep4_send */
        *(volatile uint8_t *)0x0084651au = 2u;
#endif
    } else if (cmd == 0x01u && sub == 0x0cu) { /* NFC init probe */
        id = S2_CONST_NFC;
    } else if (cmd == 0x0au) {
        s2_handle_vibration_cmd(sub, payload, plen);
    }
    if (kind == S2_RSP_CONST) {
        desc[0] = id;
    }
    s2_send_reply(kind, via_vib_cmd, cmd, transport, sub, desc, kind == S2_RSP_FLASH ? 5u : 1u);
}

/* Telink GATT write callbacks: p[2..3] = l2capLen (= 3 + val_len), p+9 = value */
static int s2_att_write_common(void *p, uint8_t via_vib_cmd) {
    const uint8_t *pkt = (const uint8_t *)p;
    uint16_t l2cap_len = (uint16_t)pkt[2] | ((uint16_t)pkt[3] << 8);
    if (l2cap_len <= 3u || l2cap_len > 162u) { /* L2: bound against stale overflow length */
        return 0;
    }
    uint16_t len = (uint16_t)(l2cap_len - 3u);
    if (via_vib_cmd) s2_apply_rumble(pkt + 9u, len);
    s2_handle_command_bytes(via_vib_cmd, pkt + 9u, len);
    return 0;
}

int s2_cmd_write_cb(void *p) {
    return s2_att_write_common(p, 0u);
}

int s2_vib_cmd_write_cb(void *p) {
    return s2_att_write_common(p, 1u);
}

int s2_vib_write_cb(void *p) {
    const uint8_t *pkt = (const uint8_t *)p;
    uint16_t l2cap_len = (uint16_t)pkt[2] | ((uint16_t)pkt[3] << 8);
    if (l2cap_len >= 3u + S2_RUMBLE_REPORT_SIZE && l2cap_len <= 162u) {
        s2_apply_rumble(pkt + 9u, (uint16_t)(l2cap_len - 3u));
    }
    return 0;
}

/* =========================================================================
 * Telink LL_ENC_REQ LTK callback (registered via 0x16240)
 * ========================================================================= */

int s2_ltk_req_cb(uint16_t conn_handle, uint8_t *rand, uint16_t ediv) {
    (void)rand;
    (void)ediv;
    s2_proto_state_t *s = S2_STATE;
#ifdef S2_BOND_DIAGNOSTICS
    s->bond_diagnostics |= 0x04u;  /* Link layer requested an LTK. */
#endif
    if (s->have_ltk & S2_BOND_VALID) {
        CALL_LTK_REPLY(conn_handle, s->ltk);
    } else {
        CALL_LTK_NEG_REPLY(conn_handle);
    }
    return 1;
}

void s2_on_ble_connect(void) {
    s2_proto_state_t *s = S2_STATE;
#ifndef HOST_TEST
    s2_phy_reset_1m();
    /* Suppress stock 0xd4a2 200 ms BLE connect buzz; Switch 2 sends 0x0a/02 sample 3. */
    CALL_SET_RUMBLE(0u, 0u, 1u);
#endif
    s->pairing_stage = 0u;
    s->scratch.imu.valid = 0u;
    s->pending_rsp_valid = 0u;
    s->pending_q.valid = 0u;
    s->flags &= (uint8_t)~S2_FLAG_BOND_ATTEMPTED;
}

/* Dual-sector S2BD v6 persistence lives in shared s2_cfg.c. */
#ifdef S2_BOND_DIAGNOSTICS
void s2_save_bond_diagnostics(void) {
    s2_proto_state_t *s = S2_STATE;
    if (s->report_seq < 192u || (s->bond_diagnostics & 0x80u)) return;

    /* Append one checkpoint per boot outside the 32-byte bond record. */
    uint32_t addr = S2_BOND_SECTOR + 0x100u;
    uint8_t log[32];
    uint8_t flags = s->bond_diagnostics;
    s->bond_diagnostics |= 0x80u;
    if (!s2_flash_read_bytes(addr, sizeof(log), log)) return;
    for (unsigned i = 0; i < sizeof(log); i++) {
        if (log[i] == 0xffu) {
            s2_flash_program(addr + i, 1u, &flags, 0u);
            return;
        }
    }
}
#endif

#if !defined(HOST_TEST) && !defined(S2_BOND_DIAGNOSTICS)
#define S2_WIRED_IDENTITY 1
#endif

static __attribute__((noinline)) void s2_load_identity(unsigned wired) {
    s2_proto_state_t *s = S2_STATE;
    uint8_t rec[S2_BOND_RECORD_SIZE];
    int found = s2_bond_latest(rec) != 0u;
    if (!wired && !found) return;
    s2_bt_boot_t b;
    s2_rec_decode(rec, found, &b);
    uint8_t slot = b.slot;
#ifdef S2_WIRED_IDENTITY
    if (wired) {
        slot = b.last_mode_slots & 3u;
        uint8_t *mac = (uint8_t *)0x008449e4u;
        record_copy(mac, (const void *)0x00846d54u, 6u);
        s2_derive_slot_mac(mac, slot, found ? s2_rec_mac_gen(rec, slot) : 0u);
        s->have_ltk = 0u;
    }
#endif
    if ((b.s2_bond_mask & (uint8_t)(1u << slot)) == 0u) return;
    unsigned off = s2_slot_bond_off(slot);
    typedef char bond_fields_adjacent[
        offsetof(s2_proto_state_t, host_addr) == offsetof(s2_proto_state_t, ltk) + 16u ? 1 : -1];
    (void)sizeof(bond_fields_adjacent);
    record_copy((uint8_t *)s + offsetof(s2_proto_state_t, ltk), rec + off, 22u);
    s->have_ltk = S2_BOND_VALID;
}

void s2_bond_load(void) {
    s2_load_identity(0u);
}

static int s2_bond_same(const uint8_t *rec, const s2_bt_boot_t *b, const s2_proto_state_t *s) {
    if ((b->s2_bond_mask & (uint8_t)(1u << b->slot)) == 0u) return 0;
    unsigned off = s2_slot_bond_off(b->slot);
    const uint8_t *bond = (const uint8_t *)s + offsetof(s2_proto_state_t, ltk);
    return record_equal(rec + off, bond, 22u);
}

static void s2_bond_save(void) {
    s2_proto_state_t *s = S2_STATE;
    uint8_t cur[S2_BOND_RECORD_SIZE];
    uint32_t latest = s2_bond_latest(cur);
    s2_bt_boot_t b;
    s2_rec_decode(cur, latest != 0u, &b);
#ifdef S2_WIRED_IDENTITY
    if (S2_USB_ON() && (stock_is_non_ble() || S2_STOCK_BT != 0u)) b.slot = b.last_mode_slots & 3u;
#endif
    if (latest && cur[26] >= 6u && s2_bond_same(cur, &b, s)) {
        s->have_ltk = S2_BOND_VALID;
        return;
    }

    uint8_t rec[S2_BOND_RECORD_SIZE];
    s2_prepare_record(rec, latest, cur, b.s2_bond_mask);
    unsigned off = s2_slot_bond_off(b.slot);
    record_copy(rec + off, (const uint8_t *)s + offsetof(s2_proto_state_t, ltk), 22u);
    b.s2_bond_mask |= (uint8_t)(1u << b.slot);

#ifdef S2_BOND_DIAGNOSTICS
    s->bond_diagnostics |= 0x20u;  /* Reached the flash programming call. */
#endif
    if (!s2_record_commit(latest, cur, rec, &b, 0u)) return;
    s->have_ltk = S2_BOND_VALID;
#ifdef S2_BOND_DIAGNOSTICS
    s->bond_diagnostics |= 0x40u;  /* Readback matched. */
#endif
}

/* Once registration is complete and the reply has been queued, attempt the save once. */
static __attribute__((noinline)) void s2_commit_ready_bond(void) {
    s2_proto_state_t *s = S2_STATE;
    if (!(s->have_ltk & S2_BOND_READY) || (s->flags & S2_FLAG_BOND_ATTEMPTED) ||
        !s->enabled_features || s->pending_rsp_valid) return;
#ifdef S2_BOND_DIAGNOSTICS
    s->bond_diagnostics |= 0x10u;
#endif
    s->flags |= S2_FLAG_BOND_ATTEMPTED;
    s2_bond_save();
}

/* 16 MHz system tick shifted by 16 (~244.14 Hz). */
#define S2_WAKE_WINDOW_TICKS ((8000000u * 16u + 65535u) / 65536u)
#define S2_PAIR_WINDOW_TICKS ((60000000u * 16u + 65535u) / 65536u)

static void s2_set_advertising(uint8_t pairing) {
    s2_proto_state_t *s = S2_STATE;
    uint8_t adv[31];
    uint8_t flag = (s->flags & S2_FLAG_WAKE_ACTIVE) ? S2_ADV_WAKE_FLAG : 0u;
    s2_build_adv_data(adv, pairing ? S2_ADV_FORCE_DISCOVERY : flag);
    if (CALL_SET_ADV_DATA(adv, sizeof(adv)) != 0) {
        s->flags |= S2_FLAG_ADV_PENDING;
    } else {
        s->flags &= (uint8_t)~S2_FLAG_ADV_PENDING;
    }
}

void s2_startup_advertising(uint16_t tick, uint8_t pairing) {
    s2_proto_state_t *s = S2_STATE;
    s->window_start_tick = tick;
    s->flags &= (uint8_t)~(S2_FLAG_WAKE_ACTIVE | S2_FLAG_PAIRING_OPEN);
    if (pairing) {
        s->flags |= S2_FLAG_PAIRING_OPEN;
    } else if (s->have_ltk & S2_BOND_VALID) {
        s->flags |= S2_FLAG_WAKE_ACTIVE;
    }
    s2_set_advertising(pairing);
}

void s2_pairing_advertising(uint16_t tick) {
    s2_proto_state_t *s = S2_STATE;
    s->window_start_tick = tick;
    s->flags &= (uint8_t)~S2_FLAG_WAKE_ACTIVE;
    s->flags |= S2_FLAG_PAIRING_OPEN;
    s2_set_advertising(1u);
}

void s2_service_ble(uint16_t tick, uint8_t connected, uint8_t encrypted, uint8_t pairing) {
    s2_proto_state_t *s = S2_STATE;
#ifdef S2_BOND_DIAGNOSTICS
    if (encrypted) s->bond_diagnostics |= 0x08u;
#endif
    uint16_t elapsed = (uint16_t)(tick - s->window_start_tick);
    if ((s->flags & S2_FLAG_WAKE_ACTIVE) && (encrypted || elapsed >= S2_WAKE_WINDOW_TICKS)) {
        s->flags &= (uint8_t)~S2_FLAG_WAKE_ACTIVE;
        if (!connected) s->flags |= S2_FLAG_ADV_PENDING;
    }
    if ((s->flags & S2_FLAG_PAIRING_OPEN) && (encrypted || elapsed >= S2_PAIR_WINDOW_TICKS)) {
        s->flags &= (uint8_t)~S2_FLAG_PAIRING_OPEN;
        s->pairing_stage = 0u;
    }
    if ((s->flags & S2_FLAG_ADV_PENDING) && !connected) s2_set_advertising(pairing);

    /* Defer flash bond commit until Switch 2 finishes registration (enabled_features != 0)
     * and no response is pending, so the blocking 4 KiB SPI sector erase cannot drop BLE
     * connection events mid-pairing. */
    if (connected) s2_commit_ready_bond();
}

void s2_on_ble_disconnect(uint16_t tick, uint8_t pairing) {
    s2_proto_state_t *s = S2_STATE;
    if ((s->have_ltk & S2_BOND_READY) && (s->flags & S2_FLAG_BOND_ATTEMPTED) == 0u) {
        s->flags |= S2_FLAG_BOND_ATTEMPTED;
        s2_bond_save();
    }
#ifndef HOST_TEST
    s2_phy_reset_1m();
#endif
    s2_stop_rumble();
    s->enabled_features = 0u;
    s->feature_mask = 0u;
    record_zero(&s->cccd_common[0], 16u);
    s->pairing_stage = 0u;
    s->scratch.imu.valid = 0u;
    s->pending_rsp_valid = 0u;
    s->pending_q.valid = 0u;
    if (pairing) {
        s->window_start_tick = tick;
        s->flags &= (uint8_t)~S2_FLAG_WAKE_ACTIVE;
        s->flags |= S2_FLAG_PAIRING_OPEN;
    } else {
        s->flags &= (uint8_t)~S2_FLAG_PAIRING_OPEN;
    }
    s2_set_advertising(pairing);
}

/* =========================================================================
 * Switch 2 native 40-byte (0x28, hdr=0xf0) motion encoder + Q20 quaternion
 * ========================================================================= */

static void s2_put_bits(uint8_t *buf, unsigned start, unsigned width, uint32_t val) {
    uint32_t bits = (val & ((1u << width) - 1u)) << (start & 7u);
    uint8_t *dst = buf + (start >> 3);
    for (unsigned bytes = ((start & 7u) + width + 7u) >> 3; bytes != 0u; bytes--) {
        *dst++ |= (uint8_t)bits;
        bits >>= 8;
    }
}

static int32_t s2_clamp_i32(int32_t v, int32_t lo, int32_t hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

/* Learn the zero offset of the gyro while the controller lies still, and take it out of g[0..2].
 * g: gyro xyz (16.4 per deg/s) and accelerometer xyz (4096 per g). Still means that 1024 samples in a row (2.6 s over
 * Bluetooth) stay within 0.7 deg/s and 12 mg of the first one, which a hand did not in a test. An average above
 * 10 deg/s is no offset but a slow turn: the data sheets give +-1 deg/s for the ICM-42670-P and +-3 deg/s for the
 * BMI160 as typical, not as a maximum. The offset is kept until the controller turns off. */
#define OFFSET_SAMPLES 1024
S2_OFFSET_CODE static void s2_gyro_offset(int32_t g[6]) {
    s2_offset_t *o = S2_OFFSET;
    uint32_t n = o->n, moved = 0u;
    for (unsigned i = 0; i < 6u; i++) {
        int32_t v = i < 3u ? g[i] : g[i] >> 2;
        if (n == 0u) {
            o->first[i] = v;
            o->sum[i] = 0;
        }
        o->sum[i] += v;
        if ((uint32_t)(v - o->first[i] + 12) > 24u) moved = 1u;
    }
    n++;
    if (moved) n = 0u;
    if (n == OFFSET_SAMPLES) {
        n = 0u;
        for (unsigned i = 0; i < 3u; i++) {
            int32_t mean = (o->sum[i] + OFFSET_SAMPLES / 2) >> 10;
            if ((uint32_t)(mean + 164) <= 328u) o->offset[i] = mean;
        }
    }
    o->n = n;
    for (unsigned i = 0; i < 3u; i++) g[i] -= o->offset[i];
}

/* IMU frame of the U2W (+X=USB, +Y=Left, +Z=Up) to the one of a Pro Controller 2 (+X=Right, +Y=USB, +Z=Up):
 * gyro xyz (16.4 per deg/s), accelerometer xyz (4096 per g). */
static void s2_read_imu(int32_t v[6]) {
    int16_t u_ax, u_ay, u_az, u_gx, u_gy, u_gz;
    CALL_GET_IMU(&u_ax, &u_ay, &u_az, &u_gx, &u_gy, &u_gz);
    v[0] = -(int32_t)u_gy; v[1] = u_gx; v[2] = u_gz;
    v[3] = -(int32_t)u_ay; v[4] = u_ax; v[5] = u_az;
}

/* Turn the Q24 unit quaternion q = [w, x, y, z] for `ticks` (64 us) at `rate` (32.8 per deg/s), using 32-bit math
 * only, in sub-steps of <= 24 ticks (1.5 ms), so that the products below fit in 32 bits
 * (half-angle per step <= 0.047 rad with all axes at 2000 dps).
 * 0.5 * (rad(500)/16384) * (1/15625) * 2^20 = 0.0178722 ~= 2343 / 131072. */
S2_EXT_CODE static void s2_turn(int32_t *q, const int32_t *rate, uint32_t ticks) {
    while (ticks != 0u) {
        uint32_t n = ticks > 24u ? 24u : ticks;
        ticks -= n;
        int32_t h[3], p[4];
        for (unsigned i = 0; i < 4u; i++) p[i] = q[i] >> 9;
        for (unsigned i = 0; i < 3u; i++) h[i] = (((rate[i] * 2343) >> 7) * (int32_t)n + 512) >> 10;

        int32_t dw = 0;
        for (unsigned i = 0; i < 3u; i++) {
            unsigned a = i == 2u ? 0u : i + 1u, b = 3u - i - a;
            dw -= p[i + 1u] * h[i];
            q[i + 1u] += (p[0] * h[i] + p[a + 1u] * h[b] - p[b + 1u] * h[a]) >> 11;
        }
        q[0] += dw >> 11;

        /* One Newton-Raphson renormalization step: q += q * (1 - norm2) / 2. Scaling q itself and
         * rounding down cost ~7 Q20 units per step and component: a drift of up to ~0.4 deg/s. */
        int32_t err = 1 << 28;
        for (unsigned i = 0; i < 4u; i++) err -= (q[i] >> 10) * (q[i] >> 10);
        err >>= 15;
        for (unsigned i = 0; i < 4u; i++) q[i] += ((q[i] >> 10) * err) >> 4;
    }
}

/* A new IMU sample came in (main loop): add its rate to the rotation, for the time since the one before. */
S2_EXT_CODE void s2_motion_sample(void) {
    s2_proto_state_t *s = S2_STATE;
    s2_offset_t *o = S2_OFFSET;
    int32_t v[6];
    s2_read_imu(v);
    s2_gyro_offset(v);
    for (unsigned i = 0; i < 3u; i++) o->rate[i] = v[i] * 2;
    uint16_t now = (uint16_t)(CALL_GET_TICK() >> 10);
    uint32_t ticks = (uint16_t)(now - o->tick16);
    o->tick16 = now;
    if (ticks > 1562u) ticks = 1562u; /* clamp at 100 ms */
    /* Only while reports have motion data. Otherwise this memory can belong to the pairing, or after plugging in
     * during an 8BitDo or Xbox Bluetooth connection, still to stock code. */
    if ((s->enabled_features & S2_FEATURE_MOTION) && s->scratch.imu.valid && s->pairing_stage == 0u)
        s2_turn(s->scratch.imu.q, o->rate, ticks);
}

static void s2_pack_motion(uint8_t rep[63]) {
    s2_proto_state_t *s = S2_STATE;
    uint16_t tick16 = (uint16_t)(CALL_GET_TICK() >> 10); /* 15625 Hz (64 us/tick), wraps cleanly at 2^32 */
    int32_t v[6];
    s2_read_imu(v);

    if (!s->scratch.imu.valid) { /* first report: start from no rotation, 5 ms ago */
        for (unsigned i = 1; i < 4u; i++) s->scratch.imu.q[i] = 0;
        s->scratch.imu.q[0] = 1 << 24;
        s->scratch.imu.last_tick16 = (uint16_t)(tick16 - 78u);
        s->scratch.imu.valid = 1u;
    }
    uint32_t dt_ticks = (uint16_t)(tick16 - s->scratch.imu.last_tick16);
    if (dt_ticks == 0u) dt_ticks = 1u;
    if (dt_ticks > 1562u) dt_ticks = 1562u; /* clamp at 100 ms */
    s->scratch.imu.last_tick16 = tick16;

    /* Accumulate the 800 Hz timestamp of a Pro Controller 2 from wrap-safe 15625 Hz elapsed ticks:
     * 800 / 15625 * 65536 = 3355.44 -> 3355 (0.01% error). */
    uint32_t acc = (uint32_t)s->scratch.imu.sample_frac + dt_ticks * 3355u;
    uint32_t step = acc >> 16;
    s->scratch.imu.sample_frac = (uint16_t)(acc & 0xffffu);
    s->scratch.imu.sample_time12 = (uint16_t)((s->scratch.imu.sample_time12 + step) & 0xfffu);
    uint16_t t12 = s->scratch.imu.sample_time12;

    /* The rotation at this moment: assume the rate of the newest sample since then. Not for more than 15 ms,
     * in case no new samples come in. */
    int32_t q[4];
    for (unsigned i = 0; i < 4u; i++) q[i] = s->scratch.imu.q[i];
    uint32_t ahead = (uint16_t)(tick16 - S2_OFFSET->tick16);
    s2_turn(q, S2_OFFSET->rate, ahead > 234u ? 234u : ahead);

    /* Smallest-three quaternion encoding: [q0, q1, q2, q3] = [x, y, z, w]. */
    int32_t qc[4] = {
        q[1],
        q[2],
        q[3],
        q[0],
    };
    unsigned omit = 0u;
    int32_t best = -1;
    for (unsigned k = 3u; k < 7u; k++) {    /* q3 first: it wins a tie */
        unsigned i = k & 3u;
        int32_t a = qc[i] < 0 ? -qc[i] : qc[i];
        if (a > best) {
            best = a;
            omit = i;
        }
    }
    if (qc[omit] < 0) {
        for (unsigned i = 0; i < 4u; i++) qc[i] = -qc[i];
    }
    /* Selector 0 omits q3 (w), 1 omits q0 (x), 2 omits q1 (y), 3 omits q2 (z). */
    unsigned sel = (omit + 1u) & 3u;

    /* 30-byte compact form (linux-switch2 PROTOCOL.md 26-28): u12 time + u4 delta, constant 0x0c00, selector,
     * then 25-bit ratios at bits 161/192/223 and accel s16 at rep[0x21]/[0x25]/[0x29]. The remaining fields
     * (mid16, U0, U1, slow_u10) stay zero. A genuine Pro Controller 2 sends this form over USB, and over BLE
     * when 4-6 ticks (5-7.5 ms) have passed since the last report; its 40-byte forms are for longer steps. */
    rep[0x0e] = 0x1eu;
    rep[0x0f] = (uint8_t)t12;
    rep[0x10] = (uint8_t)((t12 >> 8) | ((step > 15u ? 15u : step) << 4));
    rep[0x12] = 0x0cu;
    rep[0x13] = (uint8_t)sel;

    /* Smallest-three, scaled to the largest component (as in SDL's Switch 2
     * decoder): send the other three as Q24 ratios to the omitted largest one,
     * biased by +2^24 into [0, 2^25-1]. Shift-subtract division: |c| <= best,
     * best >= 2^23. */
    for (unsigned k = 0; k < 3u; k++) {
        int32_t c = qc[(sel + k) & 3u];
        uint32_t num = (uint32_t)(c < 0 ? -c : c);
        uint32_t ratio = 0u;
        for (unsigned b = 0; b < 25u; b++) {
            ratio <<= 1;
            if (num >= (uint32_t)best) {
                num -= (uint32_t)best;
                ratio |= 1u;
            }
            num <<= 1;
        }
        int32_t raw = (1 << 24) + (c < 0 ? -(int32_t)ratio : (int32_t)ratio);
        if (raw > (1 << 25) - 1) raw = (1 << 25) - 1;
        s2_put_bits(rep, 161u + k * 31u, 25u, (uint32_t)raw);
        int32_t accel = s2_clamp_i32(v[3u + k], -32768, 32767);
        rep[0x21u + 4u * k] = (uint8_t)accel;
        rep[0x22u + 4u * k] = (uint8_t)(accel >> 8);
    }
}

/* =========================================================================
 * 63-byte common input report (0x05 on handle 0x000a)
 * Every Switch 2 controller has it next to its model's own report; a genuine Pro
 * Controller 2 streams it when a host subscribes to 0x000a. Layout: ndeadly
 * hid_reports.md, checked against btle_procon2_motion_0x000A.pcapng:
 *   0x00 u32 clock in ms, 0x04 u32 buttons, 0x0a/0x0d packed 12-bit sticks,
 *   0x1f u16 battery mV, 0x29 = 0x01, 0x2a motion: u32 time in us, s16 temperature,
 *   s16 accel xyz (4096 per g), s16 gyro xyz (2000 dps full scale).
 * ========================================================================= */

/* 0x05 button bit for each bit of the Pro Controller 2 report's rep[2..4]. */
static const uint8_t kCommonBtn[21] S2_EXT_DATA = {
    2u, 3u, 0u, 1u, 6u, 7u, 9u, 10u,       /* B A Y X R ZR Plus RStick */
    16u, 18u, 19u, 17u, 22u, 23u, 8u, 11u, /* Down Right Left Up L ZL Minus LStick */
    12u, 13u, 24u, 25u, 14u,               /* Home Capture GR GL C */
};

static inline __attribute__((always_inline)) void s2_put_u32(uint8_t *dst, uint32_t v) {
    for (unsigned i = 0; i < 4u; i++) dst[i] = (uint8_t)(v >> (8u * i));
}

/* rep holds the Pro Controller 2 report's buttons and sticks; send them as the common report. */
S2_EXT_CODE static int s2_send_common_report(uint8_t rep[63], uint8_t pct) {
    s2_proto_state_t *s = S2_STATE;
    uint8_t pro[9];
    record_copy(pro, &rep[2], 9u);
    record_zero(rep, 63u);

    /* clock_ms * 16000 is (mod 2^32) the tick its current ms began, so d is the ticks
     * since then while reports come at least once per tick wrap (268 s). */
    uint32_t d = CALL_GET_TICK() - s->clock_ms * 16000u;
    for (int b = 18; b >= 0; b--) {
        if (d >= (16000u << b)) {
            d -= 16000u << b;
            s->clock_ms += 1u << b;
        }
    }
    s2_put_u32(rep, s->clock_ms);

    uint32_t btn = 0u;
    for (unsigned i = 0; i < sizeof(kCommonBtn); i++) {
        if ((pro[i >> 3] >> (i & 7u)) & 1u) btn |= 1u << kCommonBtn[i];
    }
    s2_put_u32(&rep[4], btn);
    record_copy(&rep[0x0au], &pro[3], 6u);

    uint16_t mv = (uint16_t)(3300u + 9u * pct); /* only a percentage is known: 3.3..4.2 V */
    rep[0x1f] = (uint8_t)mv;
    rep[0x20] = (uint8_t)(mv >> 8);
    rep[0x29] = 0x01u;

    if (s->enabled_features & S2_FEATURE_MOTION) {
        s2_put_u32(&rep[0x2a], s->clock_ms * 1000u + (d >> 4));
        int16_t ax, ay, az, gx, gy, gz;
        CALL_GET_IMU(&ax, &ay, &az, &gx, &gy, &gz);
        /* Same axes as the Pro Controller 2 report; the U2W IMU already has these units. */
        int32_t m[6] = { -(int32_t)ay, ax, az, -(int32_t)gy, gx, gz };
        for (unsigned k = 0; k < 6u; k++) {
            int32_t v = s2_clamp_i32(m[k], -32767, 32767);
            rep[0x30u + 2u * k] = (uint8_t)v;
            rep[0x31u + 2u * k] = (uint8_t)(v >> 8);
        }
    }
    return CALL_GATT_NOTIFY(BLS_CONN_HANDLE, S2_H_COMMON_INPUT, rep, 63);
}

/* =========================================================================
 * 63-byte Pro Controller 2 input report (0x09 on handle 0x000e)
 * ========================================================================= */

static void pack_stick_word(uint8_t *dst, uint32_t raw) {
    /* 0x846d48/4c hold unsigned 16-bit LE axis pairs (0x7ff0..0x7fff at rest -> 0x800). */
    uint16_t x = (uint16_t)(0xfffu - ((raw >> 4) & 0xfffu));
    uint16_t y = (uint16_t)(0xfffu - ((raw >> 20) & 0xfffu));
    dst[0] = (uint8_t)(x & 0xffu);
    dst[1] = (uint8_t)(((y & 0x0fu) << 4) | ((x >> 8) & 0x0fu));
    dst[2] = (uint8_t)((y >> 4) & 0xffu);
}

int s2_send_input_report(void) {
    s2_proto_state_t *s = S2_STATE;
    /* H5: retry any queued command response before streaming input reports */
    if (s->pending_rsp_valid != 0u) {
        s2_flush_pending_response();
    }
    uint8_t usb = (uint8_t)S2_USB_ON();
    /* BLE: the Pro Controller 2 report while 0x000e is subscribed (the console),
     * otherwise the common report while 0x000a is. */
    uint8_t common = !usb && (s->cccd_pro2[0] & 0x01u) == 0u;
    if (common && (s->cccd_common[0] & 0x01u) == 0u) {
        return 0;
    }
#ifndef HOST_TEST
    if (!usb) {
    /* s2_pace_cb makes one report due before every connection event. The previous one is then
     * still waiting for the console to confirm it, so allow one packet in the queue. */
    if (stock_ll_tx_fifo_num() > 1u) {
        return 1;
    }
    }
#endif

#ifdef HOST_TEST
    uint32_t btn     = host_get_buttons();
    uint32_t raw_btn = host_get_raw_buttons();
    uint32_t ls      = host_get_lstick_raw();
    uint32_t rs      = host_get_rstick_raw();
    uint16_t trig    = host_get_triggers_raw();
#else
    const volatile uint32_t *in = (const volatile uint32_t *)0x00846d44u;
    uint32_t btn     = in[0];
    uint32_t raw_btn = *(const volatile uint32_t *)0x00845fe8u;
    uint32_t ls      = in[1];
    uint32_t rs      = in[2];
    uint16_t trig    = *(const volatile uint16_t *)0x00846d50u;
#endif

    uint8_t rep[63];
    record_zero(rep, sizeof(rep));

    rep[0] = s->report_seq++;

    /* Power byte: level 0..9 in bits [5:2] (exact /100 via *5243 >> 19 for 0..950) */
    uint8_t pct = CALL_GET_BAT_PCT();
    if (pct > 100u) pct = 100u;
    uint32_t num = (uint32_t)pct * 9u + 50u;
    uint8_t lvl = (uint8_t)((num * 5243u) >> 19);
    if (lvl > 9u) lvl = 9u;
    rep[1] = (uint8_t)(lvl << 2);

    /*
     * Map U2W internal 32-bit button mask (0x846d44, decoded from 0xe26a..0xe394)
     * into Switch 2 Pro Controller report offsets 2, 3, 4:
     *   rep[2]: 0x80 RStick 0x40 Plus 0x20 ZR 0x10 R 0x08 X 0x04 Y 0x02 A 0x01 B
     *   rep[3]: 0x80 LStick 0x40 Minus 0x20 ZL 0x10 L 0x08 Up 0x04 Left 0x02 Right 0x01 Down
     *   rep[4]: 0x10 C 0x08 GL 0x04 GR 0x02 Capture 0x01 Home
     */
    /* Source bit + 1, in ascending destination-bit order. Zero means unmapped. */
    static const uint8_t kBtnMap[21] = {
        14u, 13u, 5u, 6u, 12u, 16u, 1u, 3u,
        9u, 7u, 8u, 10u, 11u, 15u, 4u, 2u,
        18u, 17u, 26u, 27u, 0u,
    };
    for (unsigned i = 0; i < sizeof(kBtnMap); i++) {
        unsigned bit = kBtnMap[i];
        if (bit != 0u && ((btn >> (bit - 1u)) & 1u)) {
            rep[2u + (i >> 3)] |= (uint8_t)(1u << (i & 7u));
        }
    }
    if ((trig >> 8) > 0x4du)   rep[2] |= 0x20u; /* Analog ZR */
    if ((trig & 0xffu) > 0x4du) rep[3] |= 0x20u; /* Analog ZL */
    if (raw_btn & (1u << 27))  rep[4] |= 0x02u; /* Physical Square (Map) -> Capture */

    /* Sticks (H3: X=byte 1 inv, Y=byte 3 inv for Switch up=+Y) */
    pack_stick_word(&rep[5], ls);
    pack_stick_word(&rep[8], rs);

    if (common) {
        return s2_send_common_report(rep, pct);
    }

    /* Feature status byte at 0x0b: 0x30 (or 0x38 if rumble bit 0x20 enabled) */
    rep[0x0b] = (s->enabled_features & S2_FEATURE_RUMBLE) ? 0x38u : 0x30u;

    if ((s->enabled_features & S2_FEATURE_MOTION) && s->pairing_stage == 0u) {
        s2_pack_motion(rep);
    }

    if (usb) {
        return CALL_USB_SEND(rep, 63u, 0x09u) ? 0 : 1;
    }
    return CALL_GATT_NOTIFY(BLS_CONN_HANDLE, S2_H_PRO2_INPUT, rep, 63);
}

#ifndef S2_BOND_DIAGNOSTICS
/* =========================================================================
 * Wired Pro Controller 2 (057e:2069), Hold Y + USB in switch2 builds.
 * First milestone: enumeration, EP0 vendor requests, bulk command channel
 * (same dispatcher as BLE, USB framing), Report 0x09 with 30-byte motion, rumble.
 * Layout follows the console USB capture of a real Pro Controller 2 (FW 1.1.5).
 * ========================================================================= */

S2_EXT_CODE void s2_usb_begin(void) {
    s2_proto_state_t *s = S2_STATE;
    s2_usb_state_t *u = S2_USB;
#ifdef S2_WIRED_IDENTITY
    if (stock_is_non_ble() || S2_STOCK_BT != 0u) {
        record_zero(s, S2_STATE_BYTES);
        s2_load_identity(1u);
    }
#endif
    u->stream = 0u;
    u->rem_len = 0u;
    s->pending_rsp_valid = 0u;
    s->pending_q.valid = 0u;
    s->enabled_features = 0u;
    s->feature_mask = 0u;
    s->pairing_stage = 0u;
    s->report_seq = 0u;
    s->scratch.imu.valid = 0u;
    s->flags &= (uint8_t)~(S2_FLAG_BOND_ATTEMPTED | S2_FLAG_PENDING_VIB | S2_FLAG_RUMBLE_ACTIVE);
}

/* Called from the USB poll hook while latched: retry replies, time Report 0x09 to the host. */
S2_EXT_CODE void s2_usb_poll(void) {
    s2_usb_state_t *u = S2_USB;
    if (!S2_USB_ON()) return;
    s2_proto_state_t *s = S2_STATE;
    if (s->pending_rsp_valid != 0u) s2_flush_pending_response();
#ifdef S2_WIRED_IDENTITY
    if ((s->have_ltk & S2_BOND_READY) && !u->rem_len &&
        (*(const volatile uint8_t *)0x00800123u & 1u) == 0u) {
        s2_commit_ready_bond();
    }
#endif
    uint16_t now = (uint16_t)(CALL_GET_TICK() >> 10);
    if (USB_EP4_BUSY()) {
        u->last_tick = now;
        return;
    }
    if (u->stream && (uint16_t)(now - u->last_tick) >= S2_USB_REPORT_TICKS &&
        s2_send_input_report() == 0) {
        u->last_tick = now;
    }
}

/* EP0 vendor request c0 02 (16 B): firmware/type info + controller BD_ADDR (as in 15/01). */
S2_EXT_CODE void s2_usb_info_c002(uint8_t out[16]) {
    static const uint8_t kHead[10] = { 0x01, 0x01, 0x05, 0x00, 0x00, 0x00, 0x0c, 0x00, 0x00, 0x00 };
    record_copy(out, kHead, 10u);
    s2_get_local_bdaddr(&out[10]);
}

/* Interrupt OUT Report 0x02: same HD rumble layout as the BLE output characteristic. */
#ifndef S2_USB_TRACE
void s2_usb_rumble(const uint8_t *buf, uint16_t len) {
    s2_apply_rumble(buf, len);
}
#endif

/* Device: class EF/02/01 (IAD), EP0 8 B (stock Telink), bcdDevice 1.01, no strings. */
const uint8_t s2_usb_dev_desc[18] S2_TAIL_DATA = {
    0x12, 0x01, 0x00, 0x02, 0xef, 0x02, 0x01, 0x08,
    0x7e, 0x05, 0x69, 0x20, 0x01, 0x01, 0x00, 0x00, 0x00, 0x01,
};

/* FW 1.1.5 two-interface layout. Telink endpoints differ from the real 0x81/0x01/0x02/0x82:
 * only EP5/EP6 can receive, so HID = 0x84 IN / 0x05 OUT, vendor bulk = 0x06 OUT / 0x83 IN. */
const uint8_t s2_usb_cfg_desc[S2_USB_DESC_CFG_LEN] S2_TAIL_DATA = {
    0x09, 0x02, 0x50, 0x00, 0x02, 0x01, 0x00, 0xc0, 0xfa,
    0x08, 0x0b, 0x00, 0x01, 0x03, 0x00, 0x00, 0x00,
    0x09, 0x04, 0x00, 0x00, 0x02, 0x03, 0x00, 0x00, 0x00,
    0x09, 0x21, 0x11, 0x01, 0x00, 0x01, 0x22, S2_USB_DESC_REPORT_LEN, 0x00,
    0x07, 0x05, 0x84, 0x03, 0x40, 0x00, 0x04,
    0x07, 0x05, 0x05, 0x03, 0x40, 0x00, 0x04,
    0x08, 0x0b, 0x01, 0x01, 0xff, 0x00, 0x00, 0x00,
    0x09, 0x04, 0x01, 0x00, 0x02, 0xff, 0x00, 0x00, 0x00,
    0x07, 0x05, 0x06, 0x02, 0x40, 0x00, 0x00,
    0x07, 0x05, 0x83, 0x02, 0x40, 0x00, 0x00,
};

#ifndef S2_USB_TRACE /* trace builds drop it for space (the console never fetches it) */
const uint8_t s2_usb_report_desc[S2_USB_DESC_REPORT_LEN] S2_TAIL_DATA = {
    0x05, 0x01, 0x09, 0x05, 0xa1, 0x01, 0x85, 0x05, 0x05, 0xff, 0x09, 0x01, 0x15, 0x00, 0x26, 0xff,
    0x00, 0x95, 0x3f, 0x75, 0x08, 0x81, 0x02, 0x85, 0x09, 0x09, 0x01, 0x95, 0x02, 0x81, 0x02, 0x05,
    0x09, 0x19, 0x01, 0x29, 0x15, 0x25, 0x01, 0x95, 0x15, 0x75, 0x01, 0x81, 0x02, 0x95, 0x01, 0x75,
    0x03, 0x81, 0x03, 0x05, 0x01, 0x09, 0x01, 0xa1, 0x00, 0x09, 0x30, 0x09, 0x31, 0x09, 0x33, 0x09,
    0x35, 0x26, 0xff, 0x0f, 0x95, 0x04, 0x75, 0x0c, 0x81, 0x02, 0xc0, 0x05, 0xff, 0x09, 0x02, 0x26,
    0xff, 0x00, 0x95, 0x34, 0x75, 0x08, 0x81, 0x02, 0x85, 0x02, 0x09, 0x01, 0x95, 0x3f, 0x91, 0x02,
    0xc0,
};
#else
extern const uint8_t wired_dinput_desc[145];
#define s2_usb_report_desc wired_dinput_desc
#endif

#if !defined(HOST_TEST) && !defined(UNIFIED_MODE)
extern const uint8_t *stock_usb_dev_desc(uint16_t *len);
extern const uint8_t *stock_usb_cfg_desc(uint16_t *len);
extern const uint8_t *stock_usb_hid_desc(uint16_t *len);
extern const uint8_t *stock_usb_report_desc(uint16_t *len, uint8_t iface);

/* Shared GET_DESCRIPTOR hook (hooks.s passes idx in r2: 0 cfg, 1 dev, 2 HID, 3 report).
 * Switch2 builds leave the string getters stock: the Pro 2 descriptors carry no string indices. */
__attribute__((section(".cave.usbdesc"), noinline, used))
const uint8_t *wired_usb_desc_hook(uint16_t *len, uint32_t iface, uint32_t idx) {
    static const uint8_t *const kDesc[4] = {
        s2_usb_cfg_desc, s2_usb_dev_desc, &s2_usb_cfg_desc[26], s2_usb_report_desc,
    };
    static const uint8_t kLen[4] = { S2_USB_DESC_CFG_LEN, 18u, 9u, S2_USB_DESC_REPORT_LEN };
    if (*(volatile uint8_t *)0x0084651bu != USB_MODE_SWITCH) {
        if (idx == 0u) return stock_usb_cfg_desc(len);
        if (idx == 1u) return stock_usb_dev_desc(len);
        if (idx == 2u) return stock_usb_hid_desc(len);
        return stock_usb_report_desc(len, (uint8_t)iface);
    }
    if (idx == 3u) { /* like stock D-Input: a report descriptor fetch marks EP4 IN ready */
        *(volatile uint8_t *)0x00846519u = 2u;
        *(volatile uint8_t *)0x0084651au = 2u;
    }
    *len = kLen[idx];
    return kDesc[idx];
}
#endif /* !HOST_TEST && !UNIFIED_MODE */
#endif /* !S2_BOND_DIAGNOSTICS */
