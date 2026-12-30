// Export the whole vault as a folder of Markdown files plus attachments.
//
//   <Vault> export <date>/
//     README.md                index
//     cards/<Title>.md         one note per card (front matter: tags, properties, dates, source)
//     journal/<YYYY-MM-DD>.md
//     whiteboards/<Name>.md    the cards on each board, as [[links]]
//     assets/<file>            images, PDFs, media referenced by notes
import type { Card, VaultInfo } from '../tesellia';
import { docToMarkdown, fileSafe, frontMatter, type MdContext } from './markdown';
import { parseValue, rememberTitles, valueText } from '../props/PropertyField';
import { parseWebMeta } from '../web/webCards';
import { parseSubtitles } from '../media/transcript';
import { formatTime } from '../media/MediaPlayer';

type Entry = { path: string; text: string } | { path: string; fileId: string };

export interface ExportResult {
  folder: string;
  cards: number;
  journal: number;
  boards: number;
  assets: number;
}

const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Unique, file-safe names (case-insensitive), e.g. "Note", "Note (2)". */
function namer() {
  const used = new Set<string>();
  return (title: string) => {
    const base = fileSafe(title);
    let name = base;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} (${i})`;
    used.add(name.toLowerCase());
    return name;
  };
}

export async function exportVault(vault: VaultInfo, dir: string, onProgress?: (msg: string) => void): Promise<ExportResult> {
  const t = window.tesellia;
  const entries: Entry[] = [];
  const assets = new Map<string, string>(); // fileId → assets/<name>
  const assetName = namer();
  const asset = (fileId: string, name?: string) => {
    let p = assets.get(fileId);
    if (!p) {
      p = `assets/${assetName(`${fileId.slice(0, 8)}-${name || 'file'}`)}`;
      assets.set(fileId, p);
      entries.push({ path: p, fileId });
    }
    return p;
  };

  onProgress?.('reading cards…');
  const summaries = await t.cards.list({ limit: 10000 });
  const cards: Card[] = [];
  for (const s of summaries) {
    const c = await t.cards.get(s.id);
    if (c) cards.push(c);
  }
  const cardName = namer();
  const fileOf = new Map(cards.map((c) => [c.id, cardName(c.title || 'Untitled')]));
  const ctx = (fromDir: string): MdContext => ({
    asset: (id, name) => `${fromDir}${asset(id, name)}`,
    cardTitle: (id) => fileOf.get(id),
  });

  onProgress?.(`writing ${cards.length} cards…`);
  for (const c of cards) {
    const props: Record<string, string> = {};
    for (const group of await t.props.forCard(c.id)) {
      for (const p of group.properties) {
        const raw = group.values.find((v) => v.propertyId === p.id)?.value;
        rememberTitles(group.related);
        const v = parseValue(raw);
        const text =
          p.kind === 'relation' && Array.isArray(v)
            ? (v as string[]).map((id) => fileOf.get(id)).filter(Boolean).map((t) => `[[${t}]]`).join(', ')
            : valueText(p, v);
        if (text) props[p.name] = text;
      }
    }
    const meta = parseWebMeta(c.webMeta);
    const source = c.fileId ? `../${asset(c.fileId, c.fileName ?? undefined)}` : undefined;
    let body = docToMarkdown(c.content, c.plainText, ctx('../'));
    if (c.kind === 'pdf' && c.fileId) {
      const hls = await t.highlights.list(c.id);
      const quotes = hls
        .filter((h) => h.kind === 'text' || h.text)
        .map((h) => `> ${h.text.replace(/\n+/g, ' ')}\n> — p. ${h.page}${h.note ? `\n\n${h.note}` : ''}`);
      body = [`[Open the PDF](${encodeURI(source!)})`, body, quotes.length ? `## Highlights\n\n${quotes.join('\n\n')}` : ''].filter(Boolean).join('\n\n');
    } else if (source) {
      body = [`[${c.fileName ?? 'File'}](${encodeURI(source)})`, body].filter(Boolean).join('\n\n');
    }
    if (c.url) body = [`<${c.url}>`, meta.description ? `> ${meta.description}` : '', body].filter(Boolean).join('\n\n');
    if (c.kind === 'web') {
      const quotes = (await t.highlights.list(c.id)).map((h) => `> ${h.text.replace(/\n+/g, ' ')}${h.note ? `\n\n${h.note}` : ''}`);
      if (quotes.length) body = [body, `## Highlights\n\n${quotes.join('\n\n')}`].filter(Boolean).join('\n\n');
    }
    if (c.kind === 'program') {
      const prog = await t.programs.get(c.id);
      if (prog) {
        const fence = '```';
        body = [body, `## Program (${prog.language === 'jsx' ? 'React' : 'HTML'})`, `${fence}${prog.language === 'jsx' ? 'jsx' : 'html'}\n${prog.source}\n${fence}`, prog.css ? `${fence}css\n${prog.css}\n${fence}` : ''].filter(Boolean).join('\n\n');
      }
    }
    const transcriptId = (meta as { transcriptFileId?: string }).transcriptFileId;
    if (transcriptId) {
      try {
        const cues = parseSubtitles(await t.files.readText(transcriptId));
        if (cues.length) body = [body, `## Transcript\n\n${cues.map((q) => `[${formatTime(q.start)}] ${q.text}`).join('\n\n')}`].filter(Boolean).join('\n\n');
      } catch {
        /* unreadable transcript: skip it */
      }
    }
    const fm = frontMatter({
      title: c.title || 'Untitled',
      type: c.kind,
      tags: c.tags.map((tag) => tag.name),
      url: c.url ?? undefined,
      created: date(c.createdAt),
      updated: date(c.updatedAt),
      ...props,
    });
    entries.push({ path: `cards/${fileOf.get(c.id)}.md`, text: `${fm}${body}\n` });
  }

  onProgress?.('writing the journal…');
  const days = await t.journal.dates('0001-01-01', '9999-12-31');
  for (const d of days) {
    const e = await t.journal.get(d);
    if (e) entries.push({ path: `journal/${d}.md`, text: `# ${d}\n\n${docToMarkdown(e.content, e.plainText, ctx('../'))}\n` });
  }

  onProgress?.('writing whiteboards…');
  const boards = await t.boards.list();
  const boardName = namer();
  for (const b of boards) {
    const data = await t.boards.get(b.id);
    const lines: string[] = [];
    for (const el of [...data.elements].sort((a, z) => a.y - z.y || a.x - z.x)) {
      if (el.kind === 'card' && el.cardId && fileOf.has(el.cardId)) lines.push(`- [[${fileOf.get(el.cardId)}]]`);
      else if (el.kind === 'section') lines.push(`\n## ${el.text || 'Section'}\n`);
      else if (el.kind === 'text' && el.text) lines.push(`- ${el.text.replace(/\n/g, ' ')}`);
      else if ((el.kind === 'image' || el.kind === 'file') && el.fileId) lines.push(`- ![${el.fileName ?? ''}](../${encodeURI(asset(el.fileId, el.fileName ?? undefined))})`);
      else if (el.kind === 'whiteboard') lines.push(`- Board: ${el.refWhiteboardName ?? 'Untitled board'}`);
      else if (el.kind === 'journal') lines.push(`- Journal: [[../journal/${el.text}|${el.text}]]`);
    }
    const links = data.connections
      .map((cn) => {
        const a = data.elements.find((e) => e.id === cn.fromId);
        const z = data.elements.find((e) => e.id === cn.toId);
        const name = (e?: typeof a) => (e?.cardId && fileOf.get(e.cardId)) || e?.text || e?.kind;
        return a && z ? `- ${name(a)} → ${name(z)}${cn.label ? ` (${cn.label})` : ''}` : '';
      })
      .filter(Boolean);
    const text = `# ${b.name || 'Untitled board'}\n\n${lines.join('\n')}\n${links.length ? `\n## Connections\n\n${links.join('\n')}\n` : ''}`;
    entries.push({ path: `whiteboards/${boardName(b.name || 'Untitled board')}.md`, text });
  }

  entries.push({
    path: 'README.md',
    text: `# ${vault.name}\n\nExported from Tesellia on ${new Date().toLocaleString()}.\n\n- ${cards.length} cards in \`cards/\`\n- ${days.length} journal entries in \`journal/\`\n- ${boards.length} whiteboards in \`whiteboards/\`\n- ${assets.size} attachments in \`assets/\`\n\nLinks between cards use \`[[Title]]\`; formulas use \`$…$\` / \`$$…$$\`.\n`,
  });

  onProgress?.(`copying ${assets.size} attachments…`);
  const folder = await t.exporter.write(dir, `${vault.name} export ${date(Date.now())}`, entries);
  return { folder, cards: cards.length, journal: days.length, boards: boards.length, assets: assets.size };
}
