// The indirect call and its tail branch preserve SP. The extra call
// in the worse build must change the depth as well as both byte counts.
.text
.globl _main, _dispatch, _callback
.p2align 2
_main:
    stp x29, x30, [sp, #-16]!
    .rept 3000
    bl _dispatch
    .endr
    ldp x29, x30, [sp], #16
    mov w0, #0
    ret

_dispatch:
    stp x29, x30, [sp, #-32]!
#ifdef WORSE
    bl Lwrapper
    ldp x29, x30, [sp], #32
    ret
Lwrapper:
    stp x29, x30, [sp, #-32]!
#endif
    mov w11, #1
    cbz w11, Ldone
    bl Ltemporary
Ldone:
    adr x9, Ltail
#ifdef WORSE
    paciza x9
    blraaz x9
#else
    blr x9
#endif
    ldp x29, x30, [sp], #32
    ret
Ltail:
    b _callback
_callback:
    sub sp, sp, #64
    mov x10, x30
    bl Lrestore
    ret x10
Lrestore:
    add sp, sp, #64
    ret
Ltemporary:
    sub sp, sp, #16
    add sp, sp, #16
    ret
