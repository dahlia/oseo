 -  The CLI identifies module files by real path. Links to one file are one
    module, and a query on an import no longer creates another instance.
 -  `run` and `build` report every failure in a module graph, with notes on
    the cause and the importing files.
 -  An invalid or unreadable *package.json* above a source file fails the
    build.
