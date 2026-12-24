// SPDX-License-Identifier: GPL-3.0-or-later

// libmutter's table of imported functions, for the modules that put a
// function of their own in the place of one that libmutter calls
// (scroll.c, configure-47.c). Only the two processor types Fedora builds the
// shell for are handled.

#pragma once

#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <gio/gio.h>
#include <elf.h>
#include <link.h>
#include <stdint.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

#if defined (__x86_64__)
#define RELOC_JUMP_SLOT R_X86_64_JUMP_SLOT
#define RELOC_GLOB_DAT R_X86_64_GLOB_DAT
#elif defined (__aarch64__)
#define RELOC_JUMP_SLOT R_AARCH64_JUMP_SLOT
#define RELOC_GLOB_DAT R_AARCH64_GLOB_DAT
#endif

#ifdef RELOC_JUMP_SLOT

// libmutter-51.so.0, and not libmutter-clutter-51.so.0.
static gboolean
is_libmutter (const char *path)
{
    const char *name = path ? strrchr (path, '/') : NULL;

    name = name ? name + 1 : path;
    return name && g_str_has_prefix (name, "libmutter-") && g_ascii_isdigit (name[10]);
}

// The address in a dynamic section: glibc has added the address the object
// is loaded at to it, on the two processor types above.
static uintptr_t
address (const struct dl_phdr_info *info, ElfW (Addr) value)
{
    return value < info->dlpi_addr ? info->dlpi_addr + value : value;
}

static void **
find_in (const struct dl_phdr_info *info, const ElfW (Rela) *rela, size_t size,
         const ElfW (Sym) *symbols, const char *strings, const char *wanted)
{
    size_t i;

    for (i = 0; rela && i < size / sizeof (ElfW (Rela)); i++) {
        unsigned long type = ELF64_R_TYPE (rela[i].r_info);

        if (type != RELOC_JUMP_SLOT && type != RELOC_GLOB_DAT)
            continue;
        if (!strcmp (strings + symbols[ELF64_R_SYM (rela[i].r_info)].st_name, wanted))
            return (void **) (info->dlpi_addr + rela[i].r_offset);
    }
    return NULL;
}

struct search {
    const char *wanted;
    void **entry;
    gboolean read_only;   // the entry is in the part glibc has made read-only
};

static int
search_object (struct dl_phdr_info *info, size_t size, void *data)
{
    struct search *search = data;
    const ElfW (Dyn) *dynamic = NULL;
    const ElfW (Sym) *symbols = NULL;
    const ElfW (Rela) *plt = NULL, *rela = NULL;
    const char *strings = NULL;
    size_t plt_size = 0, rela_size = 0;
    int i;

    if (!is_libmutter (info->dlpi_name))
        return 0;
    for (i = 0; i < info->dlpi_phnum; i++) {
        if (info->dlpi_phdr[i].p_type == PT_DYNAMIC)
            dynamic = (const ElfW (Dyn) *) (info->dlpi_addr + info->dlpi_phdr[i].p_vaddr);
    }
    for (; dynamic && dynamic->d_tag != DT_NULL; dynamic++) {
        switch (dynamic->d_tag) {
        case DT_SYMTAB: symbols = (gpointer) address (info, dynamic->d_un.d_ptr); break;
        case DT_STRTAB: strings = (gpointer) address (info, dynamic->d_un.d_ptr); break;
        case DT_JMPREL: plt = (gpointer) address (info, dynamic->d_un.d_ptr); break;
        case DT_RELA: rela = (gpointer) address (info, dynamic->d_un.d_ptr); break;
        case DT_PLTRELSZ: plt_size = dynamic->d_un.d_val; break;
        case DT_RELASZ: rela_size = dynamic->d_un.d_val; break;
        }
    }
    if (!symbols || !strings)
        return 1;
    search->entry = find_in (info, plt, plt_size, symbols, strings, search->wanted);
    if (!search->entry)
        search->entry = find_in (info, rela, rela_size, symbols, strings, search->wanted);
    for (i = 0; search->entry && i < info->dlpi_phnum; i++) {
        const ElfW (Phdr) *header = &info->dlpi_phdr[i];
        uintptr_t start = info->dlpi_addr + header->p_vaddr;

        if (header->p_type == PT_GNU_RELRO && (uintptr_t) search->entry >= start &&
            (uintptr_t) search->entry < start + header->p_memsz)
            search->read_only = TRUE;
    }
    return 1;
}

// Make libmutter call with where it calls the function name. The entry is
// changed only while it holds the address of that function, now.
static gboolean
replace_import (const char *name, void *now, void *with)
{
    struct search search = {name, NULL, FALSE};
    long page = sysconf (_SC_PAGESIZE);
    void *start;

    dl_iterate_phdr (search_object, &search);
    if (!search.entry || *search.entry != now)
        return FALSE;
    start = (void *) ((uintptr_t) search.entry & ~((uintptr_t) page - 1));
    if (search.read_only && mprotect (start, page, PROT_READ | PROT_WRITE) != 0)
        return FALSE;
    *search.entry = with;
    if (search.read_only)
        mprotect (start, page, PROT_READ);
    return TRUE;
}

#else

static gboolean
replace_import (const char *name, void *now, void *with)
{
    return FALSE;
}

#endif
