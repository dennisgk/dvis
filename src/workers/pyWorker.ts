/// <reference lib="webworker" />

import { loadPyodide } from "pyodide";
import dvfsSource from "../py/dvfs.py?raw";
import dvreactSource from "../py/dvreact.py?raw";

type PyRequest =
  | { id: string; type: "init" }
  | { id: string; type: "run"; code: string; runId: string; blockId: string }
  | { id: string; type: "setRepo"; repo: string }
  | { id: string; type: "callMessage"; msgId: number; payload: any };

type PyResponse =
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
  | { id: string; ok: false; type: "error"; error: string };

declare const self: DedicatedWorkerGlobalScope;

let py: any | null = null;
let pyodidePromise: Promise<any> | null = null;
let currentRepo = "";
let mainReqId = 0;
const messageFns = new Map<number, any>();

function safeCloneValue(value: any) {
  try {
    structuredClone(value);
    return value;
  } catch {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      try {
        return String(value);
      } catch {
        return null;
      }
    }
  }
}

async function getRootDir(): Promise<FileSystemDirectoryHandle> {
  // @ts-ignore
  return await navigator.storage.getDirectory();
}

async function getReposDir(root: FileSystemDirectoryHandle) {
  return await root.getDirectoryHandle("repos", { create: false });
}

async function getRepoDir(repo: string): Promise<FileSystemDirectoryHandle> {
  const root = await getRootDir();
  const repos = await getReposDir(root);
  return await repos.getDirectoryHandle(repo, { create: false });
}

async function readFileFromRepo(repo: string, path: string): Promise<ArrayBuffer> {
  const repoDir = await getRepoDir(repo);
  const parts = path.split("/").filter(Boolean);
  const filename = parts.pop();
  if (!filename) throw new Error("Invalid path (no filename)");

  let dir = repoDir;
  for (const p of parts) {
    dir = await dir.getDirectoryHandle(p, { create: false });
  }
  const fileHandle = await dir.getFileHandle(filename, { create: false });
  const file = await fileHandle.getFile();
  return await file.arrayBuffer();
}

async function getDirFromRepo(
  repo: string,
  path: string,
): Promise<FileSystemDirectoryHandle> {
  const repoDir = await getRepoDir(repo);
  const parts = path.split("/").filter(Boolean);
  let dir = repoDir;
  for (const p of parts) {
    dir = await dir.getDirectoryHandle(p, { create: false });
  }
  return dir;
}

function normalizeMountPath(p: string) {
  if (!p) return "/";
  return p.startsWith("/") ? p : `/${p}`;
}

async function snapshotDirToPyFs(
  repo: string,
  srcDirPath: string,
  mountPath: string,
) {
  const baseDir = await getDirFromRepo(repo, srcDirPath);
  const baseMount = normalizeMountPath(mountPath);
  py.FS.mkdirTree(baseMount);

  const walk = async (
    dir: FileSystemDirectoryHandle,
    relPath: string,
  ) => {
    for await (const [name, handle] of (dir as any).entries()) {
      const childRel = relPath ? `${relPath}/${name}` : name;
      if (handle.kind === "directory") {
        const childMount = `${baseMount}/${childRel}`;
        py.FS.mkdirTree(childMount);
        await walk(handle as FileSystemDirectoryHandle, childRel);
      } else {
        const fileHandle = handle as FileSystemFileHandle;
        const file = await fileHandle.getFile();
        const buf = await file.arrayBuffer();
        const fullPath = `${baseMount}/${childRel}`;
        py.FS.mkdirTree(fullPath.split("/").slice(0, -1).join("/"));
        py.FS.writeFile(fullPath, new Uint8Array(buf));
      }
    }
  };

  await walk(baseDir, "");
}

async function ensurePy() {
  if (!pyodidePromise) {
    console.log("[py-worker] loadPyodide start");
    pyodidePromise = loadPyodide({
      indexURL: "https://cdn.jsdelivr.net/pyodide/v0.29.3/full/",
    });
    pyodidePromise
      .then(() => console.log("[py-worker] loadPyodide resolved"))
      .catch((e) => console.error("[py-worker] loadPyodide failed", e));
  }

  if (!py) {
    const timeoutMs = 20000;
    py = await Promise.race([
      pyodidePromise,
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error(`loadPyodide timeout after ${timeoutMs}ms`)),
          timeoutMs,
        ),
      ),
    ]);
    console.log("[py-worker] pyodide ready");
    try {
      await py.loadPackage(["matplotlib", "scipy", "numpy", "micropip", "h5py"]);
      console.log("[py-worker] default packages loaded");
    } catch (e) {
      console.error("[py-worker] default package load failed", e);
    }

    py.globals.set(
      "__dvfs_snapshot_file",
      async (srcPath: string, mountPath: string) => {
        const normSrc = srcPath.replace(/^\/+/, "");
        const normMount = normalizeMountPath(mountPath);
        try {
          const buf = await readFileFromRepo(currentRepo, normSrc);
          const parts = normMount.split("/").filter(Boolean);
          const filename = parts.pop();
          if (!filename) throw new Error("Invalid mount path");
          const dirPath = `/${parts.join("/")}`;
          if (dirPath !== "/") {
            py.FS.mkdirTree(dirPath);
          }
          const fullPath = dirPath === "/" ? `/${filename}` : `${dirPath}/${filename}`;
          const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
          py.FS.writeFile(fullPath, u8);
        } catch (e) {
          await snapshotDirToPyFs(currentRepo, normSrc, normMount);
        }
      },
    );
    py.globals.set("__dvreact_register_message", (fn: any) => {
      const id = (mainReqId += 1);
      let stored = fn;
      if (stored && typeof stored.copy === "function") {
        stored = stored.copy();
      }
      messageFns.set(id, stored);
      return id;
    });
    py.globals.set("__dvreact_call_message", async (id: number, payload: any) => {
      const fn = messageFns.get(id);
      if (!fn) throw new Error("message function not found");
      return await fn(payload);
    });
    py.globals.set("__dvreact_unregister_message", (id: number) => {
      const fn = messageFns.get(id);
      if (fn && typeof fn.destroy === "function") {
        try {
          fn.destroy();
        } catch {
          // ignore
        }
      }
      messageFns.delete(id);
    });
    py.globals.set("__dvreact_update_values", (cid: string, values: any) => {
      let v = values;
      if (v && typeof v.toJs === "function") {
        v = v.toJs({ dict_converter: Object.fromEntries });
      }
      self.postMessage({ type: "dvreactSet", cid, values: v });
    });
    const preload = `
import sys, types, importlib.util

def _load_module(name, source):
    mod = types.ModuleType(name)
    mod.__file__ = f"<pyodide:{name}>"
    mod.__package__ = name.rpartition(".")[0]
    mod.__spec__ = importlib.util.spec_from_loader(name, loader=None)
    sys.modules[name] = mod
    exec(source, mod.__dict__)
    return mod

_load_module("dvfs", ${JSON.stringify(dvfsSource)})
_load_module("dvreact", ${JSON.stringify(dvreactSource)})
import dvfs as _dvfs
_dvfs._set_snapshot(__dvfs_snapshot_file)
import dvreact as _dvreact
_dvreact._set_bridge(__dvreact_register_message, __dvreact_unregister_message, __dvreact_update_values)
_dvreact.__dvreact_call_message = __dvreact_call_message
_dvreact._set_out(__dvreact_out) if "__dvreact_out" in globals() else None
`;
    await py.runPythonAsync(preload);
  }

  return py;
}

self.onmessage = async (ev: MessageEvent<PyRequest>) => {
  const msg = ev.data as any;

  const post = (res: PyResponse, transfer?: Transferable[]) => {
    if (transfer) self.postMessage(res, transfer);
    else self.postMessage(res);
  };

  try {
    if (msg.type === "init") {
      console.log("[py-worker] init");
      await ensurePy();
      post({ id: msg.id, ok: true, type: "ready" });
      return;
    }

    if (msg.type === "setRepo") {
      currentRepo = msg.repo;
      post({ id: msg.id, ok: true, type: "ready" });
      return;
    }

    if (msg.type === "run") {
      await ensurePy();
      py.globals.set("__dvis_block_id", msg.blockId);
      const outputs: any[] = [];
      py.globals.set("__dvreact_out", (value: any) => {
        let v = value;
        if (v && typeof v.toJs === "function") {
          v = v.toJs({ dict_converter: Object.fromEntries });
        }
        const safe = safeCloneValue(v);
        outputs.push(safe);
        self.postMessage({ type: "pyOut", runId: msg.runId, value: safe });
      });
      await py.runPythonAsync("import dvreact; dvreact._set_out(__dvreact_out)");
      try {
        let result = await py.runPythonAsync(msg.code);
        if (result && typeof result.toJs === "function") {
          result = result.toJs({ dict_converter: Object.fromEntries });
        }
        result = safeCloneValue(result);
        post({
          id: msg.id,
          ok: true,
          type: "result",
          result,
          outputs,
        });
      } catch (e: any) {
        post({
          id: msg.id,
          ok: true,
          type: "result",
          result: null,
          outputs,
          error: e?.message ?? String(e),
        });
      }
      return;
    }

    if (msg.type === "callMessage") {
      await ensurePy();
      if (msg.msgId === -1 && msg.payload?.type === "dvreact.unmount") {
        try {
          await py.runPythonAsync(
            `import dvreact; dvreact._unmount(${JSON.stringify(
              msg.payload.cid,
            )})`,
          );
          post({ id: msg.id, ok: true, type: "result", result: null });
        } catch (e: any) {
          post({
            id: msg.id,
            ok: false,
            type: "error",
            error: e?.message ?? String(e),
          });
        }
        return;
      }
      const fn = messageFns.get(msg.msgId);
      if (!fn) throw new Error("message function not found");
      let payload: any = msg.payload;
      let payloadProxy: any = null;
      if (py.toPy) {
        payloadProxy = py.toPy(msg.payload);
        payload = payloadProxy;
      }
      let result = await fn(payload);
      if (payloadProxy && typeof payloadProxy.destroy === "function") {
        payloadProxy.destroy();
      }
      if (result && typeof result.toJs === "function") {
        result = result.toJs({ dict_converter: Object.fromEntries });
      }
      post({ id: msg.id, ok: true, type: "result", result });
      return;
    }

    post({
      id: (msg as any).id,
      ok: false,
      type: "error",
      error: `Unknown request type: ${(msg as any).type}`,
    });
  } catch (e: any) {
    post({ id: msg.id, ok: false, type: "error", error: e?.message ?? String(e) });
  }
};
