import { type ChildProcess, spawn } from 'child_process';
import { createHash } from 'crypto';
import * as net from 'net';
import * as os from 'os';
import * as vscode from 'vscode';
import { chatToWhatsApp } from '../shared/whatsapp';
import { recentReplies } from './claudeQuestion';

// Setting "officeViewer.whatsappAutoConvert" (Windows): text copied from the Claude Code chat gets
// WhatsApp formatting when WhatsApp comes to the front, and its own form back when WhatsApp is left,
// so pasting anywhere else is not affected.
//
// The editor does not report leaving the window while the chat has the focus, so a small helper
// watches the front window. All editor windows share one helper over a named pipe.

/** Longer texts are not chat answers. */
const MAX_TEXT = 200_000;

/**
 * Writes 1 when WhatsApp (app, or WhatsApp Web as the open browser tab) comes to the front, 0 when
 * it is left. Only that answer leaves the script. Ends when the editor process `parent` is gone.
 */
const frontWindowScript = (parent: number) => `
$ErrorActionPreference = 'Stop'
Add-Type -Namespace OfficeViewer -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint p); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr h, System.Text.StringBuilder s, int n);'
$editor = [Diagnostics.Process]::GetProcessById(${parent})
$last = '0'; $window = [IntPtr]::Zero; $name = ''; $title = New-Object System.Text.StringBuilder 256
while (-not $editor.HasExited) {
  $now = '0'
  try {
    $h = [OfficeViewer.Win]::GetForegroundWindow()
    if ($h -ne $window) {
      [uint32]$id = 0
      [void][OfficeViewer.Win]::GetWindowThreadProcessId($h, [ref]$id)
      $process = [Diagnostics.Process]::GetProcessById($id); $name = $process.ProcessName; $process.Dispose()
      $window = $h
    }
    if ($name -match '^WhatsApp') { $now = '1' }
    elseif ($name -match '^(chrome|msedge|firefox|brave|opera|vivaldi|ApplicationFrameHost)$') {
      [void][OfficeViewer.Win]::GetWindowText($h, $title, 256)
      if ($title.ToString() -match '^(\\(\\d+\\+?\\) )?WhatsApp( Web| Business)?( \\W .*)?$') { $now = '1' }
    }
  } catch { $window = [IntPtr]::Zero }
  if ($now -ne $last) { [Console]::Out.WriteLine($now); $last = $now }
  Start-Sleep -Milliseconds 100
}`;

const PIPE = `\\\\.\\pipe\\office-viewer-whatsapp-${createHash('sha256').update(os.homedir()).digest('hex').slice(0, 16)}`;

/** Calls `onChange` when WhatsApp comes to the front or is left. */
function watchWhatsApp(onChange: (inFront: boolean) => void): vscode.Disposable {
  let closed = false;
  let failures = 0;
  let helper: ChildProcess | undefined;
  let server: net.Server | undefined;
  let client: net.Socket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const others = new Set<net.Socket>();

  const report = (data: Buffer) => onChange(data.toString().trim().endsWith('1'));
  const again = (ms: number) => {
    clearTimeout(retry);
    if (!closed) retry = setTimeout(join, ms);
  };

  /** This window runs the helper and passes its answers on to the other windows. */
  const runHelper = () => {
    const started = Date.now();
    helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', frontWindowScript(process.pid)], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    helper.stdout!.on('data', (data: Buffer) => {
      report(data);
      for (const other of others) other.write(data);
    });
    helper.on('error', (e) => console.error('Office Viewer: WhatsApp helper', e));
    helper.on('close', () => {
      if (closed) return;
      failures = Date.now() - started > 60_000 ? 1 : failures + 1;
      if (failures < 4) retry = setTimeout(runHelper, 5000 * failures);
      else console.error('Office Viewer: the WhatsApp helper does not start on this computer');
    });
  };

  /** Uses the helper of another window; without one, starts it here. */
  const join = () => {
    const socket = net.connect(PIPE);
    client = socket;
    socket.on('data', report);
    socket.on('error', () => undefined); // "close" follows
    let connected = false;
    socket.on('connect', () => (connected = true));
    socket.on('close', () => {
      if (closed) return;
      if (connected) return again(Math.random() * 500); // that window was closed: one of us takes over
      const own = net.createServer((other) => {
        others.add(other);
        other.on('error', () => undefined);
        other.on('close', () => others.delete(other));
      });
      own.on('error', () => again(500 + Math.random() * 500)); // another window was faster
      own.listen(PIPE, () => {
        if (closed) return void own.close();
        server = own;
        runHelper();
      });
    });
  };

  join();
  return {
    dispose: () => {
      closed = true;
      clearTimeout(retry);
      helper?.kill();
      client?.destroy();
      for (const other of others) other.destroy();
      server?.close();
    },
  };
}

export function registerWhatsAppAuto(context: vscode.ExtensionContext): void {
  if (process.platform !== 'win32') return;
  let watching: vscode.Disposable | undefined;
  /** Text that is on the clipboard in its WhatsApp form now. */
  let swapped: { original: string; converted: string } | undefined;
  /** Clipboard steps run one after the other. */
  let queue = Promise.resolve();

  const same = (a: string, b: string) => a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
  const onChange = async (inFront: boolean) => {
    const text = await vscode.env.clipboard.readText();
    if (!inFront) {
      // Unless something else was copied in WhatsApp.
      if (swapped && same(text, swapped.converted)) await vscode.env.clipboard.writeText(swapped.original);
      swapped = undefined;
      return;
    }
    if (!text.trim() || text.length > MAX_TEXT) return;
    const converted = chatToWhatsApp(text, await recentReplies());
    if (converted === undefined || same(converted, text)) return;
    await vscode.env.clipboard.writeText(converted);
    swapped = { original: text, converted };
  };

  const update = () => {
    const on = vscode.workspace.getConfiguration('officeViewer').get<boolean>('whatsappAutoConvert', false);
    if (on === !!watching) return;
    watching?.dispose();
    watching = on
      ? watchWhatsApp((inFront) => {
          queue = queue.then(() => onChange(inFront)).catch((e) => console.error('Office Viewer: WhatsApp clipboard', e));
        })
      : undefined;
    if (on) void recentReplies().catch(() => undefined); // read once now, so the first switch is quick
  };
  update();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('officeViewer.whatsappAutoConvert') && update()),
    { dispose: () => watching?.dispose() },
  );
}
