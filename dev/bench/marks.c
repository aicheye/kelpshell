// SPDX-License-Identifier: GPL-3.0-or-later
// Reads a capture of the shell's profiler (dev/bench/record.py).
//
//   marks FILE                    time spent in each mark, largest first
//   marks FILE LABEL BUDGET_MS    one line: frames, mean and worst frame,
//                                 frames over the budget, worst parts
//
// A frame is one Clutter::FrameClock::dispatch() mark. Built by
// dev/bench.sh against sysprof-capture-4 (Fedora: sysprof-capture-devel).

#include <sysprof-capture.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_NAMES 512

static struct {
    char name[160];
    long count;
    double total_us, max_us;
} names[MAX_NAMES];
static int n_names;

static int compare(const void *a, const void *b)
{
    double x = ((const typeof(names[0]) *)a)->total_us, y = ((const typeof(names[0]) *)b)->total_us;
    return (x < y) - (x > y);
}

static void add(const char *name, double us)
{
    int i;
    for (i = 0; i < n_names; i++)
        if (!strcmp(names[i].name, name))
            break;
    if (i == n_names) {
        if (n_names == MAX_NAMES)
            return;
        snprintf(names[n_names++].name, sizeof names[0].name, "%s", name);
    }
    names[i].count++;
    names[i].total_us += us;
    if (us > names[i].max_us)
        names[i].max_us = us;
}

static double max_of(const char *name)
{
    for (int i = 0; i < n_names; i++)
        if (!strcmp(names[i].name, name))
            return names[i].max_us / 1000;
    return 0;
}

int main(int argc, char **argv)
{
    if (argc != 2 && argc != 4) {
        fprintf(stderr, "usage: marks FILE [LABEL BUDGET_MS]\n");
        return 2;
    }
    SysprofCaptureReader *reader = sysprof_capture_reader_new(argv[1]);
    if (!reader) {
        fprintf(stderr, "marks: cannot read %s\n", argv[1]);
        return 1;
    }
    double budget = argc == 4 ? atof(argv[3]) : 0;
    // MARKS_TIMELINE=MS: every mark longer than MS, with its start in ms
    // from the first mark, in the order they come.
    const char *timeline = getenv("MARKS_TIMELINE");
    double line_ms = timeline ? atof(timeline) : 0;
    int64_t first = -1;
    long frames = 0, over = 0;
    double sum = 0, worst = 0;
    SysprofCaptureFrameType type;
    while (sysprof_capture_reader_peek_type(reader, &type)) {
        if (type != SYSPROF_CAPTURE_FRAME_MARK) {
            if (!sysprof_capture_reader_skip(reader))
                break;
            continue;
        }
        const SysprofCaptureMark *mark = sysprof_capture_reader_read_mark(reader);
        if (!mark)
            break;
        double us = mark->duration / 1000.0;
        add(mark->name, us);
        if (first < 0)
            first = mark->frame.time;
        if (line_ms > 0 && us / 1000 > line_ms)
            printf("  %8.1f ms  %6.2f ms  %s\n", (mark->frame.time - first) / 1e6, us / 1000, mark->name);
        if (!strcmp(mark->name, "Clutter::FrameClock::dispatch()")) {
            frames++;
            sum += us / 1000;
            if (us / 1000 > worst)
                worst = us / 1000;
            if (budget > 0 && us / 1000 > budget)
                over++;
        }
    }
    if (argc == 4) {
        printf("%-16s frames %3ld  mean %5.2f ms  worst %5.2f ms  over budget %2ld  "
               "(worst: event %.1f, later %.1f, tick %.1f, layout %.1f, paint %.1f, swap %.1f)\n",
               argv[2], frames, frames ? sum / frames : 0, worst, over,
               max_of("Clutter::Stage::process_event()"), max_of("Meta::Later::invoke()"),
               max_of("Clutter::Timeline::do_tick()"), max_of("Clutter::Stage::maybe_relayout()"),
               max_of("Clutter::Stage::paint_view()"), max_of("Meta::StageImpl::swap_framebuffer()"));
        return 0;
    }
    qsort(names, n_names, sizeof names[0], compare);
    for (int i = 0; i < n_names; i++)
        printf("%9.1f ms %7ld x %8.0f us mean %8.0f us max  %s\n", names[i].total_us / 1000,
               names[i].count, names[i].total_us / names[i].count, names[i].max_us, names[i].name);
    return 0;
}
