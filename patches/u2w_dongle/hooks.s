/* U2W dongle v1.06 patch entry points (combined 2.4G stick + IMU packets). */

    .section .hook_rx, "ax"
    tjl     rf_combo_rx

    .section .hook_main, "ax"
    tjl     rf_combo_main_stub

    .section .text.stubs, "ax"
    .align 2
/* Replaces `r3 = r4 - 118` at 0x1536 (r4 = packet type). r0..r2 are dead there. */
    .thumb_func
rf_combo_main_stub:
    tpush   {r4, lr}
    tadd    r0, r4, #0
    tjl     rf_combo_main
    tadd    r3, r4, #0
    tsub    r3, #118
    tpop    {r4, pc}
