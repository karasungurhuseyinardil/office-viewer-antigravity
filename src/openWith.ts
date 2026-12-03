import * as vscode from 'vscode';
import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { t } from './lang';

// "Open in default app". On Windows a type with no default app (e.g. .sql or
// .json with several candidates but none picked) makes `explorer.exe <file>`
// do nothing, and the system "Open with" dialog does not show when started
// from the extension host. So we read the apps Windows has registered for the
// extension and let the user pick one here.

let memento: vscode.Memento | undefined;
/** Remembers the last app picked per extension (called once from activate). */
export function initOpenWith(context: vscode.ExtensionContext) {
  memento = context.globalState;
}
const LAST_KEY = 'officeViewer.openWith.last';

function reg(args: string[]): Promise<string | undefined> {
  return new Promise((resolve) =>
    execFile('reg.exe', args, { windowsHide: true, timeout: 3000 }, (err, stdout) => resolve(err ? undefined : stdout)),
  );
}

/** One registry value (default value when `name` is omitted). */
async function regValue(key: string, name?: string): Promise<string | undefined> {
  const out = await reg(['query', key, ...(name ? ['/v', name] : ['/ve'])]);
  const m = out && /REG_\w+\s+(.*\S)\s*$/m.exec(out);
  return m ? m[1] : undefined;
}

/** All value names and data directly under a key. */
async function regValues(key: string): Promise<{ name: string; data: string }[]> {
  const out = await reg(['query', key]);
  if (!out) return [];
  const rows: { name: string; data: string }[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^ {4}(.+?) {4}REG_\w+(?: {4}(.*))?$/.exec(line);
    if (m) rows.push({ name: m[1], data: (m[2] ?? '').trim() });
  }
  return rows;
}

const FILE_EXTS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts';

/** True when Windows has a default app for this extension. */
async function hasDefaultApp(ext: string): Promise<boolean> {
  if (!ext) return false;
  // Windows 11 keeps the choice in UserChoiceLatest on newer builds, UserChoice before.
  for (const sub of ['UserChoiceLatest', 'UserChoice']) {
    if (await regValue(`${FILE_EXTS}\\${ext}\\${sub}`, 'ProgId')) return true;
  }
  const progId = await regValue(`HKCR\\${ext}`);
  return !!progId && !!(await reg(['query', `HKCR\\${progId}\\shell\\open\\command`]));
}

/** Splits a command line into the program and its arguments (quotes respected). */
export function splitCommand(cmd: string): string[] {
  const parts: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (let m = re.exec(cmd); m; m = re.exec(cmd)) parts.push(m[1] ?? m[2]);
  return parts;
}

interface App {
  label: string;
  exe: string;
  args: string[];
}

/**
 * Turns an "open" command into program + args for `file`: %1 / %L / %V become
 * the file, environment variables are expanded, a DDE-only command (/dde) gets
 * the file appended instead.
 */
export function buildLaunch(command: string, file: string): { exe: string; args: string[] } | undefined {
  const expanded = command.replace(/%([A-Za-z_][A-Za-z0-9_()]*)%/g, (m, name: string) => process.env[name] ?? m);
  const [exe, ...rest] = splitCommand(expanded);
  if (!exe || !/\.exe$/i.test(exe)) return undefined;
  let used = false;
  const args = rest
    .filter((a) => a.toLowerCase() !== '/dde')
    .map((a) => {
      if (/^%[1lLvV]$/.test(a)) {
        used = true;
        return file;
      }
      return a;
    })
    .filter((a) => !/^%\*$/.test(a));
  if (!used) args.push(file);
  return { exe, args };
}

async function appFromProgId(progId: string, file: string): Promise<App | undefined> {
  const command = await regValue(`HKCR\\${progId}\\shell\\open\\command`);
  const launch = command && buildLaunch(command, file);
  if (!launch) return undefined;
  const friendly =
    (await regValue(`HKCR\\${progId}\\Application`, 'ApplicationName')) ??
    (await regValue(`HKCR\\${progId}\\shell\\open`, 'FriendlyAppName'));
  return { label: friendly && !friendly.startsWith('@') ? friendly : path.basename(launch.exe, '.exe'), ...launch };
}

async function appFromExeName(exeName: string, file: string): Promise<App | undefined> {
  const key = `HKCR\\Applications\\${exeName}`;
  const command = await regValue(`${key}\\shell\\open\\command`);
  let launch = command ? buildLaunch(command, file) : undefined;
  if (!launch) {
    // No open command registered (e.g. Chrome): find the program in "App Paths".
    for (const root of ['HKCU', 'HKLM']) {
      const exe = await regValue(`${root}\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exeName}`);
      if (exe) {
        launch = { exe: exe.replace(/^"|"$/g, ''), args: [file] };
        break;
      }
    }
  }
  if (!launch) {
    // Not in App Paths either (e.g. Postman): look in the installed programs list.
    const exe = (await installedExes()).get(exeName.toLowerCase());
    if (exe) launch = { exe, args: [file] };
  }
  if (!launch) return undefined;
  const friendly = await regValue(key, 'FriendlyAppName');
  return { label: friendly && !friendly.startsWith('@') ? friendly : path.basename(exeName, '.exe'), ...launch };
}

/**
 * exe name → full path for installed programs, from the Uninstall entries'
 * InstallLocation and DisplayIcon (per-user installs like Postman land here).
 */
let installedCache: { at: number; map: Promise<Map<string, string>> } | undefined;
function installedExes(): Promise<Map<string, string>> {
  // Several candidates ask at once: scan the registry once per minute at most.
  if (!installedCache || Date.now() - installedCache.at > 60_000) installedCache = { at: Date.now(), map: scanInstalled() };
  return installedCache.map;
}

async function scanInstalled(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const roots = ['HKCU', 'HKLM', 'HKLM\\Software\\WOW6432Node'].map((r) =>
    r.includes('\\') ? `${r}\\Microsoft\\Windows\\CurrentVersion\\Uninstall` : `${r}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall`,
  );
  for (const root of roots) {
    const out = await reg(['query', root, '/s']);
    if (!out) continue;
    for (const line of out.split(/\r?\n/)) {
      const m = /^ {4}(InstallLocation|DisplayIcon) {4}REG_\w+ {4}(.+)$/.exec(line);
      if (!m) continue;
      const value = m[2].trim().replace(/,\s*-?\d+$/, '').replace(/^"|"$/g, '');
      if (m[1] === 'DisplayIcon' && /\.exe$/i.test(value)) {
        map.set(path.basename(value).toLowerCase(), value);
      } else if (m[1] === 'InstallLocation' && value) {
        // Only the exe named after the folder is cheap to guess (Postman\Postman.exe).
        const guess = path.join(value, path.basename(value) + '.exe');
        if (!map.has(path.basename(guess).toLowerCase()) && fs.existsSync(guess)) map.set(path.basename(guess).toLowerCase(), guess);
      }
    }
  }
  return map;
}

/** Apps Windows offers in "Open with" for this extension, one per program. */
async function candidateApps(ext: string, file: string): Promise<App[]> {
  const progIds = new Set<string>();
  for (const key of [`HKCR\\${ext}\\OpenWithProgids`, `${FILE_EXTS}\\${ext}\\OpenWithProgids`]) {
    for (const v of await regValues(key)) if (v.name !== '(Default)') progIds.add(v.name);
  }
  const exeNames = new Set<string>();
  for (const key of [`HKCR\\${ext}\\OpenWithList`, `${FILE_EXTS}\\${ext}\\OpenWithList`]) {
    for (const v of await regValues(key)) {
      const name = v.name.toLowerCase().endsWith('.exe') ? v.name : v.data;
      if (name.toLowerCase().endsWith('.exe')) exeNames.add(name);
    }
  }
  const found = await Promise.all([
    ...[...progIds].map((p) => appFromProgId(p, file)),
    ...[...exeNames].map((e) => appFromExeName(e, file)),
  ]);
  const self = process.execPath.toLowerCase();
  const seen = new Set<string>();
  const apps: App[] = [];
  for (const app of found) {
    if (!app) continue;
    const id = app.exe.toLowerCase();
    // Skip duplicates, missing programs and this editor itself (it would just open the same view).
    if (seen.has(id) || id === self || !fs.existsSync(app.exe)) continue;
    seen.add(id);
    apps.push(app);
  }
  return apps;
}

/**
 * The extension host runs with ELECTRON_RUN_AS_NODE=1 and VS Code IPC variables.
 * Passed on, they make Electron apps (Postman, VS Code, ...) start as plain Node
 * or talk to this editor, and exit without a window.
 */
function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(ELECTRON_|VSCODE_)/i.test(k)) env[k] = v;
  }
  return env;
}

function launch(exe: string, args: string[]) {
  // Arguments are passed directly (no shell), so file names cannot inject commands.
  const child = spawn(exe, args, { detached: true, stdio: 'ignore', env: cleanEnv(), cwd: path.dirname(exe) });
  child.on('error', (e) => vscode.window.showErrorMessage(t('openFailedApp', e.message)));
  child.unref();
}

/** Lets the user pick one of the registered apps; falls back to File Explorer. */
async function pickAndOpen(file: string, ext: string) {
  type Item = vscode.QuickPickItem & { app?: App; reveal?: boolean };
  const revealItem: Item = { label: `$(folder-opened) ${t('showInExplorerOption')}`, reveal: true };
  // Open the picker at once; finding the apps can take a few seconds.
  const qp = vscode.window.createQuickPick<Item>();
  qp.title = t('openWithTitle', path.basename(file));
  qp.placeholder = t('openWithPlaceholder', ext);
  qp.busy = true;
  qp.items = [revealItem];
  qp.show();
  const chosen = new Promise<Item | undefined>((resolve) => {
    qp.onDidAccept(() => resolve(qp.selectedItems[0]));
    qp.onDidHide(() => resolve(undefined));
  });
  void candidateApps(ext, file).then((apps) => {
    const last = memento?.get<Record<string, string>>(LAST_KEY)?.[ext];
    apps.sort((a, b) => Number(b.exe.toLowerCase() === last) - Number(a.exe.toLowerCase() === last));
    qp.items = [
      ...apps.map((app): Item => ({ label: app.label, description: app.exe, app })),
      { label: '', kind: vscode.QuickPickItemKind.Separator },
      revealItem,
    ];
    if (!apps.length) qp.placeholder = t('openWithNone', ext);
    qp.busy = false;
  });
  const pick = await chosen;
  qp.dispose();
  if (!pick) return;
  if (pick.reveal) {
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(file));
    return;
  }
  if (!pick.app) return;
  launch(pick.app.exe, pick.app.args);
  const saved = { ...(memento?.get<Record<string, string>>(LAST_KEY) ?? {}), [ext]: pick.app.exe.toLowerCase() };
  await memento?.update(LAST_KEY, saved);
}

/** Opens a local file in the OS default app (Word, Excel, Acrobat, ...). */
export async function openInDefaultApp(uri: vscode.Uri) {
  if (uri.scheme !== 'file') {
    await vscode.env.openExternal(uri);
    return;
  }
  const file = uri.fsPath;
  if (process.platform === 'win32') {
    const ext = path.extname(file).toLowerCase();
    if (await hasDefaultApp(ext)) launch('explorer.exe', [file]);
    else await pickAndOpen(file, ext);
    return;
  }
  launch(process.platform === 'darwin' ? 'open' : 'xdg-open', [file]);
}
