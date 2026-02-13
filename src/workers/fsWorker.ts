/// <reference lib="webworker" />

type FSRequest =
  | { id: string; type: "listRepos" }
  | { id: string; type: "createRepo"; name: string }
  | { id: string; type: "deleteRepo"; name: string }
  | { id: string; type: "renameRepo"; oldName: string; newName: string }
  | { id: string; type: "listTree"; repo: string }
  | { id: string; type: "createFile"; repo: string; path: string }
  | { id: string; type: "createFolder"; repo: string; path: string }
  | { id: string; type: "deletePath"; repo: string; path: string }
  | { id: string; type: "renamePath"; repo: string; path: string; newName: string }
  | { id: string; type: "writeFile"; repo: string; path: string; data: ArrayBuffer }
  | { id: string; type: "readFile"; repo: string; path: string };

type FSResponse =
  | { id: string; ok: true; result?: any }
  | { id: string; ok: false; error: string };

declare const self: DedicatedWorkerGlobalScope;

async function getRootDir(): Promise<FileSystemDirectoryHandle> {
  // OPFS root
  // @ts-ignore
  return await navigator.storage.getDirectory();
}

async function getReposDir(root: FileSystemDirectoryHandle) {
  return await root.getDirectoryHandle("repos", { create: true });
}

async function listDirNames(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const out: string[] = [];
  for await (const [name, handle] of (dir as any).entries()) {
    if (handle.kind === "directory") out.push(name);
  }
  return out;
}

async function removeDirRecursive(dir: FileSystemDirectoryHandle) {
  for await (const [name, handle] of (dir as any).entries()) {
    if (handle.kind === "file") {
      await dir.removeEntry(name);
    } else {
      await removeDirRecursive(handle);
      await dir.removeEntry(name, { recursive: true });
    }
  }
}

async function copyDirRecursive(
  src: FileSystemDirectoryHandle,
  dst: FileSystemDirectoryHandle
) {
  for await (const [name, handle] of (src as any).entries()) {
    if (handle.kind === "file") {
      const srcFileHandle = handle as FileSystemFileHandle;
      const file = await srcFileHandle.getFile();
      const buf = await file.arrayBuffer();
      const dstFileHandle = await dst.getFileHandle(name, { create: true });
      const writable = await dstFileHandle.createWritable();
      await writable.write(buf);
      await writable.close();
    } else {
      const srcChild = handle as FileSystemDirectoryHandle;
      const dstChild = await dst.getDirectoryHandle(name, { create: true });
      await copyDirRecursive(srcChild, dstChild);
    }
  }
}

async function ensureRepoDir(repoName: string): Promise<FileSystemDirectoryHandle> {
  const root = await getRootDir();
  const repos = await getReposDir(root);
  return await repos.getDirectoryHandle(repoName, { create: true });
}

async function getRepoDir(repoName: string): Promise<FileSystemDirectoryHandle> {
  const root = await getRootDir();
  const repos = await getReposDir(root);
  return await repos.getDirectoryHandle(repoName, { create: false });
}

async function writeFileToRepo(repo: string, path: string, data: ArrayBuffer) {
  const repoDir = await ensureRepoDir(repo);
  const parts = path.split("/").filter(Boolean);
  const filename = parts.pop();
  if (!filename) throw new Error("Invalid path (no filename)");

  let dir = repoDir;
  for (const p of parts) {
    dir = await dir.getDirectoryHandle(p, { create: true });
  }

  const fileHandle = await dir.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(data);
  await writable.close();
}

async function ensureDirPath(
  repo: string,
  path: string
): Promise<FileSystemDirectoryHandle> {
  const repoDir = await ensureRepoDir(repo);
  const parts = path.split("/").filter(Boolean);
  let dir = repoDir;
  for (const p of parts) {
    dir = await dir.getDirectoryHandle(p, { create: true });
  }
  return dir;
}

async function getDirPath(
  repo: string,
  path: string
): Promise<FileSystemDirectoryHandle> {
  const repoDir = await getRepoDir(repo);
  const parts = path.split("/").filter(Boolean);
  let dir = repoDir;
  for (const p of parts) {
    dir = await dir.getDirectoryHandle(p, { create: false });
  }
  return dir;
}

async function createEmptyFile(repo: string, path: string) {
  const parts = path.split("/").filter(Boolean);
  const filename = parts.pop();
  if (!filename) throw new Error("Invalid path (no filename)");
  const dir = await ensureDirPath(repo, parts.join("/"));
  const fileHandle = await dir.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(new Uint8Array());
  await writable.close();
}

async function createFolder(repo: string, path: string) {
  await ensureDirPath(repo, path);
}

async function deletePath(repo: string, path: string) {
  const parts = path.split("/").filter(Boolean);
  const name = parts.pop();
  if (!name) throw new Error("Invalid path");
  const dir = await getDirPath(repo, parts.join("/"));
  await dir.removeEntry(name, { recursive: true });
}

async function renamePath(repo: string, path: string, newName: string) {
  const parts = path.split("/").filter(Boolean);
  const name = parts.pop();
  if (!name) throw new Error("Invalid path");
  const parentPath = parts.join("/");
  const parentDir = await getDirPath(repo, parentPath);

  try {
    const srcDir = await parentDir.getDirectoryHandle(name, { create: false });
    const dstDir = await parentDir.getDirectoryHandle(newName, { create: true });
    await copyDirRecursive(srcDir, dstDir);
    await removeDirRecursive(srcDir);
    await parentDir.removeEntry(name, { recursive: true });
    return;
  } catch {
    // not a directory, fall through to file
  }

  const srcFile = await parentDir.getFileHandle(name, { create: false });
  const file = await srcFile.getFile();
  const buf = await file.arrayBuffer();
  const dstFile = await parentDir.getFileHandle(newName, { create: true });
  const writable = await dstFile.createWritable();
  await writable.write(buf);
  await writable.close();
  await parentDir.removeEntry(name);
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

type TreeNode = {
  id: string;
  name: string;
  kind: "file" | "dir";
  children?: TreeNode[];
};

function sortNodes(a: TreeNode, b: TreeNode) {
  if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
}

async function buildTree(
  dir: FileSystemDirectoryHandle,
  rootPath: string
): Promise<TreeNode[]> {
  const out: TreeNode[] = [];

  for await (const [name, handle] of (dir as any).entries()) {
    if (handle.kind === "directory") {
      const childDir = handle as FileSystemDirectoryHandle;
      const childPath = rootPath ? `${rootPath}/${name}` : name;
      const children = await buildTree(childDir, childPath);
      out.push({
        id: childPath,
        name,
        kind: "dir",
        children,
      });
    } else {
      const filePath = rootPath ? `${rootPath}/${name}` : name;
      out.push({ id: filePath, name, kind: "file" });
    }
  }

  out.sort(sortNodes);
  return out;
}

async function handleRequest(
  msg: FSRequest,
  reply: (res: FSResponse, transfer?: Transferable[]) => void,
) {
  try {
    if (msg.type === "listRepos") {
      const root = await getRootDir();
      const repos = await getReposDir(root);
      const names = await listDirNames(repos);
      reply({ id: msg.id, ok: true, result: names });
      return;
    }

    if (msg.type === "createRepo") {
      await ensureRepoDir(msg.name);
      reply({ id: msg.id, ok: true });
      return;
    }

    if (msg.type === "deleteRepo") {
      const root = await getRootDir();
      const repos = await getReposDir(root);
      // removeEntry with recursive is not universally consistent, so we do our own cleanup
      const dir = await repos.getDirectoryHandle(msg.name, { create: false });
      await removeDirRecursive(dir);
      await repos.removeEntry(msg.name, { recursive: true });
      reply({ id: msg.id, ok: true });
      return;
    }

    if (msg.type === "renameRepo") {
      if (msg.oldName === msg.newName) {
        reply({ id: msg.id, ok: true });
        return;
      }

      const root = await getRootDir();
      const repos = await getReposDir(root);

      // OPFS doesn't have a true rename/move; copy then delete.
      const src = await repos.getDirectoryHandle(msg.oldName, { create: false });
      const dst = await repos.getDirectoryHandle(msg.newName, { create: true });

      await copyDirRecursive(src, dst);
      await removeDirRecursive(src);
      await repos.removeEntry(msg.oldName, { recursive: true });

      reply({ id: msg.id, ok: true });
      return;
    }

    if (msg.type === "writeFile") {
      await writeFileToRepo(msg.repo, msg.path, msg.data);
      reply({ id: msg.id, ok: true });
      return;
    }

    if (msg.type === "readFile") {
      const buf = await readFileFromRepo(msg.repo, msg.path);
      reply({ id: msg.id, ok: true, result: buf }, [buf]);
      return;
    }

    if (msg.type === "createFile") {
      await createEmptyFile(msg.repo, msg.path);
      reply({ id: msg.id, ok: true });
      return;
    }

    if (msg.type === "createFolder") {
      await createFolder(msg.repo, msg.path);
      reply({ id: msg.id, ok: true });
      return;
    }

    if (msg.type === "deletePath") {
      await deletePath(msg.repo, msg.path);
      reply({ id: msg.id, ok: true });
      return;
    }

    if (msg.type === "renamePath") {
      await renamePath(msg.repo, msg.path, msg.newName);
      reply({ id: msg.id, ok: true });
      return;
    }

    if (msg.type === "listTree") {
      const repoDir = await getRepoDir(msg.repo);
      const tree = await buildTree(repoDir, "");
      reply({ id: msg.id, ok: true, result: tree });
      return;
    }

    reply({
      id: (msg as any).id,
      ok: false,
      error: `Unknown request type: ${(msg as any).type}`,
    });
  } catch (e: any) {
    reply({ id: msg.id, ok: false, error: e?.message ?? String(e) });
  }
}

self.onmessage = (ev: MessageEvent<any>) => {
  const msg = ev.data as any;
  const reply = (res: FSResponse, transfer?: Transferable[]) => {
    if (transfer) self.postMessage(res, transfer);
    else self.postMessage(res);
  };

  handleRequest(msg as FSRequest, reply);
};
