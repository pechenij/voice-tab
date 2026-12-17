// Хранилище записей на самом телефоне (IndexedDB). Ничего не уходит в интернет.
import type { ModuleId, Note } from './pitch/types';
import type { Tempo } from './pitch/rhythm';

export interface SavedTake {
  id: string;
  createdAt: number;
  name: string;
  durationSec: number;
  wav: Blob;
  /** Результаты модулей на момент распознавания. */
  results: Partial<Record<ModuleId, Note[]>>;
  /** Исправленные вручную ноты (появятся на этапе 4). */
  corrected?: Note[];
  /** Темп: из метронома при записи или заданный вручную. */
  tempo?: Tempo;
  /** Сколько долей счёта было перед пением. */
  countIn?: number;
}

const DB = 'voice-tab';
const STORE = 'takes';

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode);
    const req = f(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); res(req.result); };
    t.onerror = () => { db.close(); rej(t.error); };
  });
}

export const saveTake = (t: SavedTake) => tx('readwrite', (s) => s.put(t));
export const deleteTake = (id: string) => tx('readwrite', (s) => s.delete(id));
export const getTake = (id: string) => tx<SavedTake | undefined>('readonly', (s) => s.get(id));
export async function listTakes(): Promise<SavedTake[]> {
  const all = await tx<SavedTake[]>('readonly', (s) => s.getAll());
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

/** Просим Safari не удалять данные при нехватке места. */
export function requestPersistence() {
  navigator.storage?.persist?.().catch(() => {});
}
