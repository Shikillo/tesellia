import { useCallback, useEffect, useRef, useState } from 'react';
import type { CardSort, CardSummary, SavedView, TagRef, TagWithCount, VaultInfo } from './tesellia';
import { CardView } from './CardView';
import { Journal } from './Journal';
import { TagsView } from './TagsView';
import { TrashView } from './TrashView';
import { WhiteboardsView } from './WhiteboardsView';
import { relativeTime } from './doc';
import { fileToCard } from './files';
import { CommandPalette, type PaletteAction } from './CommandPalette';
import { TagTableView } from './props/TagTableView';
import { FilterBar, useTagPropertyFilter } from './props/TagViews';
import { BulkBar } from './library/BulkBar';
import { NewProgramDialog } from './programs/NewProgramDialog';
import { SavedViewsBar, parseViewConfig, type LibraryViewConfig } from './library/SavedViews';
import type { PropFilter } from './props/TagViews';
import { Browser, newTab, type WebTab } from './web/Browser';
import { UrlPrompt } from './web/UrlPrompt';
import { webCardFor } from './web/webCards';
import { VaultSettings } from './VaultSettings';
import { PreferencesPage } from './PreferencesPage';
import { NierMenu, type NierPick } from './NierMenu';

/** Which side panes are folded away (kept between sessions). */
interface PaneLayout {
  side: boolean;
  list: boolean;
}
const LAYOUT_KEY = 'tesellia.layout';
function readLayout(): PaneLayout {
  try {
    const l = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}');
    return { side: !!l.side, list: !!l.list };
  } catch {
    return { side: false, list: false };
  }
}

const KIND_BADGE: Record<string, string> = { pdf: 'PDF', audio: '♪', video: '▶', web: 'WWW', program: 'APP' };

type View = 'cards' | 'journal' | 'tags' | 'trash' | 'whiteboards' | 'web' | 'vault' | 'prefs';


interface Props {
  vault: VaultInfo;
  onClose(): void;
  /** Switch this window to another vault (e.g. a restored backup). */
  onVault(info: VaultInfo): void;
}

export function Workspace({ vault, onClose, onVault }: Props) {
  const [view, setView] = useState<View>('cards');
  const [hidden, setHidden] = useState<PaneLayout>(readLayout);
  const setPanes = useCallback((next: PaneLayout | ((p: PaneLayout) => PaneLayout)) => {
    setHidden((cur) => {
      const v = typeof next === 'function' ? next(cur) : next;
      try {
        localStorage.setItem(LAYOUT_KEY, JSON.stringify(v));
      } catch {
        /* not kept */
      }
      return v;
    });
  }, []);
  /** Views with a list pane next to the content (cards, journal days). */
  /** Focus mode: fold both panes away, or bring them both back. */
  const toggleFocus = useCallback(() => setPanes((p) => ({ ...p, list: !p.list })), [setPanes]);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<CardSort>('updated');
  const [kind, setKind] = useState<'' | 'note' | 'pdf' | 'media' | 'web' | 'program'>('');
  const [newProgram, setNewProgram] = useState(false);
  const [webTabs, setWebTabs] = useState<WebTab[]>(() => [newTab()]);
  const [activeTab, setActiveTab] = useState<string | null>(null);
  const [urlPrompt, setUrlPrompt] = useState(false);
  const [tagFilter, setTagFilter] = useState<TagRef | null>(null);
  const [cards, setCards] = useState<CardSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [boardStack, setBoardStack] = useState<string[]>([]);
  const [tableTag, setTableTag] = useState<string | null>(null);
  const [palette, setPalette] = useState(false);
  // The system menu (Esc / Ctrl+P); picking something retracts it.
  const [nier, setNier] = useState(false);
  const [nierSearch, setNierSearch] = useState<number | undefined>(undefined);
  // read by the window key handler (Esc while the menu is still animating out reopens it)
  const nierRef = useRef(nier);
  nierRef.current = nier;
  const [error, setError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [allTags, setAllTags] = useState<TagWithCount[]>([]);
  const [journalOpen, setJournalOpen] = useState<{ date: string; n: number } | null>(null);
  // A card made elsewhere (e.g. "→ Card" from the journal) shows up in the library.
  useEffect(() => {
    const onCreated = () => void refresh();
    window.addEventListener('tesellia:card-created', onCreated);
    return () => window.removeEventListener('tesellia:card-created', onCreated);
  });
  /** Bumped when the vault changes outside this window (the command-line tool). */
  const [dataTick, setDataTick] = useState(0);
  /** A saved view being applied: its filters/sort wait for its tag to load. */
  const pendingView = useRef<{ tagId: string; filters: PropFilter[]; propSort: string } | null>(null);
  const propFilter = useTagPropertyFilter(tagFilter?.id ?? null, `${dataTick}-${cards.length}`, pendingView);
  const [propSort, setPropSort] = useState('');
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [libNotice, setLibNotice] = useState<{ text: string; undo?: () => Promise<void> } | null>(null);
  const shownCards = (() => {
    const list = propFilter.passes ? cards.filter((c) => propFilter.passes!.has(c.id)) : cards;
    if (!propSort || query.trim() || !propFilter.properties.some((p) => p.id === propSort)) return list;
    // Sort by a property of the filtered tag; cards without a value go last.
    return [...list].sort((a, b) => {
      const ka = propFilter.sortKey(a.id, propSort);
      const kb = propFilter.sortKey(b.id, propSort);
      if (ka === undefined || kb === undefined) return ka === kb ? 0 : ka === undefined ? 1 : -1;
      return ka < kb ? -1 : ka > kb ? 1 : a.title.localeCompare(b.title);
    });
  })();
  const checkedCards = shownCards.filter((c) => checked.has(c.id));
  useEffect(() => {
    if (!libNotice) return;
    const t = setTimeout(() => setLibNotice(null), 8000);
    return () => clearTimeout(t);
  }, [libNotice]);
  useEffect(() => {
    const p = pendingView.current;
    if (p && p.tagId === tagFilter?.id) {
      setPropSort(p.propSort);
      pendingView.current = null;
    } else setPropSort('');
  }, [tagFilter]);

  // ---- saved views ----
  const [views, setViews] = useState<SavedView[]>([]);
  const [activeView, setActiveView] = useState<string | null>(null);
  const loadViews = useCallback(() => window.tesellia.views.list().then(setViews, () => {}), []);
  useEffect(() => {
    void loadViews();
  }, [loadViews, dataTick]);
  const currentConfig: LibraryViewConfig = { query, kind, sort, propSort, tagId: tagFilter?.id ?? null, filters: propFilter.filters };

  async function applyView(v: SavedView) {
    const c = parseViewConfig(v.config);
    setView('cards');
    setChecked(new Set());
    setQuery(c.query);
    setKind(c.kind);
    setSort(c.sort);
    const tag = c.tagId ? ((await window.tesellia.tags.list()).find((t) => t.id === c.tagId) ?? null) : null;
    if (tag && tag.id === tagFilter?.id) {
      propFilter.setFilters(c.filters);
      setPropSort(c.propSort);
    } else {
      pendingView.current = tag ? { tagId: tag.id, filters: c.filters, propSort: c.propSort } : null;
      setTagFilter(tag);
    }
    setActiveView(v.id);
  }

  /** Ctrl/⌘-click toggles a card in the selection, Shift-click selects a range; a plain click opens it. */
  function onRowClick(e: React.MouseEvent, id: string) {
    if (e.metaKey || e.ctrlKey) {
      setChecked((s) => {
        const next = new Set(s);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      setAnchor(id);
    } else if (e.shiftKey && anchor) {
      const ids = shownCards.map((c) => c.id);
      const [i, j] = [ids.indexOf(anchor), ids.indexOf(id)].sort((x, y) => x - y);
      if (i >= 0) setChecked((s) => new Set([...s, ...ids.slice(i, j + 1)]));
    } else {
      setChecked(new Set());
      setAnchor(id);
      setSelected(id);
    }
  }

  const refresh = useCallback(async () => {
    try {
      const q = query.trim();
      const opts = { tagId: tagFilter?.id, sort, kind: kind || undefined };
      setCards(q ? await window.tesellia.cards.search(q, opts) : await window.tesellia.cards.list(opts));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [query, sort, tagFilter, kind]);

  useEffect(() => {
    const t = setTimeout(refresh, query ? 120 : 0);
    return () => clearTimeout(t);
  }, [refresh, query, dataTick]);

  useEffect(() => {
    if (view === 'cards') window.tesellia.tags.list().then(setAllTags, () => {});
  }, [view, dataTick]);

  useEffect(
    () =>
      window.tesellia.vault.onExternalChange(() => {
        setDataTick((n) => n + 1);
        window.dispatchEvent(new Event('tesellia:data-changed'));
      }),
    [],
  );

  const newCard = useCallback(async () => {
    const card = await window.tesellia.cards.create({ title: '' });
    if (tagFilter) await window.tesellia.cards.setTags(card.id, [tagFilter.name]);
    setView('cards');
    setQuery('');
    setSelected(card.id);
    await refresh();
  }, [refresh, tagFilter]);

  useEffect(() => {
    const offs = [
      window.tesellia.menu.onNewCard(newCard),
      window.tesellia.menu.onSearch(() => {
        setNierSearch(0);
        setNier(true);
      }),
      window.tesellia.menu.onPalette(() => setPalette(true)),
      window.tesellia.web.onOpenTab((url) => openWebTab(url)),
      window.tesellia.menu.onCloseVault(onClose),
      window.tesellia.menu.onRevealVault(() => window.tesellia.vault.reveal()),
      window.tesellia.menu.onPreferences(() => setView('prefs')),
      window.tesellia.menu.onSearchText((text) => {
        setView('cards');
        setTagFilter(null);
        setQuery(text);
      }),
    ];
    // Also handle Ctrl/⌘+P in the page (handled keys don't reach the menu accelerator twice).
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        if (e.shiftKey) setPalette(true);
        else {
          setNierSearch(undefined);
          setNier((o) => !o);
        }
      }
      // Ctrl+K: the menu, straight into the notes search.
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setNierSearch(0);
        setNier(true);
      }
      // Esc brings the menu back, unless something else (a popup, a dialog, a board selection) was open when it was pressed.
      if (e.key === 'Escape' && !escTaken && !nierRef.current) {
        setNierSearch(undefined);
        setNier(true);
      }
      // Ctrl+. folds the side panes away (focus mode) and back.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === '.' || e.code === 'Period')) {
        e.preventDefault();
        toggleFocus();
      }
    };
    // Whether something else owns this Esc is decided before any handler runs (they may close themselves).
    let escTaken = false;
    const onKeyCapture = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      escTaken = !!document.querySelector(
        '.t-modal-backdrop, .command-palette, .slash-popup, .slash-menu, .mention-menu, .selection-bar, .url-prompt, .pdf-popover, .th-menu, .relation-picker, .math-editor, .present-bar, .el-inline-input, .conn-label input',
      );
    };
    window.addEventListener('keydown', onKeyCapture, true);
    window.addEventListener('keydown', onKey);
    return () => {
      offs.forEach((off) => off());
      window.removeEventListener('keydown', onKeyCapture, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [newCard, onClose, toggleFocus]);

  /** Import Markdown/text files as cards. */
  async function importNotes() {
    try {
      const paths = await window.tesellia.files.choose('notes');
      let last: string | null = null;
      for (const p of paths) {
        const card = await fileToCard(await window.tesellia.files.import(p));
        if (!card) continue;
        if (tagFilter) await window.tesellia.cards.setTags(card.id, [tagFilter.name]);
        last = card.id;
      }
      if (last) {
        setQuery('');
        setSelected(last);
      }
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function openTag(tag: TagRef) {
    setTagFilter(tag);
    setQuery('');
    setView('cards');
  }

  /** Show a card in the library, clearing filters that could hide it. */
  const openCard = useCallback((id: string) => {
    setQuery('');
    setTagFilter(null);
    setKind('');
    setView('cards');
    setSelected(id);
  }, []);

  const openBoard = useCallback((id: string) => {
    setBoardStack([id]);
    setView('whiteboards');
  }, []);

  // Embedded cards/whiteboards ask to be opened (unless their editor handled it).
  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<{ kind: string; id: string }>).detail;
      if (d.kind === 'whiteboard') openBoard(d.id);
      else if (d.kind === 'journal') {
        setJournalOpen((r) => ({ date: d.id, n: (r?.n ?? 0) + 1 }));
        setView('journal');
      }
      else if (d.kind === 'card') openCard(d.id);
    };
    window.addEventListener('tesellia:open', onOpen);
    return () => window.removeEventListener('tesellia:open', onOpen);
  }, [openBoard, openCard]);

  /** Open a URL in a new browser tab (or reuse an empty one). */
  const openWebTab = useCallback((url: string) => {
    setWebTabs((tabs) => {
      const blank = tabs.find((t) => !t.url);
      const tab = blank ? { ...blank, url } : newTab(url);
      setActiveTab(tab.id);
      return blank ? tabs.map((t) => (t.id === blank.id ? tab : t)) : [...tabs, tab];
    });
    setView('web');
  }, []);

  async function saveUrl(url: string) {
    setUrlPrompt(false);
    try {
      const { card } = await webCardFor(url);
      openCard(card.id);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const openTable = useCallback((tagId: string) => {
    setTableTag(tagId);
    setView('tags');
  }, []);

  const paletteActions: PaletteAction[] = [
    { id: 'new-card', label: 'New card', hint: 'Ctrl+N', run: newCard },
    {
      id: 'new-board',
      label: 'New whiteboard',
      run: async () => openBoard((await window.tesellia.boards.create('Untitled board')).id),
    },
    { id: 'journal', label: 'Open journal (today)', run: () => setView('journal') },
    { id: 'web-tab', label: 'New web tab', run: () => openWebTab('') },
    { id: 'save-url', label: 'Save a web page as a card…', run: () => setUrlPrompt(true) },
    { id: 'new-program', label: 'New program…', run: () => (setView('cards'), setNewProgram(true)) },
    { id: 'library', label: 'Go to card library', run: () => setView('cards') },
    { id: 'boards', label: 'Go to whiteboards', run: () => (setBoardStack([]), setView('whiteboards')) },
    { id: 'tags', label: 'Go to tags', run: () => (setTableTag(null), setView('tags')) },
    { id: 'trash', label: 'Go to trash', run: () => setView('trash') },
    { id: 'import', label: 'Import files as cards…', run: () => (setView('cards'), void importNotes()) },
    { id: 'search', label: 'Search cards', hint: 'Ctrl+K', run: () => (setView('cards'), setTimeout(() => searchRef.current?.focus())) },
    { id: 'reveal', label: 'Reveal vault folder', run: () => void window.tesellia.vault.reveal() },
    { id: 'backup', label: 'Back up now', run: () => void window.tesellia.backup.now().catch((e) => setError(e.message)) },
    { id: 'vault', label: 'Vault settings (backups, export, storage)', run: () => setView('vault') },
    { id: 'switch', label: 'Switch vault…', run: onClose },
    { id: 'prefs', label: 'Preferences', hint: 'Ctrl+,', run: () => setView('prefs') },
    { id: 'capture', label: 'Quick capture', run: () => void window.tesellia.capture.open() },
    { id: 'focus', label: 'Focus mode (hide the list)', hint: 'Ctrl+.', run: toggleFocus },
    { id: 'toggle-list', label: hidden.list ? 'Show the card list' : 'Hide the card list', run: () => setPanes((p) => ({ ...p, list: !p.list })) },
    { id: 'fullscreen', label: 'Full screen', hint: 'F11', run: () => void window.tesellia.window.toggleFullScreen() },
    ...views.map((v) => ({ id: `view-${v.id}`, label: `View: ${v.name}`, run: () => void applyView(v) })),
  ];

  const onNierPick = (p: NierPick) => {
    setNier(false);
    setNierSearch(undefined);
    switch (p.kind) {
      case 'view':
        if (p.view === 'whiteboards') setBoardStack([]);
        if (p.view === 'tags') setTableTag(null);
        if (p.view === 'cards' || p.view === 'journal') setPanes((l) => ({ ...l, list: false }));
        setView(p.view);
        break;
      case 'card':
        setPanes((l) => ({ ...l, list: true }));
        openCard(p.id);
        break;
      case 'new-card':
        setPanes((l) => ({ ...l, list: true }));
        void newCard();
        break;
      case 'board':
        openBoard(p.id);
        break;
      case 'journal':
        setPanes((l) => ({ ...l, list: true }));
        setJournalOpen((r) => ({ date: p.date, n: (r?.n ?? 0) + 1 }));
        setView('journal');
        break;
      case 'tag':
        openTable(p.id);
        break;
      case 'new-tag':
        break;
      case 'import':
        void importNotes();
        break;
      case 'new-program':
        setNewProgram(true);
        break;
      case 'save-url':
        setUrlPrompt(true);
        break;
      case 'reveal':
        void window.tesellia.vault.reveal();
        break;
      case 'switch-vault':
        onClose();
        break;
    }
  };

  return (
    <div className="workspace list-hidden" data-vault={vault.name}>
      {view === 'cards' && (
        <>
          <section className="library">
            <div className="library-toolbar">
              <button className="btn btn-ghost btn-small pane-hide" title="Hide the card list" onClick={() => setPanes((p) => ({ ...p, list: true }))} data-hide="list">
                ‹
              </button>
              <input
                ref={searchRef}
                type="search"
                placeholder="Search… (Ctrl+K)"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <button className="btn btn-primary btn-small" onClick={newCard} title="New card (Ctrl+N)">
                + New
              </button>
            </div>
            <div className="library-filters small">
              <button className="btn btn-ghost btn-small" title="Import notes (Markdown/text), PDFs, images, audio or video as cards" onClick={importNotes}>
                Import…
              </button>
              <button className="btn btn-ghost btn-small" title="Save a web page as a card" onClick={() => setUrlPrompt(true)}>
                + URL
              </button>
              <button className="btn btn-ghost btn-small" title="A card that runs code (React or HTML), sandboxed" onClick={() => setNewProgram(true)}>
                + Program
              </button>
              {tagFilter && (
                <span className="tag-chip" style={tagFilter.color ? { borderColor: tagFilter.color } : undefined}>
                  #{tagFilter.name}
                  <button title="Clear tag filter" onClick={() => setTagFilter(null)}>
                    ×
                  </button>
                </span>
              )}
              <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} title="Card type">
                <option value="">All types</option>
                <option value="note">Notes</option>
                <option value="pdf">PDFs</option>
                <option value="media">Audio & video</option>
                <option value="web">Web pages</option>
                <option value="program">Programs</option>
              </select>
              <select
                value={propSort ? `prop:${propSort}` : sort}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.startsWith('prop:')) setPropSort(v.slice(5));
                  else {
                    setPropSort('');
                    setSort(v as CardSort);
                  }
                }}
                disabled={!!query.trim()}
                title={query.trim() ? 'Search results are sorted by relevance' : 'Sort cards'}
              >
                <option value="updated">Last edited</option>
                <option value="created">Created</option>
                <option value="title">Title</option>
                {tagFilter &&
                  propFilter.properties
                    .filter((p) => p.kind !== 'multi_select' && p.kind !== 'relation')
                    .map((p) => (
                      <option key={p.id} value={`prop:${p.id}`}>
                        By {p.name}
                      </option>
                    ))}
              </select>
              {!tagFilter && allTags.length > 0 && (
                <select
                  className="library-tag-select"
                  value=""
                  title="Show only cards with a tag"
                  onChange={(e) => setTagFilter(allTags.find((t) => t.id === e.target.value) ?? null)}
                >
                  <option value="">Any tag</option>
                  {allTags.map((t) => (
                    <option key={t.id} value={t.id}>
                      #{t.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {tagFilter && propFilter.properties.length > 0 && (
              <FilterBar properties={propFilter.properties} filters={propFilter.filters} onChange={propFilter.setFilters} />
            )}
            <SavedViewsBar
              views={views}
              activeId={activeView}
              current={currentConfig}
              onApply={(v) => void applyView(v)}
              onError={setError}
              onChanged={(id) => {
                if (id !== undefined) setActiveView(id);
                void loadViews();
              }}
            />
            {error && <div className="terminal-alert terminal-alert-error">{error}</div>}
            {checkedCards.length > 0 && (
              <BulkBar
                cards={checkedCards}
                tags={allTags}
                onClear={() => setChecked(new Set())}
                onError={setError}
                onDone={(text, undo) => {
                  setLibNotice({ text, undo });
                  void refresh();
                  window.tesellia.tags.list().then(setAllTags, () => {});
                }}
              />
            )}
            {libNotice && (
              <div className="terminal-alert terminal-alert-primary small lib-notice">
                {libNotice.text}
                {libNotice.undo && (
                  <button
                    className="btn btn-ghost btn-small"
                    onClick={async () => {
                      const undo = libNotice.undo!;
                      setLibNotice(null);
                      await undo();
                      void refresh();
                    }}
                  >
                    Undo
                  </button>
                )}
              </div>
            )}
            <ul
              className="card-list"
              onKeyDown={(e) => {
                if (e.key === 'Escape' && checked.size) setChecked(new Set());
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !(e.target as HTMLElement).closest('input')) {
                  e.preventDefault();
                  setChecked(new Set(shownCards.map((c) => c.id)));
                }
              }}
            >
              {shownCards.map((c) => (
                <li key={c.id}>
                  <button
                    className={`card-row ${selected === c.id ? 'active' : ''} ${checked.has(c.id) ? 'checked' : ''}`}
                    data-card-id={c.id}
                    onClick={(e) => onRowClick(e, c.id)}
                  >
                    <span
                      className="row-check"
                      role="checkbox"
                      aria-checked={checked.has(c.id)}
                      title="Select (Ctrl+click · Shift+click for a range)"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRowClick({ ...e, ctrlKey: true, metaKey: false, shiftKey: e.shiftKey } as React.MouseEvent, c.id);
                      }}
                    >
                      {checked.has(c.id) ? '☑' : '☐'}
                    </span>
                    <span className="t-card-title">
                      {c.kind !== 'note' && <span className="kind-badge">{KIND_BADGE[c.kind] ?? 'FILE'}</span>}
                      {c.title || <span className="muted">Untitled</span>}
                    </span>
                    <Excerpt text={c.excerpt} />
                    <span className="card-meta small">
                      <span className="muted">{relativeTime(c.updatedAt)}</span>
                      {c.tags.map((t) => (
                        <span key={t.id} className="tag-mini" style={t.color ? { color: t.color } : undefined}>
                          #{t.name}
                        </span>
                      ))}
                    </span>
                  </button>
                </li>
              ))}
              {shownCards.length === 0 && (
                <li className="muted empty">
                  {query || propFilter.passes ? 'No matches.' : tagFilter ? 'No cards with this tag.' : 'No cards yet. Press + New.'}
                </li>
              )}
            </ul>
            <div className="muted small library-count">
              {shownCards.length} card{shownCards.length === 1 ? '' : 's'}
              {propFilter.passes && cards.length !== shownCards.length ? ` of ${cards.length}` : ''}
            </div>
          </section>

          <main className="editor-pane">
            {selected ? (
              <CardView
                onOpenCard={openCard}
                key={selected}
                id={selected}
                onSaved={refresh}
                onTrashed={() => {
                  setSelected(null);
                  refresh();
                }}
                onOpenBoard={(id) => {
                  setBoardStack([id]);
                  setView('whiteboards');
                }}
              />
            ) : (
              <div className="t-placeholder muted">
                <p className="nier-hint">
                  Press <kbd>Esc</kbd> for the menu.
                </p>
              </div>
            )}
          </main>
        </>
      )}

      {view === 'journal' && <Journal openRequest={journalOpen} onHideList={() => setPanes((p) => ({ ...p, list: true }))} />}
      {view === 'prefs' && <PreferencesPage />}
      {view === 'whiteboards' && <WhiteboardsView stack={boardStack} onStack={setBoardStack} />}
      {view === 'tags' &&
        (tableTag ? (
          <TagTableView key={tableTag} tagId={tableTag} onBack={() => setTableTag(null)} onOpenCard={openCard} />
        ) : (
          <TagsView onOpenTag={openTag} onOpenTable={(t) => setTableTag(t.id)} />
        ))}
      {view === 'vault' && <VaultSettings vault={vault} onVault={onVault} />}
      {view === 'web' && (
        <Browser
          tabs={webTabs}
          activeId={activeTab}
          onTabs={(tabs, active) => {
            setWebTabs(tabs);
            setActiveTab(active);
          }}
          onOpenCard={openCard}
        />
      )}
      {urlPrompt && <UrlPrompt onSubmit={saveUrl} onClose={() => setUrlPrompt(false)} />}
      {newProgram && (
        <NewProgramDialog
          onClose={() => setNewProgram(false)}
          onPick={async (t) => {
            setNewProgram(false);
            try {
              const p = await window.tesellia.programs.create(t.title, t.language, t.source, t.css ?? '');
              if (tagFilter) await window.tesellia.cards.setTags(p.cardId, [tagFilter.name]);
              setView('cards');
              setQuery('');
              setSelected(p.cardId);
              await refresh();
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        />
      )}
      <NierMenu
        open={nier}
        view={view}
        focusSearch={nierSearch}
        onPick={onNierPick}
        onChanged={() => {
          void refresh();
          setDataTick((n) => n + 1);
        }}
        onRemoved={(r) => {
          if (r.kind === 'card' && selected === r.id) setSelected(null);
          if (r.kind === 'board' && boardStack.includes(r.id)) setBoardStack([]);
          void refresh();
          setDataTick((n) => n + 1);
        }} onClose={() => {
          setNier(false);
          setNierSearch(undefined);
        }}
      />
      {palette && (
        <CommandPalette
          actions={paletteActions}
          onOpenCard={openCard}
          onOpenBoard={openBoard}
          onOpenTag={(t) => openTable(t.id)}
          onClose={() => setPalette(false)}
        />
      )}
      {view === 'trash' && (
        <TrashView
          onChanged={() => {
            if (selected) window.tesellia.cards.get(selected).then((c) => (!c || c.trashedAt) && setSelected(null));
            refresh();
          }}
        />
      )}
    </div>
  );
}

/** Render "[[match]]" markers from FTS snippets as highlights. */
function Excerpt({ text }: { text: string }) {
  if (!text) return null;
  const parts = text.split(/\[\[|\]\]/);
  return (
    <span className="excerpt">
      {parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}
    </span>
  );
}
