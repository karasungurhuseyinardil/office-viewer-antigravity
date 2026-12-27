import * as vscode from 'vscode';
import { forWhatsApp } from '../shared/whatsapp';
import { recentReplies } from './claudeQuestion';
import { t } from './lang';
import { copyWebviewSelection } from './revealPath';

/**
 * "Copy for WhatsApp": the text selected in the Claude Code chat (right-click), or the clipboard
 * (shortcut, or nothing selected), with Markdown turned into WhatsApp formatting.
 */
export async function copyForWhatsApp(arg?: unknown): Promise<void> {
  const inWebview = typeof (arg as { webview?: unknown } | undefined)?.webview === 'string';
  const text = inWebview ? await copyWebviewSelection() : await vscode.env.clipboard.readText();
  if (!text.trim()) {
    vscode.window.showWarningMessage(t('whatsappNothing'));
    return;
  }
  await vscode.env.clipboard.writeText(forWhatsApp(text, await recentReplies()));
  vscode.window.setStatusBarMessage(t('whatsappCopied'), 4000);
}
