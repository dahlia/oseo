 -  With `--ffi FILE`, a project can use C bindings that an installed package
    declares in the `oseo.ffi` list of its *package.json*. The project must
    approve each binding, and each package that reaches it, in
    *oseo-ffi-approval.json*. The new `oseo build --dump-ffi` lists what an
    approval needs. All of this is experimental and can change in any
    release.
