import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";

type FSApi = {
  listRepos(): Promise<string[]>;
  createRepo(name: string): Promise<void>;
  renameRepo(oldName: string, newName: string): Promise<void>;
  deleteRepo(name: string): Promise<void>;
  writeFile(repo: string, path: string, data: ArrayBuffer): Promise<void>;
  readFile(repo: string, path: string): Promise<ArrayBuffer>;
  listTree(repo: string): Promise<any[]>;
  createFile(repo: string, path: string): Promise<void>;
  createFolder(repo: string, path: string): Promise<void>;
  deletePath(repo: string, path: string): Promise<void>;
  renamePath(repo: string, path: string, newName: string): Promise<void>;
};

type FSWorkerRequest =
  | { id: string; type: "listRepos" }
  | { id: string; type: "createRepo"; name: string }
  | { id: string; type: "deleteRepo"; name: string }
  | { id: string; type: "renameRepo"; oldName: string; newName: string }
  | { id: string; type: "listTree"; repo: string }
  | { id: string; type: "createFile"; repo: string; path: string }
  | { id: string; type: "createFolder"; repo: string; path: string }
  | { id: string; type: "deletePath"; repo: string; path: string }
  | { id: string; type: "renamePath"; repo: string; path: string; newName: string }
  | {
      id: string;
      type: "writeFile";
      repo: string;
      path: string;
      data: ArrayBuffer;
    }
  | { id: string; type: "readFile"; repo: string; path: string };

type FSWorkerResponse =
  | { id: string; ok: true; result?: any }
  | { id: string; ok: false; error: string };

const FileSystemContext = createContext<FSApi | null>(null);

function uuid(): string {
  // good enough for request ids
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function FileSystemProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const worker = useMemo(
    () =>
      new Worker(new URL("../workers/fsWorker.ts", import.meta.url), {
        type: "module",
      }),
    [],
  );

  const pending = useRef(
    new Map<string, { resolve: (v: any) => void; reject: (e: any) => void }>(),
  );

  useEffect(() => {
    worker.onmessage = (ev: MessageEvent<FSWorkerResponse>) => {
      const msg = ev.data;
      const p = pending.current.get(msg.id);
      if (!p) return;
      pending.current.delete(msg.id);

      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error));
    };

    return () => worker.terminate();
  }, [worker]);

  const call = (
    req: Omit<FSWorkerRequest, "id">,
    transfer?: Transferable[],
  ) => {
    const id = uuid();
    const full = { ...req, id } as FSWorkerRequest;
    return new Promise<any>((resolve, reject) => {
      pending.current.set(id, { resolve, reject });
      if (transfer) worker.postMessage(full, transfer);
      else worker.postMessage(full);
    });
  };

  const api: FSApi = {
    async listRepos() {
      return await call({ type: "listRepos" });
    },
    async createRepo(name) {
      await call({ type: "createRepo", name } as any);
    },
    async renameRepo(oldName, newName) {
      await call({ type: "renameRepo", oldName, newName } as any);
    },
    async deleteRepo(name) {
      await call({ type: "deleteRepo", name } as any);
    },
    async writeFile(repo, path, data) {
      // transfer ownership of the ArrayBuffer
      await call({ type: "writeFile", repo, path, data } as any, [data]);
    },
    async readFile(repo, path) {
      const buf = await call({ type: "readFile", repo, path } as any);
      return buf as ArrayBuffer;
    },
    async listTree(repo) {
      return await call({ type: "listTree", repo } as any);
    },
    async createFile(repo, path) {
      await call({ type: "createFile", repo, path } as any);
    },
    async createFolder(repo, path) {
      await call({ type: "createFolder", repo, path } as any);
    },
    async deletePath(repo, path) {
      await call({ type: "deletePath", repo, path } as any);
    },
    async renamePath(repo, path, newName) {
      await call({ type: "renamePath", repo, path, newName } as any);
    },
  };

  return (
    <FileSystemContext.Provider value={api}>
      {children}
    </FileSystemContext.Provider>
  );
}

export function useFileSystem() {
  const ctx = useContext(FileSystemContext);
  if (!ctx)
    throw new Error("useFileSystem must be used within FileSystemProvider");
  return ctx;
}
