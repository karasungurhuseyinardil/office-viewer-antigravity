// Crash backups of unsaved edits: file format and naming. No vscode import, so it can be unit tested.
import { createHash } from 'node:crypto';
import type { Stamp } from './docState';

const MAGIC = 'OfficeViewerBackup1 ';

/** Backup content: a header line with the version on disk the edits are based on, then the file bytes. */
export function packBackup(bytes: Uint8Array, stamp: Stamp | undefined): Uint8Array {
  return Buffer.concat([Buffer.from(MAGIC + JSON.stringify({ stamp }) + '\n'), bytes]);
}

/** Backups written by older versions have no header: those are the plain file bytes. */
export function unpackBackup(data: Uint8Array): { bytes: Uint8Array; stamp?: Stamp } {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const end = buf.indexOf('\n');
  if (end < 0 || buf.toString('latin1', 0, MAGIC.length) !== MAGIC) return { bytes: data };
  const { stamp } = JSON.parse(buf.toString('utf8', MAGIC.length, end)) as { stamp?: Stamp };
  return { bytes: data.subarray(end + 1), stamp };
}

/** One name per document and editor process: `<key>.<pid>`. */
export const backupKey = (documentId: string) => createHash('sha256').update(documentId).digest('hex').slice(0, 32);

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0); // signal 0 only asks whether the process exists
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Backups of document `key` left behind by editors that no longer run. */
export function orphanBackups(names: string[], key: string, running: (pid: number) => boolean = isRunning): string[] {
  return names.filter((name) => {
    const [, owner, pid] = /^([0-9a-f]+)\.(\d+)$/.exec(name) ?? [];
    return owner === key && Number(pid) !== process.pid && !running(Number(pid));
  });
}
