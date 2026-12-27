// Save / reload decisions for an open document. No vscode import, so it can be unit tested.

/** Identifies a version of a file on disk. */
export interface Stamp {
  mtime: number;
  size: number;
}

export const sameStamp = (a: Stamp | undefined, b: Stamp | undefined) => !!a && !!b && a.mtime === b.mtime && a.size === b.size;

export class DocState {
  /** Unsaved edits exist. */
  dirty = false;
  /** Version on disk that the open content is based on (or that the user chose to overwrite). */
  stamp: Stamp | undefined;
  /** Number of the newest edit reported by the webview. */
  private lastEdit = 0;

  /** The webview reports edit number `seq`. */
  edited(seq: number) {
    this.lastEdit = Math.max(this.lastEdit, seq);
    this.dirty = true;
  }

  /** The page was (re)loaded: it counts its edits from zero again. */
  pageLoaded() {
    this.lastEdit = 0;
  }

  /** Fresh content was read from disk. */
  loaded(stamp: Stamp | undefined) {
    this.stamp = stamp;
    this.dirty = false;
  }

  /**
   * Content holding every edit up to `seq` was written. Returns true when newer
   * edits arrived meanwhile, so the document still has unsaved changes.
   */
  saved(seq: number, stamp: Stamp | undefined): boolean {
    this.stamp = stamp;
    this.dirty = this.lastEdit > seq;
    return this.dirty;
  }

  /** Someone else changed the file since we read or wrote it. */
  changedOnDisk(disk: Stamp | undefined): boolean {
    return !!disk && !!this.stamp && !sameStamp(disk, this.stamp);
  }

  /** What to do when the file on disk is now `disk`. */
  onDiskChange(disk: Stamp | undefined): 'nothing' | 'reload' | 'ask' {
    if (!this.changedOnDisk(disk)) return 'nothing';
    return this.dirty ? 'ask' : 'reload';
  }
}
