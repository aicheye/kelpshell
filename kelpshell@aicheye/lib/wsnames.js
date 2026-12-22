// SPDX-License-Identifier: GPL-3.0-or-later

// Names of workspaces: "Work" in place of "Workspace 2".
//
// A name belongs to the workspace and not to its number, so it moves along
// when the workspace is dragged to another place. It goes when the shell
// removes the workspace, which it does once its last window has closed.
// lib/session.js writes the names with the strips, for the next login.

import {kept} from './kept.js';

const MAX_LENGTH = 24;

const store = kept('workspaceNames', () => ({names: new Map()}));

function live() {
    const wm = global.workspace_manager;
    return Array.from({length: wm.get_n_workspaces()}, (_, i) => wm.get_workspace_by_index(i));
}

/** The name of a workspace, or ''. */
export function workspaceName(ws) {
    return store.names.get(ws) ?? '';
}

/** "Work", or "Workspace 2" for one with no name. */
export function workspaceTitle(ws) {
    return workspaceName(ws) || `Workspace ${ws.index() + 1}`;
}

/** Name a workspace; '' takes its name away. */
export function setWorkspaceName(ws, name) {
    const spaces = live();
    for (const known of store.names.keys()) {
        if (!spaces.includes(known))
            store.names.delete(known);
    }
    const text = String(name ?? '').trim().slice(0, MAX_LENGTH).trim();
    if (text)
        store.names.set(ws, text);
    else
        store.names.delete(ws);
}

/** The workspaces that have a name: [{ws, name}]. */
export function namedWorkspaces() {
    return live().map(ws => ({ws, name: workspaceName(ws)})).filter(e => e.name);
}

/** The workspace with a name, in any case, or null. */
export function findWorkspace(name) {
    const text = String(name).trim().toLowerCase();
    return namedWorkspaces().find(e => e.name.toLowerCase() === text)?.ws ?? null;
}
