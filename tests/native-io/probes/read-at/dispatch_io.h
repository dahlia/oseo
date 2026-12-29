/* Darwin Clang supplies Blocks. Keep their lifetime and Dispatch objects
 * on this side of the bridge. No callback enters the runtime. */
#include <dispatch/dispatch.h>

static void platform_cancel(void *platform) {
    dispatch_io_close((dispatch_io_t)platform, DISPATCH_IO_STOP);
}

static int platform_read(Read *job, size_t *count, int *error) {
    dispatch_queue_t queue = dispatch_queue_create("read", NULL);
    if (!queue) return ENOMEM;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    dispatch_semaphore_t clean = dispatch_semaphore_create(0);
    int fallback = ENOMEM;
    if (!done || !clean) goto out;
    dispatch_io_t channel = dispatch_io_create(DISPATCH_IO_RANDOM,
        job->file->fd, queue, ^(int code) {
            if (code) *error = code;
            dispatch_semaphore_signal(clean);
        });
    if (!channel) goto out;
    fallback = 0;
    probe.backend = "dispatch_io";
    dispatch_io_read(channel, job->offset, job->length, queue,
        ^(bool last, dispatch_data_t data, int code) {
            if (code) *error = code;
            if (data && !*error) {
                dispatch_data_apply(data, ^bool(dispatch_data_t region,
                    size_t offset, const void *bytes, size_t size) {
                    (void)region;
                    (void)offset;
                    if (size > job->length - *count) {
                        *error = EOVERFLOW;
                        return false;
                    }
                    memcpy((unsigned char *)job->buffer + *count, bytes, size);
                    *count += size;
                    return true;
                });
            }
            if (last) dispatch_semaphore_signal(done);
        });
    expose(job, channel);
    dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
    retire(job);
    dispatch_io_close(channel, 0);
    dispatch_release(channel);
    dispatch_semaphore_wait(clean, DISPATCH_TIME_FOREVER);
    dispatch_sync(queue, ^{});
out:
    if (done) dispatch_release(done);
    if (clean) dispatch_release(clean);
    dispatch_release(queue);
    return fallback;
}
