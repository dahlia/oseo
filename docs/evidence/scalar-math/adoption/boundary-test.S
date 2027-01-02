// Allocate outside the dispatch and tail-call free inside it. Exercise
// the return trap, a realloc and two equal products with unequal operands.
.text
.globl _main, _dispatch, _release
.p2align 2
_main:
    stp x29, x30, [sp, #-16]!
    mov x0, #7
    bl _malloc
    mov x1, #9
    bl _realloc
    bl _dispatch
    ldp x29, x30, [sp], #16
    mov w0, #0
    ret
_dispatch:
    stp x29, x30, [sp, #-32]!
    bl _release
    mov x0, #2
    mov x1, #8
    bl _calloc
    bl _free
    mov x0, #4
    mov x1, #4
    sub sp, sp, #16
    bl _calloc
    add sp, sp, #16
    bl _free
    ldp x29, x30, [sp], #32
    ret
_release:
    b _free
    // Supply the remaining import without calling it.
    b _realpath
