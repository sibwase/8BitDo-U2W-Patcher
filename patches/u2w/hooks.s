/*
 * TC32 patch entry points for U2W v1.10 Switch 2 BLE and persistent mode memory.
 */

#ifdef S2_BOND_DIAGNOSTICS
    .section .hook_profile_leds, "ax"
    .global _hook_profile_leds
_hook_profile_leds:
    tjl     s2_profile_led_slot_hook
#endif

    .section .hook_rf_stick_tx, "ax"
    .global _hook_rf_stick_tx
_hook_rf_stick_tx:
    tjl     s2_rf_stick_tx_hook

    .section .hook_scan_square, "ax"
    tjl     scan_square_stub

/* Replaces `r3 = [sp, #24]; [r5] = r3` at RAM 0x69e: r3 = buttons after the stock remap, which drops
 * Square (bit 27); r4 = raw buttons. The dongle's Switch mode reports the bit as Capture and D-Input
 * as button 16, everything else ignores it. Stock compares r3 with the last sent buttons next and reloads r0..r2 before use.
 * No push here: [sp, #24] is the caller's. */
    .section .text.scan_square, "ax"
    .align  2
    .thumb_func
scan_square_stub:
    tloadr  r3, [sp, #24]
    tmov    r0, #1
    tshftl  r0, r0, #27
    tand    r0, r4
    tor     r3, r0
    tstorer r3, [r5, #0]
    tjex    lr

/* Stock D-Input report (Bluetooth and wired), button bits 2, 3 and 0 at 0xe2d8, rewritten to the same
 * size with Square added as button 16. The report descriptors declare it, but stock never uses it.
 * r3 = buttons, [sp, #68] = report buttons; r0 and r2 are free, r1 is still needed. */
    .section .dinput_square, "ax"
    tloadr  r0, [sp, #68]
    tshftl  r2, r3, #29                 /* bit 2: stick click */
    tjpl    1f
    tmov    r2, #0x80
    tshftl  r2, r2, #7
    tor     r0, r2
1:  tshftl  r2, r3, #31                 /* bit 0: Plus */
    tjpl    1f
    tmov    r2, #0x80
    tshftl  r2, r2, #4
    tor     r0, r2
1:  tshftl  r2, r3, #4                  /* bit 27: Square -> button 16 */
    tjpl    1f
    tmov    r2, #0x80
    tshftl  r2, r2, #8
    tor     r0, r2
1:  tmov    r2, #8                      /* bit 3: Minus */
    tand    r2, r3
    tshftl  r2, r2, #7
    tor     r0, r2
    tstorer r0, [sp, #68]

#ifdef SW1_MODE
    /* Combined 2.4G stick + IMU packets (rf_combo.c) and peer UART freeze fix (peer_uart.c). */
    .section .hook_rf_ring_head, "ax"
    tjl     s2_rf_ring_head_hook

    .section .hook_rf_stick_send, "ax"
    tjl     s2_rf_stick_send_hook

    .section .hook_rf_ack, "ax"
    tjl     s2_rf_ack_hook

    .section .hook_rf_imu_tx, "ax"
    tjl     s2_rf_imu_tx_hook

    .section .hook_peer_uart_init, "ax"
    tjl     s2_peer_uart_init_hook

    .section .hook_peer_uart_wd, "ax"
    tjl     s2_peer_uart_watchdog_hook

    .section .hook_peer_uart_send, "ax"
    tjl     s2_peer_uart_send_hook

    .section .hook_peer_uart_rx, "ax"
    tjl     peer_uart_rx_stub

/* Replaces `r3 = 256` at RAM 0x992, in the UART receive interrupt once the new bytes are in the ring and
 * the interrupt flag is cleared. Stock reloads r0..r2 right after this and keeps nothing in ip. */
    .section .cave.ext.text, "ax"
    .align  2
    .thumb_func
peer_uart_rx_stub:
    tpush   {lr}
    tjl     s2_peer_uart_rx
    tmov    r3, #128
    tshftl  r3, r3, #1
    tpop    {pc}

    .section .hook_rf_scan, "ax"
    tjl     rf_scan_stub

/* Replaces `r3 = 16000` (1 ms) at RAM 0x794; r0 = ticks since the last scan. r0..r2 stay in use. */
    .section .cave.ext.text, "ax"
    .align  2
    .thumb_func
rf_scan_stub:
    tpush   {r0, r1, r2, lr}
    tjl     s2_rf_scan_interval
    tadd    r3, r0, #0
    tpop    {r0, r1, r2, pc}

    .section .hook_rf_imu_poll, "ax"
    tjl     rf_imu_poll_stub

/* Replaces `r1 = poll interval; cmp r4, r1` at 0xe58c (2.4G only; r4 = ticks since the last IMU poll). */
    .section .cave.ext.text, "ax"
    .align  2
    .thumb_func
rf_imu_poll_stub:
    tpush   {r0, r2, r3, lr}
    tadd    r0, r4, #0
    tjl     s2_rf_imu_poll_due
    tadd    r1, r0, #0
    tpop    {r0, r2, r3}
    tcmp    r1, #0
    tpop    {pc}
#endif

    .section .hook_bt_mac_init, "ax"
    .global _hook_bt_mac_init
_hook_bt_mac_init:
    tjl     s2_bt_mac_init_hook

    .section .hook_ble_init, "ax"
    .global _hook_ble_init
_hook_ble_init:
    tjl     ble_init_hook

    .section .hook_gatt_init, "ax"
    .global _hook_gatt_init
_hook_gatt_init:
    tjl     s2_gatt_init_hook

    .section .hook_smp_init, "ax"
    .global _hook_smp_init
_hook_smp_init:
    tjl     s2_smp_init_hook

    .section .hook_adv_data, "ax"
    .global _hook_adv_data
_hook_adv_data:
    tjl     s2_adv_data_hook

    .section .hook_scan_rsp, "ax"
    .global _hook_scan_rsp
_hook_scan_rsp:
    tjl     s2_scan_rsp_hook

    .section .hook_bond_count, "ax"
    .global _hook_bond_count
_hook_bond_count:
    tjl     s2_bond_count_hook

    .section .hook_adv_enable, "ax"
    .global _hook_adv_enable
_hook_adv_enable:
    tjl     s2_adv_enable_hook

    /* Stock saves its address record (flash 0x7c000) when a host connects in pairing mode.
     * .hook_pair_mac_inc already disabled that bump, so the erase only stalls the radio ~60-75 ms. */
    .section .hook_conn_pair_save, "ax"
    .global _hook_conn_pair_save
_hook_conn_pair_save:
    tjl     stock_noop

    .section .hook_conn_mtu, "ax"
    .global _hook_conn_mtu
_hook_conn_mtu:
    tjl     s2_connect_mtu_hook

    .section .hook_conn_param, "ax"
    .global _hook_conn_param
_hook_conn_param:
    tjl     s2_conn_param_hook

    .section .hook_disconn, "ax"
    .global _hook_disconn
_hook_disconn:
    tjl     s2_disconnect_hook

    .section .hook_batt_notify, "ax"
    .global _hook_batt_notify
_hook_batt_notify:
    tjl     s2_batt_notify_hook

    .section .hook_batt_refresh, "ax"
    tjl     s2_refresh_stock_battery_level

    .section .hook_input_report, "ax"
    .global _hook_input_report
_hook_input_report:
    tjl     s2_input_report_hook

#ifdef S2_BOND_DIAGNOSTICS
    .section .hook_elite_notify, "ax"
    tjl     elite_entry_notify
#else
    .section .hook_elite_notify, "ax"
    tjl     s2_dinput_notify_hook

    .section .hook_usb_init, "ax"
    tjl     s2_usb_init_hook

    .section .hook_usb_poll, "ax"
    tjl     s2_usb_poll_hook

    .section .hook_usb_vbus, "ax"
    tjl     s2_usb_vbus_hook

    .section .hook_usb_out, "ax"
    tjl     s2_usb_out_hook

    /* Wired Switch persona GET_DESCRIPTOR getter call sites (switch1: Switch 1 Pro 057e:2009,
     * switch2: Pro Controller 2 057e:2069): each stub passes its index in r2 to the shared
     * wired_usb_desc_hook (sw1_proto.c / s2_proto.c). */
    .section .hook_usb_cfg_desc, "ax"
    tjl     wired_usb_cfg_stub

    .section .hook_usb_dev_desc, "ax"
    tjl     wired_usb_dev_stub

#ifdef SW1_MODE
    .section .hook_usb_str_mfr, "ax"
    tjl     wired_usb_mfr_stub
#endif

#ifdef SW1_MODE
    .section .hook_usb_str_product, "ax"
    tjl     wired_usb_product_stub
#endif

    .section .hook_usb_hid_desc, "ax"
    tjl     wired_usb_hid_stub

    .section .hook_usb_report_desc, "ax"
    tjl     wired_usb_report_stub

    .section .cave.usbdesc, "ax"
    /* Global labels: TC32 ld mis-encodes `tjl` to section+addend relocations. */
    .global wired_usb_cfg_stub
wired_usb_cfg_stub:
    tmovs   r2, #0
    tj      wired_usb_desc_hook
    .global wired_usb_dev_stub
wired_usb_dev_stub:
    tmovs   r2, #1
    tj      wired_usb_desc_hook
#ifdef SW1_MODE
    .global wired_usb_mfr_stub
wired_usb_mfr_stub:
    tmovs   r2, #2
    tj      wired_usb_desc_hook
#endif
#ifdef SW1_MODE
    .global wired_usb_product_stub
wired_usb_product_stub:
    tmovs   r2, #3
    tj      wired_usb_desc_hook
#endif
    .global wired_usb_hid_stub
wired_usb_hid_stub:
#ifdef SW1_MODE
    tmovs   r2, #4
#else
    tmovs   r2, #2
#endif
    tj      wired_usb_desc_hook
    .global wired_usb_report_stub
wired_usb_report_stub:
#ifdef SW1_MODE
    tmovs   r2, #5
#else
    tmovs   r2, #3
#endif
    tj      wired_usb_desc_hook

#ifndef SW1_MODE
    /* Wired Pro Controller 2: EP0 setup dispatcher (setup + data stage) and EP6 OUT data. */
    .section .hook_usb_setup, "ax"
    tjl     s2_usb_setup_hook

    .section .hook_usb_setup_data, "ax"
    tjl     s2_usb_setup_hook

    .section .hook_usb_ep6_rx, "ax"
    tjl     s2_usb_ep6_hook

    .section .hook_usb_ep6_vendor, "ax"
    tjl     s2_usb_ep6_vendor_hook
#endif
#endif

    .section .hook_conn_interval, "ax"
    .global _hook_conn_interval
_hook_conn_interval:
    tjl     s2_conn_interval

    .section .cave.interval, "ax"
    .global s2_conn_interval
s2_conn_interval:
    tloadr  r3, .Lstock_bt
    tloadrb r3, [r3, #0]
    tcmp    r3, #0
    tjne    .Lstock_interval
    tsub    r2, r1, #4       /* Switch 2 uses a 5 ms interval */
    tj      .Linterval_done
.Lstock_interval:
    tsub    r2, r1, #6       /* Original 7.5 ms minimum */
.Linterval_done:
    tshftl  r2, r2, #16     /* Displaced instruction at 0x15b5e */
    tjex    lr
    .align  2
.Lstock_bt:
    .word   0x00845f77

    .section .hook_start_pairing, "ax"
    .global _hook_start_pairing
_hook_start_pairing:
    tjl     s2_start_pairing_hook

/* Home Ring PWM5: preserve stock on/off and pairing-blink control flow. */
    .section .hook_home_ring_blink_off, "ax"
    .global _hook_home_ring_blink_off
    .type _hook_home_ring_blink_off, %function
_hook_home_ring_blink_off:
    tpush   {lr}
    tmovs   r0, #0
    tjl     home_ring_blink_go
    .short  0x06c0
    .short  0x06c0

    .section .hook_home_ring_blink_on, "ax"
    .global _hook_home_ring_blink_on
    .type _hook_home_ring_blink_on, %function
_hook_home_ring_blink_on:
    tpush   {lr}
    tmovs   r0, #1
    tjl     home_ring_blink_go
    .short  0x06c0
    .short  0x06c0
    .short  0x06c0
    .short  0x06c0

    .section .hook_home_ring_solid_off, "ax"
    .global _hook_home_ring_solid_off
    .type _hook_home_ring_solid_off, %function
_hook_home_ring_solid_off:
    tjl     home_ring_maybe_off

    .section .hook_home_ring_solid_on, "ax"
    .global _hook_home_ring_solid_on
    .type _hook_home_ring_solid_on, %function
_hook_home_ring_solid_on:
    tjl     home_ring_maybe_on

    .section .hook_home_ring_init, "ax"
    .global _hook_home_ring_init
    .type _hook_home_ring_init, %function
_hook_home_ring_init:
    tjl     home_ring_setup
    .short  0x06c0
    .short  0x06c0
    .short  0x06c0

    .section .hook_pair_mac_inc, "ax"
    .global _hook_pair_mac_inc
_hook_pair_mac_inc:
    tjl     stock_noop /* Per-slot Pair MAC bump is handled in s2_bt_mac_init_hook */

    .section .hook_ble_app_loop, "ax"
    .global _hook_ble_app_loop
_hook_ble_app_loop:
    tjl     s2_ble_app_loop_hook

    .section .hook_24g_init, "ax"
    .global _hook_24g_init
_hook_24g_init:
    tjl     s2_24g_init_hook

    .section .hook_phy_update, "ax"
    .global _hook_phy_update
_hook_phy_update:
    tjl     s2_phy_update_dispatch

    .section .cave.phy_update, "ax"
    .global s2_phy_update_dispatch
s2_phy_update_dispatch:
    /* r1 = opcode, r6 = validated, optionally decrypted LL header. */
    tcmp    r1, #0x18
    tjne    .Lstock_phy
    tloadr  r3, .Lphy_stock_bt
    tloadrb r3, [r3, #0]
    tcmp    r3, #0
    tjne    .Lstock_phy
    tmov    r0, r6
    tjl     s2_handle_phy_update
    tloadr  r3, .Lphy_rx_done
    tjex    r3
.Lstock_phy:
    tloadr  r0, .Lll_features
    tloadr  r0, [r0, #0]
    tjex    lr
    .align  2
.Lphy_stock_bt:
    .word   0x00845f77
.Lphy_rx_done:
    .word   0x00016deb
.Lll_features:
    .word   0x00844a04

/* Fixed Elite entry points at the start of .cave_elite. The main cave and the
 * fixed hooks call these, so the Apple (default) and --xbox-series variants of
 * .cave_elite can be swapped without touching any other section. */
    .section .elite_entry, "ax"
    .global elite_entry_gatt_init
elite_entry_gatt_init:
    tj      elite_gatt_init
    .global elite_entry_notify
elite_entry_notify:
    tj      elite_notify_hook
    .global elite_entry_rumble
elite_entry_rumble:
    tj      elite_rumble_hook
