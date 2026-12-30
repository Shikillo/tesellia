// "tesellia": what a program can use from the app. Programs run sandboxed (no
// network, no access to the vault); this module talks to the app via messages.
//
//   import { useData, getData, setData, card, theme, onData, ready } from 'tesellia';
//   const [count, setCount] = useData('count', 0);   // saved with the card
//
// The page's first script (served by the app) receives the app's messages and keeps
// the latest "init" in window.__tesellia, so nothing is missed while modules load.
import { useEffect, useState } from 'react';

type Json = unknown;
type Listener = (data: Record<string, Json>) => void;
/** A card from a tag the user shared with the program: its title and property values (as text). */
export interface InputRow {
  id: string;
  title: string;
  [property: string]: string;
}
type Inputs = Record<string, InputRow[]>;

interface Init {
  inputs?: Inputs;
  data?: Record<string, Json>;
  card?: { id: string; title: string };
  theme?: 'light' | 'dark';
}

let data: Record<string, Json> = {};
let inputs: Inputs = {};
const inputListeners = new Set<(i: Inputs) => void>();
const listeners = new Set<Listener>();
let initResolve: () => void = () => {};
/** Resolves once the app has sent the saved data. */
export const ready = new Promise<void>((r) => (initResolve = r));
export const card: { id: string; title: string } = { id: '', title: '' };
export let theme: 'light' | 'dark' = 'light';

function apply(m: Init) {
  data = m.data ?? {};
  inputs = m.inputs ?? {};
  inputListeners.forEach((l) => l(inputs));
  Object.assign(card, m.card ?? {});
  theme = m.theme ?? 'light';
  initResolve();
  listeners.forEach((l) => l(data));
}
const holder = (window as unknown as { __tesellia?: { init: Init | null } }).__tesellia;
if (holder?.init) apply(holder.init);
window.addEventListener('tesellia:init', (e) => apply((e as CustomEvent<Init>).detail));
window.addEventListener('tesellia:inputs', (e) => {
  inputs = (e as CustomEvent<Inputs>).detail ?? {};
  inputListeners.forEach((l) => l(inputs));
});

/**
 * Cards the user shared with this program (Program → Data → a tag), by input name.
 * Read-only, and kept up to date while the program runs.
 */
export function getInput(name: string): InputRow[] {
  return inputs[name] ?? [];
}

export function onInputs(fn: (inputs: Inputs) => void): () => void {
  inputListeners.add(fn);
  return () => inputListeners.delete(fn);
}

/** React: the cards of a shared input, updating live. */
export function useInput(name: string): InputRow[] {
  const [rows, setRows] = useState<InputRow[]>(() => getInput(name));
  useEffect(() => onInputs((i) => setRows(i[name] ?? [])), [name]);
  return rows;
}

/** The saved value for `key` (or all saved data). */
export function getData<T = Json>(key?: string): T {
  return (key === undefined ? data : data[key]) as T;
}

/** Save a value with the card (JSON; the whole state is limited to 1 MB). */
export function setData(key: string, value: Json) {
  data = { ...data, [key]: value };
  window.parent.postMessage({ t: 'set', data }, '*');
  listeners.forEach((l) => l(data));
}

export function onData(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** React state that is saved with the card. */
export function useData<T>(key: string, initial: T): [T, (v: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => (key in data ? (data[key] as T) : initial));
  useEffect(() => onData((d) => setValue(key in d ? (d[key] as T) : initial)), [key]);
  return [
    value,
    (v) => {
      const prev = (key in data ? data[key] : initial) as T;
      setData(key, typeof v === 'function' ? (v as (p: T) => T)(prev) : v);
    },
  ];
}
