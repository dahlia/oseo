#include "cstring_probe.h"
#include <stdlib.h>

unsigned scan_calls;

double scan_probe(const char *text, char **end) {
    ++scan_calls;
    /* The view has a guard byte on each side in the backing array. */
    if (*text == '<') *end = (char *)text - 1;
    else if (*text == '>') *end = (char *)text + 2;
    else if (*text == '?') *end = NULL;
    else return strtod(text, end);
    return 0;
}
