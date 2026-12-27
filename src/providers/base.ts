import * as vscode from 'vscode';
import { openInDefaultApp } from '../openWith';
import { applySettingsFromWebview, readSettings } from '../settings';
import { currentLang, t } from '../lang';
import { lineOnOpen, textEditorAllowed } from '../textAllow';
import { ArchiveError, installSevenZip, listArchive, readArchiveEntry } from '../archive';
import { backupKey, orphanBackups, packBackup, unpackBackup } from './backupFile';
import { DocState, type Stamp } from './docState';

/** Error text + what the webview should offer (password box, 7-Zip install). */
function archiveFailure(e: unknown): { error: string; code?: string } {
  return { error: e instanceof Error ? e.message : String(e), code: e instanceof ArchiveError ? e.code : undefined };
}
import { open as fsOpen } from 'node:fs/promises';

/** Message the webview sends back when asked for its current content. */
export interface ContentPayload {
  /** docx: edited HTML. */
  html?: string;
  /** sheet: file bytes, base64. */
  base64?: string;
}

export interface FormatOptions {
  viewType: string;
  /** Webview bundle name in dist/webview (without .js). */
  script: string;
  /** True when the webview has an in-place edit mode. */
  editable: boolean;
  /** Turns the webview's content into file bytes. Required when editable. */
  toBytes?(payload: ContentPayload, doc: OfficeDocument): Promise<Uint8Array>;
  /** Called once before the first save of a document overwrites it. */
  beforeFirstSave?(doc: OfficeDocument): Promise<void>;
  /** Read at most this many bytes (huge files get a partial hex view). */
  maxBytes?: number;
}

export class OfficeDocument implements vscode.CustomDocument {
  savedOnce = false;
  /** Full file size when only the start of a huge file was read. */
  totalSize?: number;
  readonly state = new DocState();
  /** Save in progress: saves run one after the other. */
  saving: Promise<void> | undefined;
  /** The next save drops the edits and loads the file from disk instead (see loadFromDisk). */
  discardOnSave = false;
  /** Waits for a burst of file events to settle. */
  diskTimer: ReturnType<typeof setTimeout> | undefined;
  /** Backup of an earlier session this document was opened from; removed once it is no longer needed. */
  restoredFrom: vscode.Uri | undefined;
  /** Number of the newest backup: VS Code also asks to delete the ones it replaced. */
  backupCount = 0;
  /** Found by us, not by the editor, which therefore does not know yet that there are unsaved edits. */
  recovered = false;
  /** "Yazmayı bırakınca" auto save timer. */
  saveTimer: ReturnType<typeof setTimeout> | undefined;
  constructor(
    readonly uri: vscode.Uri,
    public bytes: Uint8Array,
  ) {}
  dispose(): void {}
}

/** Content plus the number of the newest edit in it. */
interface Snapshot {
  body: ContentPayload;
  seq: number;
}
type Pending = { resolve(p: Snapshot): void; reject(e: Error): void };

async function stampOf(uri: vscode.Uri): Promise<Stamp | undefined> {
  try {
    const { mtime, size } = await vscode.workspace.fs.stat(uri);
    return { mtime, size };
  } catch {
    return undefined; // deleted, or a scheme without stat
  }
}

/** How often a visible file is compared with the one on disk, in addition to file events. */
const DISK_CHECK_MS = 3000;

/** Every open viewer panel across all formats, so commands can find the active file. */
const openPanels = new Map<vscode.WebviewPanel, vscode.Uri>();

/** Files that should open straight in edit mode (e.g. a new meeting note). */
const editOnOpen = new Set<string>();
export function requestEditOnOpen(uri: vscode.Uri) {
  editOnOpen.add(uri.toString());
}

/** Text to jump to once a file opens (from "Notlarda ara" / action list). */
const findOnOpen = new Map<string, string>();

/** Opens `uri` in its Office viewer (or focuses it), then highlights `text` or shows `line`. */
export async function openAndFind(uri: vscode.Uri, viewType: string, text?: string, line?: number, column?: vscode.ViewColumn) {
  for (const [panel, panelUri] of openPanels) {
    if (panelUri.toString() !== uri.toString()) continue;
    panel.reveal(column);
    if (text) panel.webview.postMessage({ type: 'find', text });
    if (line) panel.webview.postMessage({ type: 'gotoLine', line });
    return;
  }
  if (text) findOnOpen.set(uri.toString(), text);
  if (line) lineOnOpen.set(uri.toString(), line);
  await vscode.commands.executeCommand('vscode.openWith', uri, viewType, column);
}


function postSettings(panel: vscode.WebviewPanel) {
  panel.webview.postMessage({ type: 'settings', settings: readSettings() });
}

/** Keeps every open viewer's settings menu in sync with the setting. */
export function broadcastSettings() {
  for (const panel of openPanels.keys()) postSettings(panel);
}

/** File shown in the currently focused viewer, if any. */
export function activeViewerUri(): vscode.Uri | undefined {
  for (const [panel, uri] of openPanels) if (panel.active) return uri;
  return undefined;
}

/** Path parts shown in the viewer's breadcrumb: workspace-relative, or just the file name. */
export function crumbParts(uri: vscode.Uri): string[] {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  if (!folder) return [uri.path.split('/').pop() ?? ''];
  return vscode.workspace.asRelativePath(uri, false).split('/');
}

/** Uri of breadcrumb part `depth` (0 = top folder, last = the file itself). */
export function crumbUri(uri: vscode.Uri, depth: number): vscode.Uri {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  const parts = crumbParts(uri);
  if (!folder || !Number.isInteger(depth) || depth < 0 || depth >= parts.length - 1) return uri;
  return vscode.Uri.joinPath(folder.uri, ...parts.slice(0, depth + 1));
}

/**
 * One provider class for every format. Read-only formats just never report
 * edits, so they are never dirty.
 */
export class OfficeEditorProvider implements vscode.CustomEditorProvider<OfficeDocument> {
  private readonly changeEmitter = new vscode.EventEmitter<vscode.CustomDocumentContentChangeEvent<OfficeDocument>>();
  readonly onDidChangeCustomDocument = this.changeEmitter.event;

  private readonly panels = new Map<OfficeDocument, vscode.WebviewPanel>();
  private readonly pending = new Map<number, Pending>();
  private nextRequestId = 1;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly options: FormatOptions,
  ) {}

  /** All providers, so a language change can reload every open viewer. */
  private static readonly all = new Set<OfficeEditorProvider>();

  /** Re-render open viewers (new UI language). Documents with unsaved edits keep their page until reopened. */
  static reloadAll() {
    for (const provider of OfficeEditorProvider.all) {
      for (const [doc, panel] of provider.panels) {
        if (doc.state.dirty) continue;
        const distRoot = vscode.Uri.joinPath(provider.context.extensionUri, 'dist', 'webview');
        panel.webview.html = provider.getHtml(panel.webview, distRoot);
      }
    }
  }

  static register(context: vscode.ExtensionContext, options: FormatOptions): vscode.Disposable {
    const provider = new OfficeEditorProvider(context, options);
    OfficeEditorProvider.all.add(provider);
    return vscode.window.registerCustomEditorProvider(
      options.viewType,
      provider,
      {
        // Ctrl+F is handled by our own find bar in the webview (see createFindBar).
        webviewOptions: { retainContextWhenHidden: true, enableFindWidget: false },
        supportsMultipleEditorsPerDocument: false,
      },
    );
  }

  async openCustomDocument(uri: vscode.Uri, openContext: vscode.CustomDocumentOpenContext): Promise<OfficeDocument> {
    const doc = new OfficeDocument(uri, new Uint8Array());
    if (openContext.backupId && (await this.restore(doc, vscode.Uri.parse(openContext.backupId)))) return doc;
    // The editor notes down backups only now and then. After a crash it may know nothing about the
    // last one, or point to one that is gone, so look for it ourselves.
    const orphan = await this.findOrphan(doc);
    if (orphan && (await this.restore(doc, orphan))) {
      doc.recovered = true;
      return doc;
    }
    await this.load(doc);
    return doc;
  }

  // ---------- Crash backups of unsaved edits ----------

  private get backupFolder() {
    return vscode.Uri.joinPath(this.context.globalStorageUri, 'unsaved');
  }

  private backupKey(doc: OfficeDocument) {
    const uri = doc.uri.toString();
    return backupKey(this.options.viewType + ' ' + (process.platform === 'linux' ? uri : uri.toLowerCase()));
  }

  private backupUri(doc: OfficeDocument) {
    return vscode.Uri.joinPath(this.backupFolder, `${this.backupKey(doc)}.${process.pid}`);
  }

  /** Newest backup of this file left behind by an editor that is no longer running. */
  private async findOrphan(doc: OfficeDocument): Promise<vscode.Uri | undefined> {
    if (!this.options.editable) return undefined;
    const entries = await vscode.workspace.fs.readDirectory(this.backupFolder).then(undefined, () => []);
    let newest: { uri: vscode.Uri; mtime: number } | undefined;
    for (const name of orphanBackups(entries.map(([n]) => n), this.backupKey(doc))) {
      const uri = vscode.Uri.joinPath(this.backupFolder, name);
      const mtime = (await stampOf(uri))?.mtime ?? 0;
      if (!newest || mtime > newest.mtime) newest = { uri, mtime };
    }
    return newest?.uri;
  }

  /** Opens `doc` with the unsaved edits in `backup`. False when that backup can't be read. */
  private async restore(doc: OfficeDocument, backup: vscode.Uri): Promise<boolean> {
    try {
      const { bytes, stamp } = unpackBackup(await vscode.workspace.fs.readFile(backup));
      doc.bytes = bytes;
      // The version the edits are based on: if the file changed since, the user is asked.
      doc.state.loaded(stamp ?? (await stampOf(doc.uri)));
      doc.state.dirty = true;
      doc.restoredFrom = backup;
      return true;
    } catch (e) {
      console.error('Office Viewer: could not read backup', e);
      return false;
    }
  }

  private async removeRestored(doc: OfficeDocument): Promise<void> {
    const uri = doc.restoredFrom;
    doc.restoredFrom = undefined;
    if (uri && uri.toString() !== this.backupUri(doc).toString()) await vscode.workspace.fs.delete(uri).then(undefined, () => undefined);
  }

  /** No unsaved edits any more. */
  private async removeBackups(doc: OfficeDocument): Promise<void> {
    await this.removeRestored(doc);
    if (this.options.editable) await vscode.workspace.fs.delete(this.backupUri(doc)).then(undefined, () => undefined);
  }

  /** Reads the file from disk into `doc`. */
  private async load(doc: OfficeDocument): Promise<void> {
    const { uri } = doc;
    const stamp = await stampOf(uri); // before reading: a change during the read is noticed later
    const max = this.options.maxBytes;
    if (max && stamp && stamp.size > max && uri.scheme === 'file') {
      // Only the beginning of very large files (ISO images, videos, dumps...).
      const handle = await fsOpen(uri.fsPath, 'r');
      try {
        const head = new Uint8Array(1024 * 1024);
        const { bytesRead } = await handle.read(head, 0, head.length, 0);
        doc.bytes = head.subarray(0, bytesRead);
        doc.totalSize = stamp.size;
      } finally {
        await handle.close();
      }
    } else {
      doc.bytes = await vscode.workspace.fs.readFile(uri);
      doc.totalSize = undefined;
    }
    doc.state.loaded(stamp);
  }

  // ---------- Changes made by other programs ----------

  /** Follows the file on disk while its viewer is open. */
  private watch(doc: OfficeDocument, panel: vscode.WebviewPanel): vscode.Disposable {
    // The folder is watched, not the name: "[" or "{" in a file name would be read as a pattern.
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.joinPath(doc.uri, '..'), '*'));
    const path = (uri: vscode.Uri) => (process.platform === 'linux' ? uri.path : uri.path.toLowerCase());
    const own = path(doc.uri);
    const onEvent = (uri: vscode.Uri) => {
      if (path(uri) === own) this.scheduleDiskCheck(doc);
    };
    // Events can be missed: the watcher starts a moment after the file was read, and some folders
    // send none (network drives, excluded folders). So a visible file is also looked at now and then.
    const timer = doc.uri.scheme === 'file' ? setInterval(() => panel.visible && this.scheduleDiskCheck(doc), DISK_CHECK_MS) : undefined;
    return vscode.Disposable.from(
      { dispose: () => clearInterval(timer) },
      watcher,
      watcher.onDidChange(onEvent),
      watcher.onDidCreate(onEvent), // programs that save by replacing the file
      panel.onDidChangeViewState(() => panel.visible && this.scheduleDiskCheck(doc)),
      vscode.window.onDidChangeWindowState((s) => s.focused && panel.visible && this.scheduleDiskCheck(doc)),
    );
  }

  private scheduleDiskCheck(doc: OfficeDocument, delay = 250) {
    clearTimeout(doc.diskTimer);
    doc.diskTimer = setTimeout(() => {
      this.checkDisk(doc).catch((e) => console.error('Office Viewer: could not reload', e));
    }, delay);
  }

  private async checkDisk(doc: OfficeDocument, emptySeen = false): Promise<void> {
    const panel = this.panels.get(doc);
    if (!panel || doc.saving) return; // a save compares versions itself
    const disk = await stampOf(doc.uri);
    const action = doc.state.onDiskChange(disk);
    if (action === 'nothing') return;
    if (disk!.size === 0 && !emptySeen) {
      // Usually another program is between emptying and writing the file.
      clearTimeout(doc.diskTimer);
      doc.diskTimer = setTimeout(() => void this.checkDisk(doc, true).catch(() => undefined), 1000);
      return;
    }
    if (action === 'ask') {
      panel.webview.postMessage({ type: 'diskChanged' });
      return;
    }
    await this.reload(doc);
  }

  private async reload(doc: OfficeDocument): Promise<void> {
    await this.load(doc);
    await this.removeBackups(doc);
    const panel = this.panels.get(doc);
    if (panel) this.postInit(doc, panel, true);
  }

  /**
   * Drops unsaved edits and shows the file as it is on disk. The editor only clears its
   * "unsaved" mark after a save, so this runs through one that writes nothing.
   */
  private async loadFromDisk(doc: OfficeDocument): Promise<void> {
    if (!doc.state.dirty) return this.reload(doc);
    doc.discardOnSave = true;
    try {
      await vscode.workspace.save(doc.uri);
    } finally {
      doc.discardOnSave = false;
    }
  }

  async resolveCustomEditor(doc: OfficeDocument, panel: vscode.WebviewPanel): Promise<void> {
    this.panels.set(doc, panel);
    openPanels.set(panel, doc.uri);
    const watching = this.watch(doc, panel);
    panel.onDidDispose(() => {
      watching.dispose();
      clearTimeout(doc.diskTimer);
      clearTimeout(doc.saveTimer);
      this.panels.delete(doc);
      openPanels.delete(panel);
    });

    const distRoot = vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview');
    panel.webview.options = { enableScripts: true, localResourceRoots: [distRoot] };
    panel.webview.html = this.getHtml(panel.webview, distRoot);

    panel.webview.onDidReceiveMessage(async (msg) => {
      switch (msg?.type) {
        case 'ready':
          doc.state.pageLoaded();
          postSettings(panel);
          this.postInit(doc, panel);
          if (doc.recovered) {
            doc.recovered = false;
            this.changeEmitter.fire({ document: doc }); // marks the tab as unsaved
            void vscode.window.showInformationMessage(t('recovered', doc.uri.path.split('/').pop() ?? ''));
          }
          if (doc.restoredFrom) this.scheduleDiskCheck(doc);
          break;
        case 'dirty':
          if (!this.options.editable) break;
          doc.state.edited(Number(msg.seq) || 0);
          // Every edit is reported: the editor renews its crash backup after each one.
          this.changeEmitter.fire({ document: doc });
          this.scheduleDelayedSave(doc);
          break;
        case 'loadFromDisk':
          await this.loadFromDisk(doc);
          break;
        case 'keepMine':
          // The next save may replace the version that is on disk now.
          doc.state.stamp = await stampOf(doc.uri);
          break;
        case 'save':
          await vscode.commands.executeCommand('workbench.action.files.save');
          break;
        case 'openExternal':
          void openInDefaultApp(doc.uri);
          break;
        case 'saveSettings':
          try {
            await applySettingsFromWebview(msg.values);
            postSettings(panel);
            panel.webview.postMessage({ type: 'settingsSaved' });
          } catch (e) {
            const reason = e instanceof Error ? e.message : String(e);
            postSettings(panel);
            panel.webview.postMessage({ type: 'settingsError', message: reason });
            const reload = t('reloadWindow');
            vscode.window
              .showErrorMessage(
                t('settingsSaveFailed', reason),
                reload,
              )
              .then((pick) => pick === reload && vscode.commands.executeCommand('workbench.action.reloadWindow'));
          }
          break;
        case 'openSettings':
          vscode.commands.executeCommand('workbench.action.openSettings', 'officeViewer');
          break;
        case 'tool':
          if (msg.id === 'editInTextEditor') await this.editInTextEditor(doc, panel, Number(msg.line) || 1);
          else if (msg.id === 'decompile') {
            const str = (v: unknown) => (typeof v === 'string' && v.length < 1000 ? v : undefined);
            await vscode.commands.executeCommand('officeViewer.decompile', doc.uri, str(msg.typeName), str(msg.member));
          }
          else await this.runTool(doc, String(msg.id), msg.format);
          break;
        // Archives the webview can't read (rar, 7z, tar.*, iso…): listed / extracted with bsdtar or 7-Zip.
        // The password lives only in the webview's memory and comes with each request.
        case 'archiveList': {
          if (doc.uri.scheme !== 'file') break;
          const password = typeof msg.password === 'string' && msg.password ? msg.password : undefined;
          try {
            panel.webview.postMessage({ type: 'archiveList', entries: await listArchive(doc.uri.fsPath, password) });
          } catch (e) {
            panel.webview.postMessage({ type: 'archiveList', ...archiveFailure(e) });
          }
          break;
        }
        case 'archiveEntry': {
          if (doc.uri.scheme !== 'file' || typeof msg.name !== 'string') break;
          const password = typeof msg.password === 'string' && msg.password ? msg.password : undefined;
          try {
            const data = await readArchiveEntry(doc.uri.fsPath, msg.name, password);
            panel.webview.postMessage({ type: 'archiveEntry', requestId: msg.requestId, base64: data.toString('base64') });
          } catch (e) {
            panel.webview.postMessage({ type: 'archiveEntry', requestId: msg.requestId, ...archiveFailure(e) });
          }
          break;
        }
        case 'install7zip':
          if (await installSevenZip()) panel.webview.postMessage({ type: 'archiveRetry' });
          break;
        case 'saveBytes':
          await saveBytes(doc.uri, String(msg.name ?? 'file'), String(msg.base64 ?? ''));
          break;
        case 'reveal':
          vscode.commands.executeCommand('revealFileInOS', crumbUri(doc.uri, Number(msg.depth)));
          break;
        case 'error':
          vscode.window.showErrorMessage(t('fileNotFound', String(msg.message)));
          break;
        case 'response': {
          const p = this.pending.get(msg.requestId);
          if (!p) break;
          this.pending.delete(msg.requestId);
          if (msg.error) p.reject(new Error(String(msg.error)));
          else p.resolve({ body: msg.body as ContentPayload, seq: Number(msg.seq) || 0 });
          break;
        }
      }
    });
  }

  /**
   * "Yazmayı bırakınca": save after the user stops typing for files.autoSaveDelay ms.
   * Only when Office Viewer manages auto save itself (not "use editor setting").
   */
  private scheduleDelayedSave(doc: OfficeDocument) {
    clearTimeout(doc.saveTimer);
    const { useEditorSetting, triggers } = readSettings().autoSave;
    if (useEditorSetting || !triggers.includes('afterDelay')) return;
    const delay = Math.max(200, vscode.workspace.getConfiguration('files').get<number>('autoSaveDelay', 1000));
    doc.saveTimer = setTimeout(() => {
      void (async () => {
        if (!doc.state.dirty || !this.panels.has(doc)) return;
        // Never interrupt typing with a question: the viewer's banner asks instead.
        if (doc.state.changedOnDisk(await stampOf(doc.uri))) this.scheduleDiskCheck(doc);
        else await vscode.workspace.save(doc.uri);
      })();
    }, delay);
  }

  /** "Edit in editor": the normal text editor at the same line, replacing this viewer tab. */
  private async editInTextEditor(doc: OfficeDocument, panel: vscode.WebviewPanel, line: number) {
    textEditorAllowed.add(doc.uri.toString());
    const pos = new vscode.Position(Math.max(0, line - 1), 0);
    await vscode.window.showTextDocument(doc.uri, {
      viewColumn: panel.viewColumn,
      preview: false,
      selection: new vscode.Range(pos, pos),
    });
    vscode.commands.executeCommand('revealLine', { lineNumber: Math.max(0, line - 1), at: 'top' });
    panel.dispose();
  }

  /** Araçlar menu: export, compare, search, action list. */
  private async runTool(doc: OfficeDocument, id: string, format?: unknown) {
    if ((id === 'export' || id === 'compare') && doc.state.dirty) {
      const save = t('saveAndContinue');
      const pick = await vscode.window.showWarningMessage(
        t('unsavedWarning'),
        { modal: true },
        save,
      );
      if (pick !== save) return;
      await vscode.workspace.save(doc.uri);
    }
    const folder = vscode.Uri.joinPath(doc.uri, '..');
    switch (id) {
      case 'export':
        return vscode.commands.executeCommand('officeViewer.convert', doc.uri, typeof format === 'string' ? format : undefined);
      case 'compare':
        return vscode.commands.executeCommand('officeViewer.compare', doc.uri);
      case 'searchNotes':
        return vscode.commands.executeCommand('officeViewer.searchNotes');
      case 'actionList':
        return vscode.commands.executeCommand('officeViewer.actionList', folder);
      case 'installVsix':
        return vscode.commands.executeCommand('officeViewer.installVsix', doc.uri);
      case 'addExplorerMenu':
        return vscode.commands.executeCommand('officeViewer.addExplorerMenu');
    }
  }

  /** Sends the file to the page. `reload`: same file, new content — the page keeps its place. */
  private postInit(doc: OfficeDocument, panel: vscode.WebviewPanel, reload = false) {
    const find = findOnOpen.get(doc.uri.toString());
    findOnOpen.delete(doc.uri.toString());
    const line = lineOnOpen.get(doc.uri.toString());
    lineOnOpen.delete(doc.uri.toString());
    const name = doc.uri.path.split('/').pop() ?? '';
    const startEditing = this.options.editable && (editOnOpen.delete(doc.uri.toString()) || readSettings().openInEditMode);
    panel.webview.postMessage({
      type: 'init',
      fileName: name,
      crumbs: crumbParts(doc.uri),
      ext: name.includes('.') ? (name.split('.').pop()?.toLowerCase() ?? '') : '',
      editable: this.options.editable,
      startEditing,
      find,
      line,
      totalSize: doc.totalSize,
      reload,
      dirty: doc.state.dirty,
      base64: Buffer.from(doc.bytes).toString('base64'),
    });
  }

  private requestContent(doc: OfficeDocument): Promise<Snapshot> {
    const panel = this.panels.get(doc);
    if (!panel) return Promise.reject(new Error('Editor is closed.'));
    const requestId = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      panel.webview.postMessage({ type: 'getContent', requestId });
      setTimeout(() => {
        if (this.pending.delete(requestId)) reject(new Error('Timed out waiting for editor content.'));
      }, 30_000);
    });
  }

  /** File bytes of what the page shows now, and the number of the newest edit in them. */
  private async currentBytes(doc: OfficeDocument): Promise<{ bytes: Uint8Array; seq: number }> {
    if (!this.options.editable || !this.options.toBytes) return { bytes: doc.bytes, seq: 0 };
    const { body, seq } = await this.requestContent(doc);
    return { bytes: await this.options.toBytes(body, doc), seq };
  }

  async saveCustomDocument(doc: OfficeDocument): Promise<void> {
    if (!this.options.editable) return;
    while (doc.saving) await doc.saving.catch(() => undefined);
    clearTimeout(doc.saveTimer);
    doc.saving = this.save(doc);
    try {
      await doc.saving;
    } finally {
      doc.saving = undefined;
    }
  }

  private async save(doc: OfficeDocument): Promise<void> {
    if (doc.discardOnSave) return this.reload(doc);
    if (doc.state.changedOnDisk(await stampOf(doc.uri))) {
      const [overwrite, load] = [t('diskOverwrite'), t('diskLoad')];
      const pick = await vscode.window.showWarningMessage(t('diskChangedSave', doc.uri.path.split('/').pop() ?? ''), { modal: true }, overwrite, load);
      if (pick === load) return this.reload(doc);
      if (pick !== overwrite) throw new vscode.CancellationError(); // stays unsaved
    }
    const { bytes, seq } = await this.currentBytes(doc);
    if (!doc.savedOnce && this.options.beforeFirstSave) await this.options.beforeFirstSave(doc);
    await vscode.workspace.fs.writeFile(doc.uri, bytes);
    doc.bytes = bytes;
    doc.savedOnce = true;
    const newer = doc.state.saved(seq, await stampOf(doc.uri));
    this.panels.get(doc)?.webview.postMessage({ type: 'saved', seq });
    if (!newer) await this.removeBackups(doc);
    else {
      // Typed while saving. The editor marks the file as saved once we return, so report the
      // edits again after that; otherwise closing the tab would drop them without asking.
      setTimeout(() => {
        if (!doc.state.dirty || !this.panels.has(doc)) return;
        this.changeEmitter.fire({ document: doc });
        this.scheduleDelayedSave(doc);
      }, 100);
    }
  }

  async saveCustomDocumentAs(doc: OfficeDocument, destination: vscode.Uri): Promise<void> {
    await vscode.workspace.fs.writeFile(destination, (await this.currentBytes(doc)).bytes);
  }

  async revertCustomDocument(doc: OfficeDocument): Promise<void> {
    clearTimeout(doc.saveTimer);
    await this.reload(doc);
  }

  async backupCustomDocument(
    doc: OfficeDocument,
    _ctx: vscode.CustomDocumentBackupContext,
    token: vscode.CancellationToken,
  ): Promise<vscode.CustomDocumentBackup> {
    const { bytes } = await this.currentBytes(doc);
    if (token.isCancellationRequested) throw new vscode.CancellationError();
    // Always the same file, replaced in one step: a crash at any moment leaves a complete backup.
    const uri = this.backupUri(doc);
    const temp = uri.with({ path: uri.path + '.tmp' });
    await vscode.workspace.fs.writeFile(temp, packBackup(bytes, doc.state.stamp));
    await vscode.workspace.fs.rename(temp, uri, { overwrite: true });
    if (doc.state.dirty) await this.removeRestored(doc);
    else await this.removeBackups(doc); // saved meanwhile
    const count = ++doc.backupCount;
    return {
      id: uri.toString(),
      delete: () => {
        if (count === doc.backupCount) void this.removeBackups(doc);
      },
    };
  }

  private getHtml(webview: vscode.Webview, distRoot: vscode.Uri): string {
    const nonce = makeNonce();
    const uri = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(distRoot, file)).toString();
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data: blob:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource} data: blob:`,
      `script-src 'nonce-${nonce}'`,
      'worker-src blob:',
      `media-src ${webview.cspSource} blob:`,
      `connect-src ${webview.cspSource}`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="${currentLang()}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link href="${uri('styles.css')}" rel="stylesheet">
</head>
<body data-asset-base="${uri('')}" data-lang="${currentLang()}">
  <header id="toolbar"></header>
  <div id="banner" hidden></div>
  <main id="content"><div class="loading">${t('loading')}</div></main>
  <script type="module" nonce="${nonce}" src="${uri(this.options.script + '.js')}"></script>
</body>
</html>`;
  }
}

/** Saves bytes sent by a viewer (e.g. a file taken out of a zip) where the user chooses. */
async function saveBytes(near: vscode.Uri, name: string, base64: string) {
  const safeName = name.replace(/[\\/:*?"<>|]/g, '_') || 'file';
  const dest = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.joinPath(near, '..', safeName) });
  if (!dest) return;
  await vscode.workspace.fs.writeFile(dest, Buffer.from(base64, 'base64'));
  const reveal = t('revealInFolder');
  if ((await vscode.window.showInformationMessage(t('savedFile', safeName), reveal)) === reveal) {
    await vscode.commands.executeCommand('revealFileInOS', dest);
  }
}

function makeNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 32; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return s;
}
