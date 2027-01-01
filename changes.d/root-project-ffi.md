 -  `oseo run` and `oseo build` accept the experimental `--ffi FILE`, which
    lets a root project call C functions through `*.ffi.d.ts` declarations.
    The declaration syntax and the registration file can change in any
    release. Bindings declared by installed packages are still unavailable.
