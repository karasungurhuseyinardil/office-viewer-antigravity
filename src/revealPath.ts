import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';
import { activeViewerUri } from './providers/base';
import { t } from './lang';

// "Reveal Path in File Explorer": takes a path written in text (a viewer
// selection, an editor selection, or the clipboard — e.g. copied from the
// Claude Code chat, whose webview other extensions cannot add menus to) and
// opens it in File Explorer / Finder.

/** Cleans a path as written in prose: quotes, backticks, file:// URIs, ~, trailing ":line:col". */
export function cleanPathText(raw: string): string {
  let s = raw.trim().split(/\r?\n/)[0].trim();
  s = s.replace(/^[`'"“”‘’<(\[]+|[`'"“”‘’>)\]]+$/g, '').trim();
  if (/^file:\/\//i.test(s)) {
    try {
      s = vscode.Uri.parse(s).fsPath;
    } catch {
      // keep as typed
    }
  }
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = path.join(os.homedir(), s.slice(1));
  s = s.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (m, name: string) => process.env[name] ?? m);
  return s;
}

/** Variants to try: as written, without a trailing ":12:3" position, without trailing punctuation. */
function variants(s: string): string[] {
  const trimPunct = (v: string) => v.replace(/[.,;:!?]+$/, '');
  const stripPos = (v: string) => v.replace(/(:\d+){1,2}$/, '').replace(/#L\d+(-L?\d+)?$/i, '');
  const trimmed = trimPunct(s);
  return [...new Set([s, trimmed, stripPos(s), stripPos(trimmed), trimPunct(stripPos(trimmed))])].filter(Boolean);
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

/** Finds the file or folder a written path points to: absolute, workspace-relative, or next to the open file. */
export async function resolvePathText(raw: string): Promise<vscode.Uri | undefined> {
  const cleaned = cleanPathText(raw);
  if (!cleaned) return undefined;
  const bases = [
    ...(vscode.workspace.workspaceFolders ?? []).map((f) => f.uri),
    ...[activeViewerUri() ?? vscode.window.activeTextEditor?.document.uri]
      .filter((u): u is vscode.Uri => !!u && u.scheme === 'file')
      .map((u) => vscode.Uri.joinPath(u, '..')),
  ];
  for (const v of variants(cleaned)) {
    if (path.isAbsolute(v) || /^[a-zA-Z]:[\\/]/.test(v)) {
      const uri = vscode.Uri.file(v);
      if (await exists(uri)) return uri;
      continue;
    }
    const rel = v.replace(/^\.[\\/]/, '').split(/[\\/]+/);
    for (const base of bases) {
      const uri = vscode.Uri.joinPath(base, ...rel);
      if (await exists(uri)) return uri;
    }
  }
  // Partial path ("src/foo.ts" from a subfolder): search the workspace once.
  const last = variants(cleaned).pop() ?? cleaned;
  if (!path.isAbsolute(last) && vscode.workspace.workspaceFolders?.length) {
    const glob = '**/' + last.replace(/^\.[\\/]/, '').replace(/\\/g, '/').replace(/[{}[\]]/g, '?');
    const [hit] = await vscode.workspace.findFiles(glob, '**/node_modules/**', 1);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * Path text for the command: from a viewer's right-click context, the editor
 * selection (editor right-click), or the clipboard (palette / shortcut).
 */
async function pathTextFrom(arg: unknown): Promise<string> {
  const ctx = arg as { officeViewerPath?: unknown; webview?: unknown } | undefined;
  const fromViewer = ctx?.officeViewerPath;
  if (typeof fromViewer === 'string' && fromViewer.trim()) return fromViewer;
  if (typeof arg === 'string' && arg.trim()) return arg;
  const editor = vscode.window.activeTextEditor;
  if (arg instanceof vscode.Uri && editor && !editor.selection.isEmpty) return editor.document.getText(editor.selection);
  // Right-click in another extension's webview (e.g. the Claude Code chat): its
  // selection is not passed to us, so copy it with the editor's Copy command first.
  if (typeof ctx?.webview === 'string') return copyWebviewSelection();
  return vscode.env.clipboard.readText();
}

/** Copies the focused webview's selection and returns it (or the clipboard as it was). */
export async function copyWebviewSelection(): Promise<string> {
  const before = await vscode.env.clipboard.readText();
  await vscode.commands.executeCommand('editor.action.clipboardCopyAction');
  // The copy runs inside the webview and lands on the clipboard a moment later.
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 50));
    const now = await vscode.env.clipboard.readText();
    if (now !== before) return now;
  }
  return before;
}

export async function revealPath(arg?: unknown): Promise<void> {
  const text = (await pathTextFrom(arg)).trim();
  if (!text) {
    vscode.window.showWarningMessage(t('noPathText'));
    return;
  }
  const uri = await resolvePathText(text);
  if (!uri) {
    const shown = cleanPathText(text);
    vscode.window.showWarningMessage(t('pathNotFound', shown.length > 120 ? shown.slice(0, 119) + '…' : shown));
    return;
  }
  // Built-in command: opens Explorer/Finder with the file (or folder) selected.
  await vscode.commands.executeCommand('revealFileInOS', uri);
}
