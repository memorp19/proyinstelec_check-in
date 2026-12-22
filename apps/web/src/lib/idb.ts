import { openDB, deleteDB, type DBSchema, type IDBPDatabase } from "idb";

// ── Schema ────────────────────────────────────────────────────────────────────

/** `foto`: la del check-in o del check-out, que se sube después de su registro. */
export type SyncItemType = "checkin" | "checkout" | "evidencia" | "foto";
export type SyncItemStatus = "pending" | "syncing" | "done" | "error";

export interface SyncQueueItem {
  id: string;
  type: SyncItemType;
  payload: unknown;
  status: SyncItemStatus;
  attempts: number;
  createdAt: string; // ISO
  error?: string;
  /**
   * El id del error que lo detiene: un check-out o una foto cuyo check-in (o
   * cuyo cierre) no se pudo registrar. Se queda con él, y se quita con él.
   */
  dependeDe?: string;
  /**
   * Cuándo se vuelve a intentar (ISO), tras una respuesta del servidor que
   * pidió esperar. Sin él, va en la siguiente pasada.
   */
  proximoIntento?: string;
}

interface ProyinstelecDB extends DBSchema {
  "sync-queue": {
    key: string;
    value: SyncQueueItem;
    indexes: { "by-status": SyncItemStatus };
  };
}

// ── Database open ─────────────────────────────────────────────────────────────

let _db: IDBPDatabase<ProyinstelecDB> | null = null;

async function getDB(): Promise<IDBPDatabase<ProyinstelecDB>> {
  if (!_db) {
    _db = await openDB<ProyinstelecDB>("proyinstelec", 1, {
      upgrade(db) {
        const store = db.createObjectStore("sync-queue", { keyPath: "id" });
        store.createIndex("by-status", "status");
      },
    });
  }
  return _db;
}

/** Para las pruebas: suelta la conexión sin borrar nada, como al recargar la página. */
export function _cerrarDB(): void {
  _db?.close();
  _db = null;
}

/** Exposed for test teardown — closes and deletes the database so each test starts fresh. */
export async function _resetDB(): Promise<void> {
  _cerrarDB();
  await deleteDB("proyinstelec");
}

// ── CRUD helpers ──────────────────────────────────────────────────────────────

export async function addToQueue(item: SyncQueueItem): Promise<void> {
  const db = await getDB();
  await db.put("sync-queue", item);
}

export async function getPendingItems(): Promise<SyncQueueItem[]> {
  const db = await getDB();
  return db.getAllFromIndex("sync-queue", "by-status", "pending");
}

export async function getAllItems(): Promise<SyncQueueItem[]> {
  const db = await getDB();
  return db.getAll("sync-queue");
}

export async function updateItem(
  id: string,
  patch: Partial<Pick<SyncQueueItem, "status" | "attempts" | "error" | "payload" | "dependeDe" | "proximoIntento">>,
): Promise<void> {
  const db = await getDB();
  const item = await db.get("sync-queue", id);
  if (!item) return;
  await db.put("sync-queue", { ...item, ...patch });
}

export async function removeItem(id: string): Promise<void> {
  const db = await getDB();
  await db.delete("sync-queue", id);
}

export async function countPending(): Promise<number> {
  const items = await getPendingItems();
  return items.length;
}
