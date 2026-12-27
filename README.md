<img src="images/icon.png" width="96" alt="Office Viewer icon" align="right">

# Office Viewer (Antigravity / VS Code)

Opens Word, Excel, PowerPoint, PDF — and every other file type, code included — inside the editor, instead of the
"The file is not displayed in the text editor because it is either binary…" screen.
UI in English, Español, Français and Türkçe.

| Format | View | Edit |
|---|---|---|
| `.docx` | Formatted document | **Edit** button: edit text, headings, lists. Save with **Save** or Ctrl+S. |
| `.xlsx`, `.xls`, `.csv` | Sheet tabs + grid | **Edit** button: edit cells (`=` for formulas), add rows/columns. |
| `.pdf` | Pages, zoom, fit width | **Edit ↗** opens the default PDF app. |
| `.pptx` | Slide preview (text, pictures, tables, notes) | **Edit ↗** opens PowerPoint. |
| `.vsix` | Extension package: icon, version, commands, editors, settings, README, file list | **Install extension** button (also: right-click a `.vsix` → Install Extension from This File) |

**Open in default app** opens the file in its default Windows/macOS/Linux app.

## Every other file
- **Code and text** (any language): syntax colours, line numbers, wrap toggle. **Edit in editor** opens the normal Antigravity
  editor at the same line (IntelliSense, refactoring…). Tools → export to PDF / HTML / Markdown.
- **Markdown**: rendered preview + source; export to Word / PDF / HTML.
- **Images** (png, jpg, gif, webp, svg, ico, bmp, avif…), **audio** (mp3, wav, ogg, flac…), **video** (mp4, webm…), **fonts** (ttf, otf, woff).
- **Archives**: file list, preview inside, save single files. zip / jar / apk / nupkg / whl / epub are read in the viewer;
  **rar, 7z, tar, tar.gz / .bz2 / .xz / .zst, gz, iso, cab, cpio, deb, rpm** are read with the system `tar`
  (bsdtar / libarchive — built into Windows 10+ and macOS). Single compressed files (**.gz, .bz2, .xz, .zst**) open directly.
- **Password-protected archives**: a password box appears in the viewer (kept in memory only, never saved).
  Encrypted zip works out of the box; encrypted **RAR / 7z** need [7-Zip](https://www.7-zip.org) — the viewer offers to
  install it with one click (winget) or set `officeViewer.sevenZip.path`.
- **OpenDocument** (.odt / .odp text preview, .ods in the spreadsheet viewer), **RTF** (text preview).
- **DLL / EXE**: .NET assembly name, version, target framework, platform, company, referenced assemblies, and a searchable list
  of types and methods; native files show version info and imported DLLs. **PDB**: format and the source files it was built from.
- **C# code of .NET DLL / EXE**: click a type's **C#** button or a method name (or **C# (whole DLL)**) to decompile it with
  [ILSpy](https://github.com/icsharpcode/ILSpy)'s `ilspycmd`; the code opens read-only beside the viewer, at that method.
  If `ilspycmd` is missing, the extension offers to install it (`dotnet tool install --global ilspycmd`, needs the .NET SDK).
- **Anything else** (db, iso…): file type from its signature + hex view. Huge files: only the beginning is read.

**Open all files here** (⚙ menu, on by default): files that open in the text editor switch to Office Viewer.
Diff views, unsaved tabs, debugging, and files you chose to edit ("Edit in editor", "Reopen Editor With…") stay in the text editor.
Right-click any file → **Open in Office Viewer** / **Edit in Text Editor**.

**Windows File Explorer**: ⚙ menu → **Add to File Explorer menu** (or the command *Add "Open with …" to the Windows File Explorer Menu*)
adds "Open with Antigravity IDE" (or VS Code / Cursor — whichever editor runs the extension) to the right-click menu of folders,
folder background, drives and files. Current user only, no admin rights; the matching *Remove* command takes it out again.

## Language
English (default), Español, Français, Türkçe — ⚙ menu → Language, or the `officeViewer.language` setting.
Open viewers reload in the new language (files with unsaved edits switch when reopened).
Command and setting names in Antigravity's own menus follow the editor display language (`package.nls.*.json`).

## Files changed by other programs
- An open file that changes on disk is shown again by itself; scroll position, sheet, zoom and edit mode are kept.
- With unsaved edits a bar asks: **Load from disk** or **Keep mine**. Saving never overwrites a newer version without asking.
- Unsaved edits survive a crash: they come back when the file is opened again.

## Features
- **Breadcrumb** in the toolbar: click a part to show it in File Explorer; right-click for **Reveal in File Explorer** / **Copy Path**.
- **Search**: Ctrl+F in every format (PDF too, via a text layer). Own find bar: highlights every match, Enter / Shift+Enter or F3 to step, Turkish-aware and accent-free ("kisa ozet" finds "Kısa Özet").
- **Reveal Path in File Explorer**: right-click a file or folder path written in a document (or select it first, e.g. one with spaces) → **Reveal Path in File Explorer**. Also on selected text in the editor and in the Claude Code chat (select the path, right-click → **Reveal Path in File Explorer**). **Ctrl+Alt+Shift+R** reveals a path from the clipboard. Relative paths resolve against the workspace.
- **New Meeting Note**: right-click a folder in the Explorer → creates today's note (e.g. `22.10.2026.docx`) from a template and opens it in edit mode.
- **Tools ▾** (top-right):
  - *Export*: docx → PDF / Markdown / HTML / TXT; xlsx → CSV / PDF / HTML; xls → XLSX; csv → XLSX / PDF / HTML; pptx → Markdown / TXT.
    PDF is printed with the installed Microsoft Edge or Chrome (headless, offline). Also in the Explorer: right-click a file → **Convert…** (Markdown → Word too).
  - *Compare with version*: diff against the `.bak` backup, the last Git commit or another file (text, in the built-in diff view).
  - *Outline* (Word): heading outline; word / character count in the bottom bar.
  - *Search notes*: full-text search in all Word / Excel / CSV / PowerPoint files (Turkish-aware: "ozet" finds "Özet"); opens the file at the match.
  - *Action list*: collects every table with a "Task" column (Owner / Due / Status optional; also Görev, Tarea, Tâche…) from the notes; filter, sort, export to Excel.
- **Word editing**: highlight, ☐ to-do boxes (click to tick), links, insert table, add / remove rows and columns.
- **Copy Claude Code questions**: Claude Code's question dialog text can't be selected. When Claude asks, a notification with a **Copy** button appears (setting `officeViewer.claudeQuestionPopup`); or run **Copy Claude Question** (Ctrl+Alt+Shift+C) to copy the latest question and its options.
- **Copy for WhatsApp**: select text in the Claude Code chat, right-click → **Copy for WhatsApp**. Bold stays bold in WhatsApp and no `**` or backticks are left over. For a whole answer: press the copy button under it, then **Ctrl+Alt+Shift+W**. (Selected text gets its bold back from the chat files Claude Code keeps on this computer; nothing is sent anywhere.)
  - *Without the extra step* (Windows): turn on `officeViewer.whatsappAutoConvert`. Copy as usual; the text is converted when you switch to WhatsApp or WhatsApp Web and gets its own form back when you leave. Code and text from elsewhere are not changed.
- **Excel / CSV**: click a column letter to sort, filter box, fixed header row (view only, the file is not reordered).
- **⚙ menu** (top-right):
  - *Auto save* — "use the editor setting", or any mix of: after typing stops, on tab/panel change, on leaving the window.
    Separate from the global `files.autoSave` (stored as a `[office-document]` language override).
  - *Appearance* — light / dark / theme page, full width, font size.
  - *Opening and backup* — open in edit mode, `.bak` backup on first save (Word and Excel).
  - *Language* — English, Español, Français, Türkçe.
  - **Save / Cancel** — changes are only written when you press Save.
  - **Open settings in Antigravity** — all settings (`officeViewer.*`) in the Settings editor.

## Limits
- `.docx` saving converts the page back to Word. Text, headings, bold/italic, lists and tables are kept;
  headers/footers, comments and custom styles can be lost. The first save keeps the original as `<name>.docx.bak` (can be turned off).
- `.xlsx` saving writes only the edited cells: fonts, colours, column widths, charts and conditional formats stay.
  Array formulas and table header / total rows are locked. Excel recalculates formulas when it opens the file.
- `.ods` saving keeps values and formulas; formatting can be lost. **`.xls` saving also turns formulas into their last values**
  (convert to `.xlsx` first: Tools → Export). The first save keeps the original as `<name>.bak`.
- `.csv` saving leaves untouched cells, separators and line endings as they are; Windows-1254 files become UTF-8.
- `.pptx` preview does not draw themes, charts, SmartArt or animations.

## Install in Antigravity
1. `npm install`
2. `npm run package` → creates `office-viewer-antigravity-<version>.vsix`
3. Antigravity → Extensions panel → `...` menu → **Install from VSIX…** → pick the file.
4. Reload the window. Open any `.docx` file.

To go back to the text editor for a file: right-click the tab → **Reopen Editor With…** → **Text Editor**.

## Develop
Requires Node.js 20+.
- `npm install`, then `npm run watch` and press F5 in VS Code ("Run Extension").
- `npm test` — unit tests; `npm run typecheck` — TypeScript check; `npm run package` — checks, builds and creates the `.vsix`.
- Every push runs the tests and the packaging on Windows and Linux (`.github/workflows/ci.yml`).
- Sample files are in `samples/`.

```
src/                extension host (Node)
  providers/        custom editor provider (open / save / backup) and docx writer
  convert/          export: PDF (headless Edge/Chrome), Markdown, HTML, CSV, …
  notes/            search notes, action list
  openAll.ts        "Open all files here"
  compare.ts        compare with .bak / Git HEAD / another file
webview/            browser side, one bundle per viewer
  common/           toolbar, ⚙ and Tools menus, styles, HTML sanitizer
  docx/ sheet/ pdf/ pptx/ vsix/ file/ actions/
shared/             code used by both sides: translations (i18n.ts), syntax highlighting, lossless xlsx / csv saving
test/               unit tests (`node --test`)
package.nls*.json   command / setting names for the editor's own menus
```
