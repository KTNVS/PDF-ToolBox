const DB_NAME = "pdf-toolbox-db";
const DB_VERSION = 1;
const STORE_NAME = "pdfs";

export interface StoredPdfRecord {
  id: string;
  name: string;
  pageCount: number;
  blob: Blob;
  order: number;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Failed to open IndexedDB"));
  });
}

export async function loadAllStoredPdfs(): Promise<StoredPdfRecord[]> {
  const db = await openDatabase();

  try {
    return await new Promise<StoredPdfRecord[]>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readonly");
      const store = transaction.objectStore(STORE_NAME);
      const request = store.getAll();

      request.onsuccess = () => {
        const records = (request.result as StoredPdfRecord[]) ?? [];
        records.sort((a, b) => a.order - b.order);
        resolve(records);
      };
      request.onerror = () =>
        reject(request.error ?? new Error("Failed to read stored PDFs"));
    });
  } finally {
    db.close();
  }
}

export async function saveStoredPdf(record: StoredPdfRecord): Promise<void> {
  const db = await openDatabase();

  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      store.put(record);

      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("Failed to save PDF"));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Saving PDF was aborted"));
    });
  } finally {
    db.close();
  }
}

export async function updateStoredPdf(
  id: string,
  patch: Partial<Omit<StoredPdfRecord, "id">>
): Promise<void> {
  const db = await openDatabase();

  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const getRequest = store.get(id);

      getRequest.onsuccess = () => {
        const existing = getRequest.result as StoredPdfRecord | undefined;
        if (!existing) {
          return;
        }
        store.put({ ...existing, ...patch, id });
      };
      getRequest.onerror = () =>
        reject(getRequest.error ?? new Error("Failed to read stored PDF"));

      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("Failed to update stored PDF"));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Updating stored PDF was aborted"));
    });
  } finally {
    db.close();
  }
}

export async function deleteStoredPdf(id: string): Promise<void> {
  const db = await openDatabase();

  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      store.delete(id);

      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("Failed to delete stored PDF"));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Deleting stored PDF was aborted"));
    });
  } finally {
    db.close();
  }
}
