// Shape of window.tesellia, exposed by electron/preload.cjs.

export interface VaultInfo {
  id: string;
  name: string;
  path: string;
  createdAt: number;
  schemaVersion: number;
}

export interface RecentVault {
  path: string;
  name: string;
  openedAt: number;
  missing: boolean;
}

export interface TagRef {
  id: string;
  name: string;
  color?: string | null;
}

export interface TagWithCount extends TagRef {
  cardCount: number;
}

export interface JournalEntry {
  date: string;
  content: string;
  plainText: string;
  updatedAt: number;
}

export interface Whiteboard {
  id: string;
  name: string;
  /** Board point shown at the top-left of the view. */
  viewportX: number;
  viewportY: number;
  zoom: number;
  createdAt: number;
  updatedAt: number;
  trashedAt?: number | null;
}

export interface WhiteboardSummary {
  id: string;
  name: string;
  cardCount: number;
  elementCount: number;
  updatedAt: number;
  trashedAt?: number | null;
}

export type ElementKind = 'card' | 'text' | 'section' | 'whiteboard' | 'image' | 'file' | 'ink' | 'journal';

/** A whiteboard drawing, stored as JSON in the element's `text`. Points are in the vw×vh box. */
export interface BoardInkData {
  width: number;
  vw: number;
  vh: number;
  strokes: number[][][];
}

export interface FileInfo {
  id: string;
  name: string;
  mime: string;
  size: number;
  createdAt: number;
}

export interface BoardElement {
  id: string;
  kind: ElementKind;
  x: number;
  y: number;
  w: number;
  /** Undefined: height follows content. */
  h?: number | null;
  z: number;
  text: string;
  color?: string | null;
  cardId?: string | null;
  cardTitle?: string | null;
  cardContent?: string | null;
  cardPlainText?: string | null;
  refWhiteboardId?: string | null;
  refWhiteboardName?: string | null;
  fileId?: string | null;
  fileName?: string | null;
  fileMime?: string | null;
  fileSize?: number | null;
  cardFileId?: string | null;
  cardFileMime?: string | null;
  cardMediaPosition?: number | null;
  cardUrl?: string | null;
  cardWebMeta?: string | null;
  /** The card is a program. */
  cardIsProgram?: boolean;
}

export interface BoardConnection {
  id: string;
  fromId: string;
  toId: string;
  label: string;
  color?: string | null;
  /** JSON ConnectionStyle, "" for the defaults. */
  style: string;
}

export interface ConnectionStyle {
  line?: 'solid' | 'dashed' | 'dotted';
  arrows?: 'end' | 'start' | 'both' | 'none';
  width?: number;
}

export interface WhiteboardData {
  board: Whiteboard;
  elements: BoardElement[];
  connections: BoardConnection[];
}

export interface ElementInput {
  kind: ElementKind;
  x: number;
  y: number;
  w?: number;
  h?: number;
  text?: string;
  color?: string;
  cardId?: string;
  refWhiteboardId?: string;
  fileId?: string;
  /** Reuse a specific id (undo/redo restoring a removed element). */
  id?: string;
}

export interface ElementPatch {
  id: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  autoHeight?: boolean;
  z?: number;
  text?: string;
  /** Empty string clears the color. */
  color?: string;
}

export interface BoardRef {
  id: string;
  name: string;
}

export type PropertyKind = 'text' | 'number' | 'select' | 'multi_select' | 'date' | 'checkbox' | 'url' | 'relation';

export interface SelectOption {
  id: string;
  name: string;
  color?: string | null;
}

export interface TagProperty {
  id: string;
  tagId: string;
  name: string;
  kind: PropertyKind;
  options: SelectOption[];
  position: number;
  /** JSON settings; relations: {"targetTagId": "…"}. */
  config: string;
}

export interface PropertyValue {
  propertyId: string;
  /** JSON: string | number | boolean | string[] depending on the kind. */
  value: string;
}

export interface TagTable {
  tag: TagRef;
  properties: TagProperty[];
  rows: { cardId: string; title: string; kind: CardKind; updatedAt: number; values: PropertyValue[] }[];
  /** Cards referenced by relation values (for their titles). */
  related: RelatedCard[];
}

export interface RelatedCard {
  id: string;
  title: string;
}

export interface RelationRef {
  cardId: string;
  title: string;
  tag: TagRef;
  propertyId: string;
  propertyName: string;
}

export interface CardTagProperties {
  tag: TagRef;
  properties: TagProperty[];
  values: PropertyValue[];
  related: RelatedCard[];
}

export interface Program {
  cardId: string;
  language: 'jsx' | 'html';
  source: string;
  css: string;
  /** JSON object: the program's saved state. */
  data: string;
  updatedAt: number;
  /** JSON {"utils.ts": "…"}: more source files. */
  files: string;
  /** JSON [{"name", "tagId"}]: vault data granted to it. */
  inputs: string;
}

export interface SavedView {
  id: string;
  name: string;
  /** JSON object (see LibraryViewConfig). */
  config: string;
  position: number;
  createdAt: number;
  updatedAt: number;
}

export interface Mention {
  source: 'card' | 'journal';
  refId: string;
  title: string;
  /** Text around the mention, with [[ ]] around the matched title. */
  excerpt: string;
}

export interface TaskItem {
  source: 'journal' | 'card';
  /** Journal date or card id. */
  refId: string;
  /** Card title or journal date. */
  title: string;
  index: number;
  text: string;
  checked: boolean;
  depth: number;
  updatedAt: number;
}

export interface CliStatus {
  /** The tool is built (cli/dist). */
  available: boolean;
  /** Installing is supported on this OS. */
  supported: boolean;
  installed: boolean;
  /** Where the launcher goes. */
  path: string;
  /** Its folder is on PATH. */
  onPath: boolean;
}

export interface BackupSettings {
  dir: string;
  auto: boolean;
  keep: number;
  lastAt: number | null;
}

export interface BackupManifest {
  formatVersion: number;
  vaultId: string;
  vaultName: string;
  schemaVersion: number;
  createdAt: number;
  fileCount: number;
}

export interface BackupInfo {
  path: string;
  size: number;
  manifest: BackupManifest;
}

export interface BackupEntry {
  path: string;
  name: string;
  size: number;
  createdAt: number;
  vaultName: string;
  vaultId: string;
}

export interface StorageStats {
  dbBytes: number;
  filesBytes: number;
  fileCount: number;
}

export type CardSort = 'updated' | 'created' | 'title';

export interface ListCardsOptions {
  limit?: number;
  tagId?: string;
  sort?: CardSort;
  trashed?: boolean;
  kind?: 'note' | 'pdf' | 'media' | 'web' | 'program';
}

export type CardKind = 'note' | 'pdf' | 'audio' | 'video' | 'web' | 'file' | 'program';

/** Metadata of a web card (stored as JSON in `webMeta`). */
export interface WebMeta {
  site?: string;
  description?: string;
  imageFileId?: string;
  faviconFileId?: string;
  /** Archived copy of the page (MHTML) in the vault. */
  archiveFileId?: string;
  archivedAt?: number;
  /** Screenshot of the top of the page (shown on whiteboards). */
  screenshotFileId?: string;
  screenshotAt?: number;
}

/** What the main process can read from a page's HTML head. */
export interface FetchedMeta {
  title?: string;
  description?: string;
  site?: string;
  imageUrl?: string;
  iconUrl?: string;
  url?: string;
  finalUrl?: string;
  contentType?: string;
}

export type AnnotationKind = 'text' | 'area' | 'ink' | 'web';

/** Ink annotation data: stroke width in PDF points, points as page fractions. */
export interface InkData {
  width: number;
  strokes: number[][][];
}

export interface Highlight {
  id: string;
  cardId: string;
  kind: AnnotationKind;
  /** JSON InkData for ink annotations; empty otherwise. */
  data: string;
  page: number;
  /** [[x, y, w, h], ...] as fractions of the page size. */
  rects: number[][];
  text: string;
  color: string;
  note: string;
  derivedCardId?: string | null;
  createdAt: number;
}

export interface CardSummary {
  id: string;
  title: string;
  tags: TagRef[];
  kind: CardKind;
  fileId?: string | null;
  url?: string | null;
  trashedAt?: number | null;
  /** Search context with [[ ]] around matches, or the start of the text. */
  excerpt: string;
  createdAt: number;
  updatedAt: number;
}

export interface Card {
  id: string;
  title: string;
  content: string;
  plainText: string;
  tags: TagRef[];
  kind: CardKind;
  fileId?: string | null;
  fileName?: string | null;
  fileMime?: string | null;
  fileSize?: number | null;
  /** PDF page or playback seconds. */
  mediaPosition?: number | null;
  url?: string | null;
  /** JSON WebMeta for web cards; empty otherwise. */
  webMeta: string;
  createdAt: number;
  updatedAt: number;
  trashedAt?: number | null;
}

export interface CardInput {
  title?: string;
  content?: string;
  plainText?: string;
  /** Only on create: back the card by a vault file (PDF/audio/video). */
  fileId?: string;
  /** Text extracted from the backing document, for search. */
  docText?: string;
  /** Only on create: make this a web card for the URL. */
  url?: string;
  /** JSON WebMeta. */
  webMeta?: string;
}

type Unsubscribe = () => void;

export interface TeselliaApi {
  app: { info(): Promise<{ version: string; schemaVersion: number; platform: string }> };
  vaults: {
    recent(): Promise<RecentVault[]>;
    forget(path: string): Promise<void>;
    chooseFolder(purpose: 'create' | 'open'): Promise<string | null>;
    create(parent: string, name: string): Promise<VaultInfo>;
    open(path: string): Promise<VaultInfo | { focusedOther: true }>;
  };
  vault: {
    current(): Promise<VaultInfo | null>;
    close(): Promise<void>;
    reveal(): Promise<string>;
    /** Another program (the command-line tool) changed the vault. Returns an unsubscribe function. */
    onExternalChange(fn: () => void): () => void;
  };
  cards: {
    list(opts?: ListCardsOptions): Promise<CardSummary[]>;
    search(query: string, opts?: ListCardsOptions): Promise<CardSummary[]>;
    get(id: string): Promise<Card | null>;
    create(input: CardInput): Promise<Card>;
    update(id: string, patch: CardInput): Promise<Card>;
    trash(id: string): Promise<void>;
    restore(id: string): Promise<void>;
    deleteForever(id: string): Promise<void>;
    emptyTrash(): Promise<number>;
    setTags(id: string, names: string[]): Promise<TagRef[]>;
    setMediaPosition(id: string, position: number): Promise<void>;
    backlinks(id: string): Promise<CardSummary[]>;
    /** The existing (non-trashed) web card for a URL, if any. */
    findByUrl(url: string): Promise<string | null>;
  };
  web: {
    fetchMeta(url: string): Promise<FetchedMeta>;
    /** Download an image into the vault (≤ 5 MB). */
    downloadImage(url: string, name?: string): Promise<FileInfo>;
    /** Save the page shown in a webview (by its webContents id) as MHTML in the vault. */
    archive(guestId: number, title?: string): Promise<FileInfo>;
    /** Screenshot of the page in a webview, stored in the vault. */
    capture(guestId: number): Promise<FileInfo>;
    /** Screenshot of a URL loaded invisibly (isolated, no pop-ups/downloads), stored in the vault. */
    captureUrl(url: string): Promise<FileInfo>;
    /** file:// URL of an archived page, for a webview. */
    archiveUrl(fileId: string): Promise<string>;
    openExternal(url: string): Promise<void>;
    /** A page asked to open a new window (link with target=_blank, window.open). */
    onOpenTab(fn: (url: string) => void): Unsubscribe;
  };
  props: {
    list(tagId: string): Promise<TagProperty[]>;
    add(tagId: string, input: { name: string; kind: PropertyKind; options?: SelectOption[]; config?: string }): Promise<TagProperty>;
    update(id: string, patch: { name?: string; options?: SelectOption[]; position?: number; config?: string }): Promise<TagProperty>;
    delete(id: string): Promise<void>;
    /** value: any JSON value for the kind, or null to clear. */
    set(cardId: string, propertyId: string, value: unknown): Promise<void>;
    table(tagId: string): Promise<TagTable>;
    forCard(cardId: string): Promise<CardTagProperties[]>;
    /** Relation values on other cards that point at this card. */
    refs(cardId: string): Promise<RelationRef[]>;
  };
  highlights: {
    list(cardId: string): Promise<Highlight[]>;
    add(
      cardId: string,
      input: { kind?: AnnotationKind; data?: string; page: number; rects: number[][]; text: string; color?: string; note?: string },
    ): Promise<Highlight>;
    update(id: string, patch: { color?: string; note?: string; derivedCardId?: string }): Promise<Highlight>;
    delete(id: string): Promise<void>;
  };
  tags: {
    list(): Promise<TagWithCount[]>;
    /** A new tag with no cards yet (or the existing one with that name). */
    create(name: string): Promise<TagRef>;
    rename(id: string, name: string): Promise<void>;
    setColor(id: string, color: string | null): Promise<void>;
    delete(id: string): Promise<void>;
  };
  boards: {
    list(trashed?: boolean): Promise<WhiteboardSummary[]>;
    create(name: string): Promise<Whiteboard>;
    get(id: string): Promise<WhiteboardData>;
    rename(id: string, name: string): Promise<void>;
    setViewport(id: string, x: number, y: number, zoom: number): Promise<void>;
    trash(id: string): Promise<void>;
    restore(id: string): Promise<void>;
    deleteForever(id: string): Promise<void>;
    forCard(cardId: string): Promise<BoardRef[]>;
    addElement(boardId: string, input: ElementInput): Promise<BoardElement>;
    updateElements(boardId: string, patches: ElementPatch[]): Promise<void>;
    deleteElements(boardId: string, ids: string[]): Promise<void>;
    addConnection(
      boardId: string,
      fromId: string,
      toId: string,
      opts?: { id?: string; label?: string; color?: string; style?: string },
    ): Promise<BoardConnection>;
    /** Empty string color clears it; undefined leaves it unchanged. style: JSON ConnectionStyle ("" = defaults). */
    updateConnection(id: string, label?: string, color?: string, style?: string): Promise<void>;
    deleteConnections(ids: string[]): Promise<void>;
  };
  files: {
    choose(kind: 'any' | 'images' | 'documents' | 'notes'): Promise<string[]>;
    import(path: string): Promise<FileInfo>;
    importData(name: string, data: Uint8Array): Promise<FileInfo>;
    info(id: string): Promise<FileInfo | null>;
    readText(id: string): Promise<string>;
    /** Open with the system's default app. */
    open(id: string): Promise<void>;
    reveal(id: string): Promise<void>;
    /** Disk path of a dropped File ('' for in-memory files like pasted images). */
    pathFor(file: File): string;
  };
  backup: {
    settings(): Promise<BackupSettings>;
    update(patch: Partial<Pick<BackupSettings, 'auto' | 'keep' | 'dir'>>): Promise<BackupSettings>;
    chooseDir(): Promise<BackupSettings | null>;
    now(): Promise<BackupInfo>;
    list(): Promise<BackupEntry[]>;
    chooseZip(): Promise<string | null>;
    inspect(zipPath: string): Promise<BackupManifest>;
    /** Restore into a new folder <parent>/<name>; resolves to the new vault's path. */
    restore(zipPath: string, parent: string, name: string): Promise<string>;
    reveal(): Promise<string>;
    onDone(fn: () => void): Unsubscribe;
  };
  programs: {
    get(cardId: string): Promise<Program | null>;
    create(title: string, language: Program['language'], source: string, css?: string, files?: string): Promise<Program>;
    /** files: JSON {"name.ts": "…"} (omit to keep the current ones). */
    save(cardId: string, language: Program['language'], source: string, css: string, files?: string): Promise<Program>;
    /** Grant vault data: JSON [{"name": "books", "tagId": "…"}]. */
    setInputs(cardId: string, inputs: string): Promise<Program>;
    setData(cardId: string, data: string): Promise<void>;
    /** Register one run (compiled code) and get the URL to load in a sandboxed frame. */
    stage(run: { language: Program['language']; code?: string; html?: string; css: string; modules?: Record<string, string> }): Promise<{ token: string; url: string }>;
    /** Kill a runaway program's frame process. */
    kill(token: string): Promise<{ killed: boolean; reason?: string }>;
  };
  views: {
    list(): Promise<SavedView[]>;
    /** Create (id null) or update a view; null leaves a field unchanged. */
    save(id: string | null, name: string | null, config: string | null): Promise<SavedView>;
    delete(id: string): Promise<void>;
    reorder(ids: string[]): Promise<void>;
  };
  cli: {
    status(): Promise<CliStatus>;
    install(): Promise<CliStatus>;
    uninstall(): Promise<CliStatus>;
  };
  storage: {
    stats(): Promise<StorageStats>;
    orphans(): Promise<FileInfo[]>;
    deleteOrphans(ids: string[]): Promise<number>;
  };
  exporter: {
    chooseDir(): Promise<string | null>;
    /** Write text files / copies of vault files under <dir>/<folder>; resolves to that folder. */
    write(dir: string, folder: string, entries: ({ path: string; text: string } | { path: string; fileId: string })[]): Promise<string>;
    reveal(path: string): Promise<string>;
    /** Save a region of the window as a PNG (asks where); resolves to the file or null. */
    capturePng(rect: { x: number; y: number; width: number; height: number }, name?: string): Promise<string | null>;
  };
  journal: {
    get(date: string): Promise<JournalEntry | null>;
    /** Blank plainText deletes the entry and resolves to null. */
    save(date: string, content: string, plainText: string): Promise<JournalEntry | null>;
    dates(from: string, to: string): Promise<string[]>;
    /** Journal days that mention or embed this card, newest first. */
    backlinks(cardId: string): Promise<string[]>;
  };
  mentions: {
    /** Cards and journal days that name this card without linking to it. */
    unlinked(cardId: string): Promise<Mention[]>;
  };
  tasks: {
    find(query?: { done?: boolean; source?: 'journal' | 'card'; limit?: number }): Promise<TaskItem[]>;
    setChecked(source: 'journal' | 'card', refId: string, index: number, checked: boolean): Promise<void>;
  };
  /** Vault settings (JSON values), e.g. "journal.template". */
  settings: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string | null): Promise<void>;
  };
  menu: {
    onNewCard(fn: () => void): Unsubscribe;
    onSearch(fn: () => void): Unsubscribe;
    onPalette(fn: () => void): Unsubscribe;
    onCloseVault(fn: () => void): Unsubscribe;
    onRevealVault(fn: () => void): Unsubscribe;
    onPreferences(fn: () => void): Unsubscribe;
    /** "Search cards for …" from the context menu. */
    onSearchText(fn: (text: string) => void): Unsubscribe;
  };
  /** Local HTTP API (off by default). */
  api: {
    status(): Promise<LocalApiStatus>;
    configure(patch: { enabled?: boolean; port?: number; newToken?: boolean }): Promise<LocalApiStatus>;
  };
  /** Quick capture: a small window for jotting things down (global shortcut). */
  window: {
    /** Full screen on/off (also F11). */
    toggleFullScreen(): Promise<void>;
  };
  capture: {
    open(): Promise<void>;
    info(): Promise<{ vault: string | null }>;
    save(text: string, target: 'journal' | 'card'): Promise<{ kind: 'journal'; date: string } | { kind: 'card'; id: string; title: string }>;
    close(): Promise<void>;
    onShown(fn: () => void): Unsubscribe;
  };
  prefs: {
    get(): Promise<Preferences>;
    set(patch: Partial<Preferences>): Promise<Preferences>;
    /** Spellchecker dictionaries available on this system. */
    languages(): Promise<string[]>;
    onChange(fn: (p: Preferences) => void): Unsubscribe;
  };
}

export interface LocalApiStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  token: string;
  error: string | null;
  url: string;
}

/** App-wide settings (all vaults and windows). */
export interface Preferences {
  theme: 'system' | 'light' | 'dark';
  /** The side menu shows icons instead of names. */
  menuIcons: boolean;
  zoom: number;
  fontSize: number;
  noteFont: 'mono' | 'sans' | 'serif';
  editorWidth: 'narrow' | 'normal' | 'wide';
  spellcheck: boolean;
  spellLanguages: string[];
  startup: 'restore' | 'last' | 'picker';
  /** Global shortcut that opens the quick capture window. */
  quickCapture: boolean;
  quickCaptureKey: string;
  /** System notifications (backup problems, finished imports). */
  notifications: boolean;
}

declare global {
  interface Window {
    tesellia: TeselliaApi;
  }
}
