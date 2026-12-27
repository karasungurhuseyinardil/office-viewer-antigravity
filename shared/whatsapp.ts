// Turns Claude's Markdown into WhatsApp's own marks: *bold*, _italic_, ~strike~, ```code```.
import { marked, type Token, type Tokens } from 'marked';

interface Style {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
}
interface Run extends Style {
  text: string;
  /** Not visible in the chat (the address behind a link). */
  hidden?: boolean;
}
interface Line {
  /** List number, bullet or quote mark. */
  prefix: string;
  runs: Run[];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name: string) => ENTITIES[name]);

function inline(tokens: Token[] | undefined, style: Style = {}): Run[] {
  return (tokens ?? []).flatMap((token): Run[] => {
    const tok = token as Tokens.Generic;
    switch (tok.type) {
      case 'strong':
        return inline(tok.tokens, { ...style, bold: true });
      case 'em':
        return inline(tok.tokens, { ...style, italic: true });
      case 'del':
        return inline(tok.tokens, { ...style, strike: true });
      case 'br':
        return [{ ...style, text: '\n' }];
      case 'codespan':
        return [{ ...style, text: tok.text }];
      case 'checkbox':
        return [{ text: tok.checked ? '☑ ' : '☐ ' }];
      case 'link': {
        const runs = inline(tok.tokens, style);
        const shown = runs.map((r) => r.text).join('');
        const web = /^https?:/i.test(tok.href) && !tok.href.includes(shown);
        // Links to files on this computer mean nothing to the reader.
        if (/^https?:/i.test(tok.href) && !web) return [{ ...style, text: tok.href }];
        return web ? [...runs, { text: ` (${tok.href})`, hidden: true }] : runs;
      }
      case 'html':
        return [{ ...style, text: /^<br\s*\/?>$/i.test(tok.raw.trim()) ? '\n' : tok.raw }];
      default:
        if (tok.tokens?.length) return inline(tok.tokens, style);
        // A single line break inside a paragraph is only a space.
        // "**Note: **text" is not valid Markdown, but it was meant as bold: odd parts are inside the marks.
        return decode(tok.text ?? tok.raw)
          .replace(/\s*\n\s*/g, ' ')
          .split(/\*\*([^*]+)\*\*/)
          .map((text, i) => ({ ...style, ...(i % 2 ? { bold: true } : {}), text }))
          .filter((r) => r.text);
    }
  });
}

/** Splits at line breaks: WhatsApp marks work within one line only. */
function toLines(runs: Run[], prefix = ''): Line[] {
  const lines: Line[] = [{ prefix, runs: [] }];
  for (const run of runs) {
    run.text.split('\n').forEach((text, i) => {
      if (i) lines.push({ prefix: '', runs: [] });
      if (text) lines[lines.length - 1].runs.push({ ...run, text });
    });
  }
  return lines;
}

const BLANK: Line = { prefix: '', runs: [] };

/** One group of lines per block; groups are separated by an empty line. `fences`: mark code blocks with ```. */
function blocks(tokens: Token[], fences: boolean): Line[][] {
  const out: Line[][] = [];
  for (const token of tokens) {
    const tok = token as Tokens.Generic;
    switch (tok.type) {
      case 'space':
      case 'hr':
      case 'def':
        break;
      case 'heading':
        out.push(toLines(inline(tok.tokens, { bold: true })));
        break;
      case 'code': {
        const lines = (tok.text as string).split('\n').map((text): Line => ({ prefix: '', runs: text ? [{ text }] : [] }));
        const fence: Line = { prefix: '```', runs: [] };
        out.push(fences ? [fence, ...lines, fence] : lines);
        break;
      }
      case 'blockquote':
        out.push(join(blocks(tok.tokens ?? [], false)).map((l) => ({ ...l, prefix: '> ' + l.prefix })));
        break;
      case 'list': {
        const items = (tok as Tokens.List).items.map((item, i) => {
          const mark = tok.ordered ? `${Number(tok.start || 1) + i}. ` : '- ';
          const [first = [], ...rest] = blocks(mergeCheckbox(item.tokens), fences);
          const [head = BLANK, ...more] = first;
          const inner = [...more, ...rest.flat()].map((l) => ({ ...l, prefix: l.prefix === '```' ? l.prefix : '   ' + l.prefix }));
          return [{ ...head, prefix: mark + head.prefix }, ...inner];
        });
        out.push(tok.loose ? join(items) : items.flat());
        break;
      }
      case 'table': {
        const { header, rows } = tok as Tokens.Table;
        const row = (cells: Tokens.TableCell[], bold: boolean): Line => ({
          prefix: '',
          runs: cells.flatMap((c, i): Run[] => [
            ...(i ? [{ text: ' | ', hidden: true }] : []),
            ...inline(c.tokens, bold ? { bold } : {}).map((r) => ({ ...r, text: r.text.replace(/\n/g, ' ') })),
          ]),
        });
        out.push([row(header, true), ...rows.map((r) => row(r, false))]);
        break;
      }
      default:
        out.push(toLines(tok.tokens ? inline(tok.tokens) : inline([token])));
    }
  }
  return out;
}

/** "- [x] text": the box belongs to the text after it. */
function mergeCheckbox(tokens: Token[]): Token[] {
  const [box, next, ...rest] = tokens as Tokens.Generic[];
  if (box?.type !== 'checkbox' || !next) return tokens;
  if (next.type !== 'text' && next.type !== 'paragraph') return tokens;
  return [{ ...next, tokens: [box, ...(next.tokens ?? [])] }, ...rest] as Token[];
}

const join = (groups: Line[][]): Line[] => groups.flatMap((g, i) => (i ? [BLANK, ...g] : g));

const WORD = /[\p{L}\p{N}]/u;
const MARKS: [keyof Style, string][] = [['strike', '~'], ['italic', '_'], ['bold', '*']];

function renderLine({ prefix, runs }: Line): string {
  const merged: Run[] = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (last && !last.bold === !run.bold && !last.italic === !run.italic && !last.strike === !run.strike) last.text += run.text;
    else merged.push({ ...run });
  }
  const text = merged.map((run, i) => {
    const [, before, body, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(run.text)!;
    if (!body) return run.text;
    // WhatsApp shows the mark itself when it touches a letter outside ("*kalın*lık").
    const touches =
      (!before && WORD.test([...(merged[i - 1]?.text ?? '')].pop() ?? '')) || (!after && WORD.test([...(merged[i + 1]?.text ?? '')][0] ?? ''));
    let marked = body;
    if (!touches) for (const [style, mark] of MARKS) if (run[style] && !body.includes(mark)) marked = mark + marked + mark;
    return before + marked + after;
  });
  return (prefix + text.join('')).trimEnd();
}

const parse = (markdown: string, fences: boolean) => join(blocks(marked.lexer(markdown, { gfm: true }), fences));

export const markdownToWhatsApp = (markdown: string): string => parse(markdown, true).map(renderLine).join('\n').trim();

const compact = (s: string) => s.replace(/\s/g, '');

/** The part of `line` that shows `wanted` (without spaces), with its formatting. */
function cut(line: Line, wanted: string): Line | undefined {
  const start = compact(line.runs.map((r) => (r.hidden ? '' : r.text)).join('')).indexOf(wanted);
  if (start < 0) return undefined;
  const end = start + wanted.length;
  let pos = 0;
  const runs: Run[] = [];
  for (const run of line.runs) {
    if (run.hidden) {
      if (pos > start && pos <= end) runs.push(run);
      continue;
    }
    let text = '';
    for (const ch of run.text) {
      const space = /\s/.test(ch);
      if (space ? pos > start && pos < end : pos >= start && pos < end) text += ch;
      if (!space) pos += ch.length;
    }
    if (text) runs.push({ ...run, text });
  }
  return { prefix: start === 0 ? line.prefix : '', runs };
}

/** Selected text has lost its formatting: finds the lines in `reply` and takes it from there. */
function restore(selected: string, reply: string): { text: string; found: number } {
  const lines = parse(reply, false)
    .map((line, i, all) => ({ line, gap: i > 0 && !all[i - 1].runs.length }))
    .filter(({ line }) => line.runs.length)
    .map(({ line, gap }) => ({ line, gap, key: compact(line.runs.map((r) => (r.hidden ? '' : r.text)).join('')) }));
  let found = 0;
  let from = 0; // selected lines come in the order of the reply
  const single = !selected.includes('\n'); // one selected line needs no list number
  const out: string[] = [];
  for (const row of selected.split('\n')) {
    const wanted = compact(row);
    if (!wanted) {
      out.push('');
      continue;
    }
    const search = (test: (key: string) => boolean) => {
      const i = lines.findIndex((l, n) => n >= from && test(l.key));
      return i >= 0 ? i : lines.findIndex((l) => test(l.key));
    };
    let i = search((key) => key === wanted);
    if (i < 0) i = search((key) => key.includes(wanted));
    const part = i < 0 ? undefined : cut(lines[i].line, wanted);
    if (!part) {
      out.push(row.trimEnd());
      continue;
    }
    found += wanted.length;
    // The browser leaves out the empty line after a list.
    if (i === from && lines[i].gap && out.length && out[out.length - 1]) out.push('');
    from = i + 1;
    out.push(renderLine(single ? { ...part, prefix: '' } : part));
  }
  return { text: out.join('\n').trim(), found };
}

const MARKDOWN = /\*\*\S|__\S|`|~~\S|^#{1,6} |\]\(|^\s*\|.*\|\s*$/m;

/** Text of the code blocks and `code` words in `reply`. */
function codeIn(reply: string): string[] {
  const out: string[] = [];
  marked.walkTokens(marked.lexer(reply, { gfm: true }), (tok) => {
    if (tok.type === 'code' || tok.type === 'codespan') out.push(compact(tok.text));
  });
  return out;
}

/**
 * WhatsApp form of `text` when it was copied from one of `replies` (Markdown of recent answers,
 * newest first), otherwise undefined. The "Copy response" button gives Markdown; selected text is
 * plain and gets its formatting back. Code stays as it is.
 */
export function chatToWhatsApp(text: string, replies: string[]): string | undefined {
  const clean = text.replace(/\r\n?/g, '\n').trim();
  const wanted = compact(clean);
  if (!wanted) return undefined;
  if (replies.some((r) => compact(r).includes(wanted) && codeIn(r).some((code) => code.includes(wanted)))) return undefined;
  if (MARKDOWN.test(clean)) {
    // An answer can be stored in several pieces, so it is looked up line by line.
    const sources = replies.map(compact);
    const known = clean.split('\n').map(compact).filter((line) => sources.some((r) => r.includes(line)));
    if (known.join('').length >= wanted.length * 0.8) return markdownToWhatsApp(clean);
  }
  let best = { text: clean, found: 0 };
  for (const reply of replies) {
    const hit = restore(clean, reply);
    if (hit.found > best.found) best = hit;
    if (hit.found === wanted.length) break;
  }
  return best.found >= wanted.length * 0.8 ? best.text : undefined;
}

/** For the command: text that is not from a known answer is converted too when it looks like Markdown. */
export function forWhatsApp(text: string, replies: string[]): string {
  const clean = text.replace(/\r\n?/g, '\n').trim();
  const fromChat = chatToWhatsApp(clean, replies);
  if (fromChat !== undefined) return fromChat;
  const code = replies.some((r) => codeIn(r).includes(compact(clean)));
  return !code && MARKDOWN.test(clean) ? markdownToWhatsApp(clean) : clean;
}
