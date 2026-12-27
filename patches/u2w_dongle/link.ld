/* U2W dongle v1.06: hooks sit in relocated code (run address = image offset).
 * Never hook anything in flash sector 0x5000 (offsets below 0x1000): the bootloader reads the image
 * length from 0x5018 even to check its staging copy, so losing power with that sector erased would
 * break its automatic restore. */
SECTIONS
{
    .hook_rx   0x000012c4 : { *(.hook_rx) }
    .hook_main 0x00001536 : { *(.hook_main) }
    /* Erased flash after the app image, in its last sector (0xee00..0xf000). */
    .tail      0x0000ee00 : { *(.text .text.*) . = ALIGN(4); *(.rodata .rodata.*) }
    /DISCARD/ : { *(.comment) *(.ARM.*) *(.note.*) }
}
