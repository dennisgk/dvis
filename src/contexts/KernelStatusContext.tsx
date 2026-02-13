import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import { usePythonRunner } from "./PythonRunnerContext";

type BlockInfo = {
  id: string;
  type: "markdown" | "python";
  label: string;
};

type KernelStatusApi = {
  running: string[];
  queued: string[];
  blockInfo: Record<string, BlockInfo>;
  enqueue: (id: string) => void;
  start: (id: string) => void;
  finish: (id: string) => void;
  setBlockInfo: (info: BlockInfo) => void;
  clearBlockInfo: (id: string) => void;
  reset: () => void;
  restart: () => void;
  version: number;
};

const KernelStatusContext = createContext<KernelStatusApi | null>(null);

export function KernelStatusProvider({ children }: { children: React.ReactNode }) {
  const py = usePythonRunner();
  const [running, setRunning] = useState<string[]>([]);
  const [queued, setQueued] = useState<string[]>([]);
  const [blockInfo, setBlockInfoState] = useState<Record<string, BlockInfo>>({});
  const [version, setVersion] = useState(0);

  const enqueue = useCallback(
    (id: string) => {
      setQueued((prev) =>
        prev.includes(id) || running.includes(id) ? prev : [...prev, id],
      );
    },
    [running],
  );

  const start = useCallback((id: string) => {
    setQueued((prev) => prev.filter((x) => x !== id));
    setRunning((prev) => (prev.includes(id) ? prev : [...prev, id]));
  }, []);

  const finish = useCallback((id: string) => {
    setRunning((prev) => prev.filter((x) => x !== id));
  }, []);

  const setBlockInfo = useCallback((info: BlockInfo) => {
    setBlockInfoState((prev) => {
      const existing = prev[info.id];
      if (
        existing &&
        existing.label === info.label &&
        existing.type === info.type
      ) {
        return prev;
      }
      return { ...prev, [info.id]: info };
    });
  }, []);

  const clearBlockInfo = useCallback((id: string) => {
    setBlockInfoState((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const reset = useCallback(() => {
    setRunning([]);
    setQueued([]);
    setVersion((v) => v + 1);
  }, []);

  const restart = useCallback(() => {
    reset();
    py.restart();
  }, [reset, py]);

  const api = useMemo<KernelStatusApi>(
    () => ({
      running,
      queued,
      blockInfo,
      enqueue,
      start,
      finish,
      setBlockInfo,
      clearBlockInfo,
      reset,
      restart,
      version,
    }),
    [
      running,
      queued,
      blockInfo,
      enqueue,
      start,
      finish,
      setBlockInfo,
      clearBlockInfo,
      reset,
      restart,
      version,
    ],
  );

  return (
    <KernelStatusContext.Provider value={api}>
      {children}
    </KernelStatusContext.Provider>
  );
}

export function useKernelStatus() {
  const ctx = useContext(KernelStatusContext);
  if (!ctx) {
    throw new Error("useKernelStatus must be used within KernelStatusProvider");
  }
  return ctx;
}
