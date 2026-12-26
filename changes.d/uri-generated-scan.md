 -  `encodeURI()` and `encodeURIComponent()` use a scan written in
    TypeScript and generated into the bundled C runtime.
 -  Importing `oseo:private/string` from user code reports the missing
    module with `OSEO1001`.
