/* Linker script for U2W v1.10 Switch 2 BLE TC32 patches */

SECTIONS
{
    /* Reserve 160 bytes above the initial supervisor stack for the GAP/HID
     * values that the shared stock ATT table reads in either HID mode. */
    elite_map_ram = 0x00847f60;
    elite_pnp_ram = elite_map_ram + 116;
    elite_name_ram = elite_map_ram + 124;
    /* switch2 builds (--defsym wired_usb_ram_reserve=32; switch1: 12) also keep RAM below that for the
     * wired Pro Controller 2 state (S2_USB @ 0x847f40) or switch1 rumble/U2T state (0x847f54..56). */
    /* 2.4G combined-packet & peer-UART state (switch1 reserves 24 + 8 B; switch2 reserves 0 + 0). */
    ble_event_ram = elite_map_ram - wired_usb_ram_reserve - ble_event_ram_reserve;
    rf_combo_ram = ble_event_ram - peer_uart_ram_reserve - rf_combo_ram_reserve;
    peer_uart_ram = rf_combo_ram + rf_combo_ram_reserve;
    /* switch2: gyro zero offset & latest rate (s2_offset_t, 80 B). */
    s2_offset_ram = rf_combo_ram - s2_offset_ram_reserve;
    /* --xbox-series: the 198-byte HID map needs its own buffer (elite_hidmap_reserve=200). */
    elite_hidmap_ram = s2_offset_ram - elite_hidmap_reserve;
    .elite_stack_top 0x000000d4 : { LONG(elite_hidmap_ram) }

    .cave_elite 0x0001c75c : {
        KEEP(*(.elite_entry))
        . = ALIGN(4);
        KEEP(*elite.o(.elite_fixed))
        *elite.o(.text .text.*)
        . = ALIGN(4);
        *elite.o(.rodata .rodata.*)
    }

    /* In relocated code: 2.4G scheduler, ACK, scan, and peer UART RX hooks (switch1). */
    .hook_rf_ring_head 0x000002ee : { *(.hook_rf_ring_head) }
    .hook_rf_stick_send 0x00000372 : { *(.hook_rf_stick_send) }
    .hook_rf_ack 0x00000cae : { *(.hook_rf_ack) }
    .hook_rf_imu_tx 0x0000e4d6 : { *(.hook_rf_imu_tx) }
    .hook_peer_uart_init 0x0000d8ee : { *(.hook_peer_uart_init) }
    .hook_peer_uart_wd 0x000017e0 : { *(.hook_peer_uart_wd) }
    .hook_peer_uart_send 0x00010530 : { *(.hook_peer_uart_send) }
    .hook_peer_uart_rx 0x00000992 : { *(.hook_peer_uart_rx) }
    .hook_rf_scan 0x00000794 : { *(.hook_rf_scan) }

    /* In relocated code: put Square, which the stock button remap drops, back into the button word. */
    .hook_scan_square 0x0000069e : { *(.hook_scan_square) }

    /* In relocated code: cap type-5 stick/button RF queue depth so IMU packets aren't starved. */
    . = 0x000006be;
    .hook_rf_stick_tx : { *(.hook_rf_stick_tx) }

    /* In relocated code: replace the profile LED index lookup for UART command 4. */
    . = 0x000007d4;
    .hook_profile_leds : { *(.hook_profile_leds) }

    /* 12 KiB zero cave inside bootloader-covered Telink flash [0x5000, 0x1ca60) */
    . = 0x0000a040;
    .cave : {
        *(.cave.init)
        *(.cave.csa2)
        *(.cave.interval)
        *(.cave.phy_update)
        *(.cave.usbdesc)
        *(EXCLUDE_FILE(*sw1_proto.o *s2_gatt.o *rf_combo.o) .text)
        *(EXCLUDE_FILE(*sw1_proto.o *s2_gatt.o *rf_combo.o) .text.*)
        . = ALIGN(4);
        *(EXCLUDE_FILE(*sw1_proto.o *s2_gatt.o *rf_combo.o) .rodata)
        *(EXCLUDE_FILE(*sw1_proto.o *s2_gatt.o *rf_combo.o) .rodata.*)
        . = ALIGN(4);
        *(.cave.home_ring)
    }

    /* Connect callback hooks (0xd448) */
    . = 0x0000d482;
    .hook_conn_pair_save : { *(.hook_conn_pair_save) }
    . = 0x0000d48a;
    .hook_conn_mtu : { *(.hook_conn_mtu) }
    . = 0x0000d496;
    .hook_conn_param : { *(.hook_conn_param) }

    /* Disconnect callback hook (0xd4e0) */
    . = 0x0000d4ea;
    .hook_disconn : { *(.hook_disconn) }

    /* Cold BLE startup hooks (0xd558) */
    . = 0x0000d570;
    .hook_bt_mac_init : { *(.hook_bt_mac_init) }
    . = 0x0000d58e;
    .hook_ble_init : { *(.hook_ble_init) }
    . = 0x0000d59a;
    .hook_gatt_init : { *(.hook_gatt_init) }
    . = 0x0000d5aa;
    .hook_smp_init : { *(.hook_smp_init) }
    . = 0x0000d5b2;
    .hook_adv_data : { *(.hook_adv_data) }
    . = 0x0000d5ba;
    .hook_scan_rsp : { *(.hook_scan_rsp) }
    . = 0x0000d5be;
    .hook_bond_count : { *(.hook_bond_count) }
    . = 0x0000d632;
    .hook_adv_enable : { *(.hook_adv_enable) }

    /* BLE main loop hooks (0xd6a0) */
    . = 0x0000d6d4;
    .hook_batt_notify : { *(.hook_batt_notify) }
    . = 0x0000d6da;
    .hook_input_report : { *(.hook_input_report) }
    . = 0x0000d74c;
    .hook_ble_app_loop : { *(.hook_ble_app_loop) }

    /* USB init, polling & VBUS hooks (0xd94a, 0xd9a8, 0xd9c2) and USB OUT hook (0x13b0e). */
    . = 0x0000d94a;
    .hook_usb_init : { *(.hook_usb_init) }
    . = 0x0000d9a8;
    .hook_usb_poll : { *(.hook_usb_poll) }
    . = 0x0000d9c2;
    .hook_usb_vbus : { *(.hook_usb_vbus) }

    /* Non-BLE (2.4G / USB) startup hook (replaces tjl 0xff94 at 0xd9ec). */
    . = 0x0000d9ec;
    .hook_24g_init : { *(.hook_24g_init) }

    /* Pair button advertising hook (stock pairing entry at 0xe168). */
    . = 0x0000e174;
    .hook_start_pairing : { *(.hook_start_pairing) }

    /* Battery percentage call inside the stock BLE notifier (0xe1cc). */
    .hook_batt_refresh 0x0000e1d0 : { *(.hook_batt_refresh) }

    /* Square as button 16 in the stock D-Input report (0xe248), same size as the code it replaces. */
    .dinput_square 0x0000e2d8 : { *(.dinput_square) }

    .hook_elite_notify 0x0000e460 : { *(.hook_elite_notify) }

    /* Our version of the stock IMU poller (0xe528..0xe5d0), in the same place. */
    .imu_poll 0x0000e528 : { *(.imu_poll.entry) *(.imu_poll) . = 168; }

    /* Home Ring: five stock-v1.10 call sites, guarded byte-for-byte in build.py. */
    . = 0x0000f54a;
    .hook_home_ring_blink_off : { *(.hook_home_ring_blink_off) }
    . = 0x0000f566;
    .hook_home_ring_blink_on : { *(.hook_home_ring_blink_on) }
    . = 0x0000f5ca;
    .hook_home_ring_solid_off : { *(.hook_home_ring_solid_off) }
    . = 0x0000f5ea;
    .hook_home_ring_solid_on : { *(.hook_home_ring_solid_on) }
    . = 0x0000f71c;
    .hook_home_ring_init : { *(.hook_home_ring_init) }

    /* Suppress global Pair MAC increment at 0xfab0 (replaced by per-slot mac_gen). */
    . = 0x0000fab0;
    .hook_pair_mac_inc : { *(.hook_pair_mac_inc) }

    .hook_usb_out 0x00013b0e : { *(.hook_usb_out) }

    /* Wired Switch 1 Pro GET_DESCRIPTOR getter call sites (switch1 builds only). */
    .hook_usb_cfg_desc 0x00013700 : { *(.hook_usb_cfg_desc) }
    .hook_usb_dev_desc 0x00013714 : { *(.hook_usb_dev_desc) }
    .hook_usb_str_mfr 0x0001372c : { *(.hook_usb_str_mfr) }
    .hook_usb_str_product 0x00013738 : { *(.hook_usb_str_product) }
    .hook_usb_hid_desc 0x00013786 : { *(.hook_usb_hid_desc) }
    .hook_usb_report_desc 0x00013796 : { *(.hook_usb_report_desc) }
    .hook_usb_setup 0x000139f8 : { *(.hook_usb_setup) }
    .hook_usb_setup_data 0x00013a32 : { *(.hook_usb_setup_data) }
    .hook_usb_ep6_rx 0x00013b52 : { *(.hook_usb_ep6_rx) }
    .hook_usb_ep6_vendor 0x00013b58 : { *(.hook_usb_ep6_vendor) }

    /* CONNECT_IND interval guard (replaces two instructions at 0x15b5c). */
    . = 0x00015b5c;
    .hook_conn_interval : { *(.hook_conn_interval) }

    /* Validated LL PHY control dispatch, after optional RX decryption. */
    . = 0x00016d0c;
    .hook_phy_update : { *(.hook_phy_update) }

    /* Preferred connection parameters (0x2a04) in the stock ATT table: 7.5 ms, latency 59, timeout 2 s,
     * matching the request at 0xd496 so BlueZ does not stall at 45 ms on fresh pairings. */
    .ble_conn_params 0x0001b558 : { SHORT(6) SHORT(6) SHORT(59) SHORT(200) }

    .elite_name_ptr 0x0001b61c : { LONG(elite_name_ram) }
    .elite_pnp_ptr 0x0001b724 : { LONG(elite_pnp_ram) }
    .elite_rumble_ptr 0x0001b8f0 : { LONG(elite_entry_rumble + 1) }
    .elite_map_len 0x0001b92c : { KEEP(*(.elite_map_len)) }
    .elite_map_ptr 0x0001b934 : { LONG(elite_hidmap_reserve ? elite_hidmap_ram : elite_map_ram) }
    .wired_dinput_desc 0x0001bc8c : { *(.wired_dinput_desc) }
    /* Wired D-Input EP4 IN bInterval in the stock configuration descriptor: 4 -> 1 ms (1000 Hz, switch1). */
    .wired_dinput_rate 0x0001be3d : { *(.wired_dinput_rate) }

    /* In-payload zero padding after the peer image and its checksum (0x286b0..0x28800). */
    .cave_tail 0x000286b0 : { *(.cave.tail.data) }

    /* Erased flash after the app image (0x28800..0x2b000), up to our pairing records:
     * overflow code/rodata beyond the zero caves, carried as .cave_ext in the JSON patch. */
    .cave_ext 0x00028800 : {
        *(.cave.ext.text)
        *sw1_proto.o(.text .text.*)
        *s2_gatt.o(.text .text.*)
        *rf_combo.o(.text .text.*)
        . = ALIGN(4);
        *(.cave.ext.rodata)
        *sw1_proto.o(.rodata .rodata.*)
        *s2_gatt.o(.rodata .rodata.*)
        *rf_combo.o(.rodata .rodata.*)
        . = ALIGN(4);
        *(.cave.home_ring.ext)
    }
    /DISCARD/ : {
        *(.comment)
        *(.ARM.*)
        *(.note.*)
    }
}
