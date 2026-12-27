// The few parts of the vscode API that code under test touches.
export class Uri {
  private constructor(
    readonly scheme: string,
    readonly path: string,
  ) {}
  static file = (p: string) => new Uri('file', p.replace(/\\/g, '/').replace(/^(?=[A-Za-z]:)/, '/'));
  static joinPath = (base: Uri, ...parts: string[]) => {
    const out = base.path.split('/');
    for (const p of parts.join('/').split('/')) p === '..' ? out.pop() : out.push(p);
    return new Uri(base.scheme, out.join('/'));
  };
  get fsPath() {
    return this.path.replace(/^\/(?=[A-Za-z]:)/, '');
  }
  with = (c: { path: string }) => new Uri(this.scheme, c.path);
  toString = () => `${this.scheme}://${encodeURI(this.path)}`;
}
export const workspace = {
  getConfiguration: () => ({ get: (_key: string, fallback?: unknown) => fallback }),
  workspaceFolders: undefined,
};
export const window = {};
export const env = {};
export const commands = {};
export const ProgressLocation = { Notification: 15, Window: 10 };
export class RelativePattern {}
