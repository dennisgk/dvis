import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type PyRunResult = {
  result: any;
  outputs?: any[];
  error?: string;
};

type PythonApi = {
  ready: boolean;
  runPython(
    code: string,
    runId: string,
    blockId: string,
    onOutput?: (value: any) => void,
  ): Promise<PyRunResult>;
  onDvreactUpdate: (handler: (cid: string, values: any) => void) => () => void;
  setRepo(repo: string): Promise<void>;
  callMessage(msgId: number, payload: any): Promise<any>;
  restart(): void;
};

type PyReq =
  | { id: string; type: "init" }
  | { id: string; type: "run"; code: string; runId: string; blockId: string }
  | { id: string; type: "setRepo"; repo: string }
  | { id: string; type: "callMessage"; msgId: number; payload: any };

type PyRes =
  | { id: string; ok: true; type: "ready" }
  | {
      id: string;
      ok: true;
      type: "result";
      result: any;
      outputs?: any[];
      error?: string;
    }
  | { type: "pyOut"; runId: string; value: any }
  | { type: "dvreactSet"; cid: string; values: any }
  | { id: string; ok: false; type: "error"; error: string }
  ;

const PythonRunnerContext = createContext<PythonApi | null>(null);

function uuid(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function PythonRunnerProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [ready, setReady] = useState(false);
  const [workerKey, setWorkerKey] = useState(0);

  const worker = useMemo(
    () =>
      new Worker(new URL("../workers/pyWorker.ts", import.meta.url), {
        type: "module",
      }),
    [workerKey],
  );

  const pending = useRef(
    new Map<string, { resolve: (v: any) => void; reject: (e: any) => void }>(),
  );
  const outputHandlers = useRef(new Map<string, (value: any) => void>());
  const dvreactHandlers = useRef(
    new Set<(cid: string, values: any) => void>(),
  );
  useEffect(() => {
    worker.onerror = (ev) => {
      console.error("[py-worker] error", ev);
      setReady(false);
    };
    worker.onmessageerror = (ev) => {
      console.error("[py-worker] message error", ev);
      setReady(false);
    };

    worker.onmessage = async (ev: MessageEvent<PyRes>) => {
      const msg = ev.data;

      if (msg.type === "pyOut") {
        const handler = outputHandlers.current.get(msg.runId);
        if (handler) handler(msg.value);
        return;
      }
      if (msg.type === "dvreactSet") {
        dvreactHandlers.current.forEach((fn) => fn(msg.cid, msg.values));
        return;
      }

      if (msg.type === "ready" && msg.ok) {
        setReady(true);
        const p = pending.current.get(msg.id);
        if (p) {
          pending.current.delete(msg.id);
          p.resolve(true);
        }
        return;
      }

      if (msg.type === "result") {
        const p = pending.current.get(msg.id);
        if (!p) return;
        pending.current.delete(msg.id);
        if (msg.ok) p.resolve(msg as any);
        else p.reject(new Error((msg as any).error));
        return;
      }

      if (msg.type === "error") {
        const p = pending.current.get(msg.id);
        if (p) {
          pending.current.delete(msg.id);
          p.reject(new Error(msg.error));
          return;
        }
        return;
      }
    };

    const initId = uuid();
    pending.current.set(initId, { resolve: () => {}, reject: () => {} });
    worker.postMessage({ id: initId, type: "init" } satisfies PyReq);

    return () => worker.terminate();
  }, [worker]);

  const call = (req: Omit<PyReq, "id">, transfer?: Transferable[]) => {
    const id = uuid();
    const full = { ...req, id } as PyReq;

    return new Promise<any>((resolve, reject) => {
      pending.current.set(id, { resolve, reject });
      if (transfer) worker.postMessage(full, transfer);
      else worker.postMessage(full);
    });
  };

  const api: PythonApi = {
    ready,
    async runPython(
      code: string,
      runId: string,
      blockId: string,
      onOutput?: (value: any) => void,
    ) {
      if (!ready) throw new Error("Pyodide not ready yet");
      if (onOutput) outputHandlers.current.set(runId, onOutput);
      try {
        const res = (await call({
          type: "run",
          code,
          runId,
          blockId,
        } as any)) as PyRunResult;
        return res;
      } finally {
        outputHandlers.current.delete(runId);
      }
    },
    onDvreactUpdate(handler) {
      dvreactHandlers.current.add(handler);
      return () => dvreactHandlers.current.delete(handler);
    },
    async setRepo(repo: string) {
      if (!ready) throw new Error("Pyodide not ready yet");
      await call({ type: "setRepo", repo } as any);
    },
    async callMessage(msgId: number, payload: any) {
      if (!ready) throw new Error("Pyodide not ready yet");
      const res = (await call({ type: "callMessage", msgId, payload } as any)) as PyRunResult;
      return res.result;
    },
    restart() {
      setReady(false);
      setWorkerKey((k) => k + 1);
    },
  };

  return (
    <PythonRunnerContext.Provider value={api}>
      {children}
    </PythonRunnerContext.Provider>
  );
}

export function usePythonRunner() {
  const ctx = useContext(PythonRunnerContext);
  if (!ctx)
    throw new Error("usePythonRunner must be used within PythonRunnerProvider");
  return ctx;
}
