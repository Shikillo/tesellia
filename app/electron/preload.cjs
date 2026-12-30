// Preload: exposes a typed, minimal API as window.tesellia (see src/tesellia.d.ts).
'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

async function call(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res.ok) throw new Error(res.error);
  return res.value;
}

/** Like on(), passing the message's first argument through. */
function onWith(channel, listener) {
  const wrapped = (_e, value) => listener(value);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

function on(channel, listener) {
  const wrapped = () => listener();
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

contextBridge.exposeInMainWorld('tesellia', {
  app: {
    info: () => call('app:info'),
  },
  vaults: {
    recent: () => call('vaults:recent'),
    forget: (path) => call('vaults:forget', path),
    chooseFolder: (purpose) => call('vaults:chooseFolder', purpose),
    create: (parent, name) => call('vaults:create', parent, name),
    open: (path) => call('vaults:open', path),
  },
  vault: {
    current: () => call('vault:current'),
    close: () => call('vault:close'),
    reveal: () => call('vault:reveal'),
    onExternalChange: (fn) => on('vault:externalChange', fn),
  },
  cards: {
    list: (opts) => call('cards:list', opts),
    search: (query, opts) => call('cards:search', query, opts),
    get: (id) => call('cards:get', id),
    create: (input) => call('cards:create', input),
    update: (id, patch) => call('cards:update', id, patch),
    trash: (id) => call('cards:trash', id),
    restore: (id) => call('cards:restore', id),
    deleteForever: (id) => call('cards:deleteForever', id),
    emptyTrash: () => call('cards:emptyTrash'),
    setTags: (id, names) => call('cards:setTags', id, names),
    setMediaPosition: (id, position) => call('cards:setMediaPosition', id, position),
    backlinks: (id) => call('cards:backlinks', id),
    findByUrl: (url) => call('cards:findByUrl', url),
  },
  web: {
    fetchMeta: (url) => call('web:fetchMeta', url),
    downloadImage: (url, name) => call('web:downloadImage', url, name),
    archive: (guestId, title) => call('web:archive', guestId, title),
    capture: (guestId) => call('web:capture', guestId),
    captureUrl: (url) => call('web:captureUrl', url),
    archiveUrl: (fileId) => call('web:archiveUrl', fileId),
    openExternal: (url) => call('web:openExternal', url),
    onOpenTab: (fn) => {
      const wrapped = (_e, url) => fn(url);
      ipcRenderer.on('web:open-tab', wrapped);
      return () => ipcRenderer.removeListener('web:open-tab', wrapped);
    },
  },
  props: {
    list: (tagId) => call('props:list', tagId),
    add: (tagId, input) => call('props:add', tagId, input),
    update: (id, patch) => call('props:update', id, patch),
    delete: (id) => call('props:delete', id),
    /** value: any JSON value, or null to clear. */
    set: (cardId, propertyId, value) => call('props:set', cardId, propertyId, value),
    table: (tagId) => call('props:table', tagId),
    forCard: (cardId) => call('props:forCard', cardId),
    refs: (cardId) => call('props:refs', cardId),
  },
  highlights: {
    list: (cardId) => call('highlights:list', cardId),
    add: (cardId, input) => call('highlights:add', cardId, input),
    update: (id, patch) => call('highlights:update', id, patch),
    delete: (id) => call('highlights:delete', id),
  },
  tags: {
    list: () => call('tags:list'),
    create: (name) => call('tags:create', name),
    rename: (id, name) => call('tags:rename', id, name),
    setColor: (id, color) => call('tags:setColor', id, color),
    delete: (id) => call('tags:delete', id),
  },
  boards: {
    list: (trashed) => call('boards:list', trashed),
    create: (name) => call('boards:create', name),
    get: (id) => call('boards:get', id),
    rename: (id, name) => call('boards:rename', id, name),
    setViewport: (id, x, y, zoom) => call('boards:setViewport', id, x, y, zoom),
    trash: (id) => call('boards:trash', id),
    restore: (id) => call('boards:restore', id),
    deleteForever: (id) => call('boards:deleteForever', id),
    forCard: (cardId) => call('boards:forCard', cardId),
    addElement: (boardId, input) => call('boards:addElement', boardId, input),
    updateElements: (boardId, patches) => call('boards:updateElements', boardId, patches),
    deleteElements: (boardId, ids) => call('boards:deleteElements', boardId, ids),
    addConnection: (boardId, fromId, toId, opts) => call('boards:addConnection', boardId, fromId, toId, opts),
    updateConnection: (id, label, color, style) => call('boards:updateConnection', id, label, color, style),
    deleteConnections: (ids) => call('boards:deleteConnections', ids),
  },
  files: {
    choose: (kind) => call('files:choose', kind),
    import: (path) => call('files:import', path),
    importData: (name, data) => call('files:importData', name, data),
    info: (id) => call('files:info', id),
    readText: (id) => call('files:readText', id),
    open: (id) => call('files:open', id),
    reveal: (id) => call('files:reveal', id),
    /** Disk path of a dropped File ('' for in-memory files like pasted images). */
    pathFor: (file) => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return '';
      }
    },
  },
  backup: {
    settings: () => call('backup:settings'),
    update: (patch) => call('backup:update', patch),
    chooseDir: () => call('backup:chooseDir'),
    now: () => call('backup:now'),
    list: () => call('backup:list'),
    chooseZip: () => call('backup:chooseZip'),
    inspect: (zipPath) => call('backup:inspect', zipPath),
    restore: (zipPath, parent, name) => call('backup:restore', zipPath, parent, name),
    reveal: () => call('backup:reveal'),
    onDone: (fn) => on('backup:done', fn),
  },
  programs: {
    get: (cardId) => call('programs:get', cardId),
    create: (title, language, source, css, files) => call('programs:create', title, language, source, css, files),
    save: (cardId, language, source, css, files) => call('programs:save', cardId, language, source, css, files),
    setInputs: (cardId, inputs) => call('programs:setInputs', cardId, inputs),
    setData: (cardId, data) => call('programs:setData', cardId, data),
    stage: (run) => call('programs:stage', run),
    kill: (token) => call('programs:kill', token),
  },
  views: {
    list: () => call('views:list'),
    save: (id, name, config) => call('views:save', id, name, config),
    delete: (id) => call('views:delete', id),
    reorder: (ids) => call('views:reorder', ids),
  },
  cli: {
    status: () => call('cli:status'),
    install: () => call('cli:install'),
    uninstall: () => call('cli:uninstall'),
  },
  storage: {
    stats: () => call('storage:stats'),
    orphans: () => call('storage:orphans'),
    deleteOrphans: (ids) => call('storage:deleteOrphans', ids),
  },
  exporter: {
    chooseDir: () => call('export:chooseDir'),
    write: (dir, folder, entries) => call('export:write', dir, folder, entries),
    reveal: (p) => call('export:reveal', p),
    capturePng: (rect, name) => call('export:capturePng', rect, name),
  },
  journal: {
    get: (date) => call('journal:get', date),
    save: (date, content, plainText) => call('journal:save', date, content, plainText),
    dates: (from, to) => call('journal:dates', from, to),
    backlinks: (cardId) => call('journal:backlinks', cardId),
  },
  mentions: {
    unlinked: (cardId) => call('cards:unlinkedMentions', cardId),
  },
  tasks: {
    find: (query) => call('tasks:find', query),
    setChecked: (source, refId, index, checked) => call('tasks:setChecked', source, refId, index, checked),
  },
  settings: {
    get: (key) => call('settings:get', key),
    set: (key, value) => call('settings:set', key, value),
  },
  menu: {
    onNewCard: (fn) => on('menu:new-card', fn),
    onSearch: (fn) => on('menu:search', fn),
    onPalette: (fn) => on('menu:palette', fn),
    onCloseVault: (fn) => on('menu:close-vault', fn),
    onRevealVault: (fn) => on('menu:reveal-vault', fn),
    onPreferences: (fn) => on('menu:preferences', fn),
    onSearchText: (fn) => onWith('menu:search-text', fn),
  },
  api: {
    status: () => call('api:status'),
    configure: (patch) => call('api:configure', patch),
  },
  window: {
    toggleFullScreen: () => call('window:toggleFullScreen'),
  },
  capture: {
    open: () => call('capture:open'),
    info: () => call('capture:info'),
    save: (text, target) => call('capture:save', text, target),
    close: () => call('capture:close'),
    onShown: (fn) => on('capture:shown', fn),
  },
  prefs: {
    get: () => call('prefs:get'),
    set: (patch) => call('prefs:set', patch),
    languages: () => call('prefs:languages'),
    onChange: (fn) => onWith('prefs:changed', fn),
  },
});
