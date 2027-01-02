# Sourced. `configure BUILD` selects one of the three measured builds.
configure() {
    unset OSEO_NATIVE_BUILD_CONFIG OSEO_NATIVE_TOOLCHAIN OSEO_HOST_CC
    unset OSEO_GC_EVERY_SAFEPOINT
    if [[ $1 = gcc || $1 = clang ]]; then
        export OSEO_NATIVE_TOOLCHAIN=host-cc OSEO_HOST_CC=$1
    else
        export OSEO_NATIVE_BUILD_CONFIG=$1
    fi
}
