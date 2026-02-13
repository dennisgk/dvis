import React, { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Tree, type NodeRendererProps } from "react-arborist";
import { ArrowLeft, File, Folder, FolderOpen, MoreVertical } from "lucide-react";
import { Modal, Button, Form, Dropdown } from "react-bootstrap";
import { useFileSystem } from "../contexts/FileSystemContext";
import RepoFileViewer, {
  type RepoFileViewerHandle,
} from "../components/RepoFileViewer";
import { usePythonRunner } from "../contexts/PythonRunnerContext";
import {
  KernelStatusProvider,
  useKernelStatus,
} from "../contexts/KernelStatusContext";
import JSZip from "jszip";

type FileNode = {
  id: string;
  name: string;
  kind: "file" | "dir";
  children?: FileNode[];
};

const SIDEBAR_WIDTH_KEY = "repo.sidebar.width";
const SIDEBAR_MIN = 240;
const SIDEBAR_MAX = 560;
const OPEN_STATE_KEY_PREFIX = "repo.openState.";
const LEAVE_PROMPT = "Changes you made may not be saved.";
const SIDEBAR_TAB_KEY_PREFIX = "repo.sidebar.tab.";

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

function FileTreeNode({
  node,
  style,
  dragHandle,
  onContextMenu,
  onToggle,
}: NodeRendererProps<FileNode> & {
  onContextMenu: (ev: React.MouseEvent, nodeId: string) => void;
  onToggle: (nodeId: string, nextOpen: boolean) => void;
}) {
  const data = node.data;
  const isOpen = node.isOpen;
  return (
    <div
      style={{ ...style }}
      className={`d-flex align-items-center gap-2 px-2 text-truncate repo-tree-row ${
        node.isSelected ? "repo-tree-row-selected" : ""
      }`}
      ref={dragHandle}
      onContextMenu={(e) => onContextMenu(e, node.id)}
      onDoubleClick={() => {
        if (data.kind === "dir") {
          const next = !node.isOpen;
          node.toggle();
          onToggle(node.id, next);
        }
      }}
    >
      <div
        className="d-flex align-items-center gap-2 text-truncate"
        style={{ marginLeft: node.level * 16 }}
      >
        {data.kind === "dir" ? (
          isOpen ? (
            <FolderOpen size={16} className="text-secondary repo-tree-icon" />
          ) : (
            <Folder size={16} className="text-secondary repo-tree-icon" />
          )
        ) : (
          <File size={16} className="text-secondary repo-tree-icon" />
        )}
        <span className="text-truncate">{data.name}</span>
      </div>
    </div>
  );
}

function RepoLayout() {
  const fs = useFileSystem();
  const py = usePythonRunner();
  const params = useParams();
  const navigate = useNavigate();
  const repoName = decodeURIComponent(params.name ?? "Repository");

  const [sidebarWidth, setSidebarWidth] = useState(320);

  const widthRef = useRef(sidebarWidth);
  useEffect(() => {
    widthRef.current = sidebarWidth;
  }, [sidebarWidth]);

  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  const draggingRef = useRef(false);

  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    targetId: string | null;
  } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<FileNode | null>(null);
  const [tree, setTree] = useState<FileNode[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [createFileOpen, setCreateFileOpen] = useState(false);
  const [createFolderOpen, setCreateFolderOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [renameValue, setRenameValue] = useState("");
  const [actionTargetId, setActionTargetId] = useState<string | null>(null);
  const editorRef = useRef<RepoFileViewerHandle | null>(null);
  const [openState, setOpenState] = useState<Record<string, boolean>>({});
  const [openStateLoaded, setOpenStateLoaded] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [sidebarTab, setSidebarTab] = useState<"source" | "kernel">("source");
  const kernel = useKernelStatus();

  function confirmLeave(): boolean {
    if (!editorRef.current?.hasDirty()) return true;
    return window.confirm(LEAVE_PROMPT);
  }

  function findNodeById(nodes: FileNode[], id: string | null): FileNode | null {
    if (!id) return null;
    for (const n of nodes) {
      if (n.id === id) return n;
      if (n.children?.length) {
        const hit = findNodeById(n.children, id);
        if (hit) return hit;
      }
    }
    return null;
  }

  const treeContainerRef = useRef<HTMLDivElement | null>(null);
  const [treeHeight, setTreeHeight] = useState(300);

  useEffect(() => {
    const el = treeContainerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setTreeHeight(el.clientHeight));
    ro.observe(el);
    setTreeHeight(el.clientHeight);
    return () => ro.disconnect();
  }, [sidebarTab]);

  useEffect(() => {
    function onGlobalClick() {
      if (menu) setMenu(null);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setMenu(null);
    }
    function onGlobalMouseDown(e: MouseEvent) {
      if (!menuRef.current) {
        setMenu(null);
        return;
      }
      if (menuRef.current.contains(e.target as Node)) return;
      setMenu(null);
    }
    window.addEventListener("click", onGlobalClick);
    window.addEventListener("mousedown", onGlobalMouseDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", onGlobalClick);
      window.removeEventListener("mousedown", onGlobalMouseDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  async function refreshTree() {
    try {
      const data = await fs.listTree(repoName);
      setTree(data as FileNode[]);
    } catch (e: any) {
      setTree([]);
      setError(e?.message ?? String(e));
    }
  }

  useEffect(() => {
    let live = true;
    fs.listTree(repoName)
      .then((data) => {
        if (!live) return;
        setTree(data as FileNode[]);
      })
      .catch(() => {
        if (!live) return;
        setTree([]);
      });
    return () => {
      live = false;
    };
  }, [fs, repoName]);

  useEffect(() => {
    if (!py.ready) return;
    py.setRepo(repoName).catch(() => {});
  }, [py.ready, repoName]);

  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (!editorRef.current?.hasDirty()) return;
      e.preventDefault();
      e.returnValue = LEAVE_PROMPT;
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);

  useEffect(() => {
    if (!openStateLoaded) return;
    localStorage.setItem(
      `${OPEN_STATE_KEY_PREFIX}${repoName}`,
      JSON.stringify(openState),
    );
  }, [openState, repoName, openStateLoaded]);

  useEffect(() => {
    const raw = localStorage.getItem(`${OPEN_STATE_KEY_PREFIX}${repoName}`);
    if (!raw) {
      setOpenState({});
      setOpenStateLoaded(true);
      return;
    }
    try {
      const parsed = JSON.parse(raw) as Record<string, boolean>;
      setOpenState(parsed && typeof parsed === "object" ? parsed : {});
    } catch {
      setOpenState({});
    } finally {
      setOpenStateLoaded(true);
    }
  }, [repoName]);


  useEffect(() => {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    const parsed = raw ? Number.parseInt(raw, 10) : NaN;
    if (Number.isFinite(parsed)) {
      const clamped = clamp(parsed, SIDEBAR_MIN, SIDEBAR_MAX);
      widthRef.current = clamped;
      setSidebarWidth(clamped);
    } else {
      const fallback = clamp(320, SIDEBAR_MIN, SIDEBAR_MAX);
      widthRef.current = fallback;
      setSidebarWidth(fallback);
    }
  }, []);

  useEffect(() => {
    const raw = localStorage.getItem(`${SIDEBAR_TAB_KEY_PREFIX}${repoName}`);
    if (raw === "kernel" || raw === "source") {
      setSidebarTab(raw);
    }
  }, [repoName]);

  useEffect(() => {
    localStorage.setItem(`${SIDEBAR_TAB_KEY_PREFIX}${repoName}`, sidebarTab);
  }, [sidebarTab, repoName]);

  function onMouseDown(e: React.MouseEvent<HTMLDivElement>) {
    dragRef.current = { startX: e.clientX, startW: widthRef.current };
    draggingRef.current = true;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    e.preventDefault();
  }

  useEffect(() => {
    function onMove(ev: MouseEvent) {
      if (!draggingRef.current || !dragRef.current) return;
      const next = dragRef.current.startW + (ev.clientX - dragRef.current.startX);
      const clamped = clamp(next, SIDEBAR_MIN, SIDEBAR_MAX);
      widthRef.current = clamped;
      setSidebarWidth(clamped);
    }

    function onUp() {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      dragRef.current = null;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(widthRef.current));
    }

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  function onContextMenu(e: React.MouseEvent, targetId: string | null) {
    e.preventDefault();
    e.stopPropagation();
    if (targetId) {
      setSelectedId(targetId);
      setSelectedNode(findNodeById(tree, targetId));
    }
    setMenu({ x: e.clientX, y: e.clientY, targetId });
  }

  function getTargetDir(targetId: string | null): string {
    if (!targetId) return "";
    const node = findNodeById(tree, targetId);
    if (!node) return "";
    if (node.kind === "dir") return node.id;
    const parts = node.id.split("/").filter(Boolean);
    parts.pop();
    return parts.join("/");
  }

  async function handleCreateFile() {
    const base = getTargetDir(actionTargetId);
    const name = newName.trim();
    if (!name) return;
    if (!name.endsWith(".dvis") && !name.endsWith(".jsx") && !name.endsWith(".py")) {
      setError("Files must end with .dvis, .jsx, or .py");
      return;
    }
    setError(null);
    setBusy("Creating file...");
    try {
      const path = base ? `${base}/${name}` : name;
      await fs.createFile(repoName, path);
      setCreateFileOpen(false);
      setNewName("");
      setActionTargetId(null);
      await refreshTree();
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(null);
    }
  }

  async function handleCreateFolder() {
    const base = getTargetDir(actionTargetId);
    const name = newName.trim();
    if (!name) return;
    setError(null);
    setBusy("Creating folder...");
    try {
      const path = base ? `${base}/${name}` : name;
      await fs.createFolder(repoName, path);
      setCreateFolderOpen(false);
      setNewName("");
      setActionTargetId(null);
      await refreshTree();
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(null);
    }
  }

  async function handleDelete() {
    if (!selectedNode) return;
    setError(null);
    setBusy("Deleting...");
    try {
      await fs.deletePath(repoName, selectedNode.id);
      setDeleteOpen(false);
      setSelectedId(null);
      setSelectedNode(null);
      setActionTargetId(null);
      editorRef.current?.closeFile(selectedNode.id);
      await refreshTree();
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(null);
    }
  }

  async function handleRename() {
    if (!selectedNode) return;
    const name = renameValue.trim();
    if (!name || name === selectedNode.name) {
      setRenameOpen(false);
      return;
    }
    setError(null);
    setBusy("Renaming...");
    try {
      await fs.renamePath(repoName, selectedNode.id, name);
      setRenameOpen(false);
      setRenameValue("");
      setActionTargetId(null);
      editorRef.current?.closeFile(selectedNode.id);
      await refreshTree();
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(null);
    }
  }

  async function handleExport() {
    setError(null);
    setBusy("Exporting...");
    try {
      const tree = await fs.listTree(repoName);
      const zip = new JSZip();
      const files: string[] = [];

      const walk = (nodes: FileNode[]) => {
        for (const n of nodes) {
          if (n.kind === "dir") {
            if (n.children?.length) walk(n.children);
          } else {
            files.push(n.id);
          }
        }
      };

      walk(tree as FileNode[]);

      for (const path of files) {
        const buf = await fs.readFile(repoName, path);
        zip.file(path, buf);
      }

      const blob = await zip.generateAsync({ type: "blob" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${repoName}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(null);
    }
  }

  async function handleUploadFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const base = getTargetDir(actionTargetId);
    setError(null);
    setBusy("Uploading file...");
    try {
      const path = base ? `${base}/${file.name}` : file.name;
      const buf = await file.arrayBuffer();
      await fs.writeFile(repoName, path, buf);
      setActionTargetId(null);
      await refreshTree();
    } catch (err: any) {
      setError(err?.message ?? String(err));
    } finally {
      setBusy(null);
      if (uploadInputRef.current) uploadInputRef.current.value = "";
    }
  }

  function onSelectNode(node: FileNode) {
    setSelectedId(node.id);
    setSelectedNode(node);
    if (node.kind === "file") {
      editorRef.current?.openFile({ id: node.id, name: node.name });
    }
  }

  return (
    <div className="d-flex" style={{ height: "100vh", overflow: "hidden" }}>
      <div
        className="position-relative d-flex flex-column"
        style={{
          width: sidebarWidth,
          flex: `0 0 ${sidebarWidth}px`,
          minWidth: SIDEBAR_MIN,
          maxWidth: SIDEBAR_MAX,
          background: "#10151d",
        }}
        onContextMenu={(e) => onContextMenu(e, null)}
      >
        <div
          className="d-flex align-items-center justify-content-between px-2 py-2"
          style={{ borderBottom: "1px solid #263242" }}
        >
          <div className="d-flex align-items-center gap-2 text-light text-truncate">
            <button
              className="btn btn-sm btn-dark border-0 p-0 repo-header-btn"
              onClick={() => {
                if (!confirmLeave()) return;
                navigate("/");
              }}
              aria-label="Back"
            >
              <ArrowLeft size={16} />
            </button>
            <span className="text-truncate">{repoName}</span>
          </div>
          <Dropdown align="end">
            <Dropdown.Toggle
              variant="dark"
              className="border-0 p-0 repo-header-btn repo-ellipsis-toggle"
              bsPrefix="dropdown-toggle"
              aria-label="Repo menu"
            >
              <MoreVertical size={16} />
            </Dropdown.Toggle>
            <Dropdown.Menu className="dropdown-menu-dark">
              <Dropdown.Item onClick={handleExport}>Export</Dropdown.Item>
              <Dropdown.Item onClick={() => kernel.restart()}>
                Restart Pyodide
              </Dropdown.Item>
            </Dropdown.Menu>
          </Dropdown>
        </div>

        <div
          className="px-2 pt-2"
          style={{ borderBottom: "1px solid #263242" }}
        >
          <style>{`
            .sidebar-tab-btn {
              border: 1px solid #1f2835;
              background: #0f1622;
              color: #c8d1df;
              border-radius: 6px;
              font-size: 0.8rem;
              padding: 4px 8px;
            }
            .sidebar-tab-btn.active {
              background: #1a2230;
              color: #ffffff;
              border-color: #243047;
            }
          `}</style>
          <div className="d-flex gap-2 mb-2">
            <button
              type="button"
              className={`sidebar-tab-btn ${
                sidebarTab === "source" ? "active" : ""
              }`}
              onClick={() => setSidebarTab("source")}
            >
              Source
            </button>
            <button
              type="button"
              className={`sidebar-tab-btn ${
                sidebarTab === "kernel" ? "active" : ""
              }`}
              onClick={() => setSidebarTab("kernel")}
            >
              Kernel
            </button>
          </div>
        </div>

        <div
          className="flex-grow-1"
          style={{ minHeight: 0, overflow: "hidden" }}
          onContextMenu={(e) => onContextMenu(e, null)}
        >
          {sidebarTab === "source" ? (
            <div
              ref={treeContainerRef}
              style={{ height: "100%", overflow: "hidden" }}
            >
              {openStateLoaded && (
                <Tree
                  key={repoName}
                  data={tree}
                  width={sidebarWidth}
                  height={treeHeight}
                  rowHeight={28}
                  indent={0}
                  initialOpenState={openState}
                  onToggle={(id) =>
                    setOpenState((prev) => ({ ...prev, [id]: !prev[id] }))
                  }
                  selection={selectedId ?? undefined}
                  onSelect={(nodes) => {
                    const first = nodes[0];
                    if (!first) {
                      setSelectedId(null);
                      setSelectedNode(null);
                      return;
                    }
                    onSelectNode(first.data as FileNode);
                  }}
                >
                  {(props) => (
                    <FileTreeNode
                      {...props}
                      onContextMenu={(e, id) => onContextMenu(e, id)}
                      onToggle={(id, next) =>
                        setOpenState((prev) => ({ ...prev, [id]: next }))
                      }
                    />
                  )}
                </Tree>
              )}
            </div>
          ) : (
            <div className="px-3 py-2 text-light" style={{ overflowY: "auto", height: "100%" }}>
              <div className="small text-secondary mb-1">Running</div>
              {kernel.running.length === 0 ? (
                <div className="text-secondary small mb-2">None</div>
              ) : (
                kernel.running.map((id) => (
                  <div key={id} className="d-flex align-items-center gap-2 mb-1">
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 6,
                        background: "#3b82f6",
                        display: "inline-block",
                      }}
                    />
                    <span className="small">
                      {kernel.blockInfo[id]?.label ?? id}
                    </span>
                  </div>
                ))
              )}
              <div className="small text-secondary mt-2 mb-1">Queued</div>
              {kernel.queued.length === 0 ? (
                <div className="text-secondary small">None</div>
              ) : (
                kernel.queued.map((id) => (
                  <div key={id} className="d-flex align-items-center gap-2 mb-1">
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 6,
                        background: "#f59e0b",
                        display: "inline-block",
                      }}
                    />
                    <span className="small">
                      {kernel.blockInfo[id]?.label ?? id}
                    </span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {menu && (
          <div
            className="position-fixed shadow"
            ref={menuRef}
            style={{
              top: menu.y,
              left: menu.x,
              background: "#171e28",
              border: "1px solid #263242",
              borderRadius: 8,
              padding: 4,
              zIndex: 2000,
              width: 140,
            }}
          >
            <button
              className="btn btn-sm btn-dark w-100 text-start"
              onClick={() => {
                setActionTargetId(menu.targetId);
                setMenu(null);
                setNewName("");
                setCreateFileOpen(true);
              }}
            >
              New File
            </button>
            <button
              className="btn btn-sm btn-dark w-100 text-start mt-1"
              onClick={() => {
                setActionTargetId(menu.targetId);
                setMenu(null);
                setNewName("");
                setCreateFolderOpen(true);
              }}
            >
              New Folder
            </button>
            <button
              className="btn btn-sm btn-dark w-100 text-start mt-1"
              onClick={() => {
                setActionTargetId(menu.targetId);
                setMenu(null);
                if (uploadInputRef.current) {
                  uploadInputRef.current.value = "";
                  uploadInputRef.current.click();
                }
              }}
            >
              Upload File
            </button>
            <button
              className="btn btn-sm btn-dark w-100 text-start mt-1"
              disabled={!menu.targetId}
              onClick={() => {
                setActionTargetId(menu.targetId);
                setMenu(null);
                const node = findNodeById(tree, menu.targetId);
                if (!node) return;
                setRenameValue(node.name);
                setRenameOpen(true);
              }}
            >
              Rename
            </button>
            <button
              className="btn btn-sm btn-dark w-100 text-start mt-1 text-danger"
              disabled={!menu.targetId}
              onClick={() => {
                setActionTargetId(menu.targetId);
                setMenu(null);
                setDeleteOpen(true);
              }}
            >
              Delete Selected
            </button>
          </div>
        )}
      </div>

      <div
        role="separator"
        aria-orientation="vertical"
        onMouseDown={onMouseDown}
        style={{
          width: 6,
          cursor: "col-resize",
          background: "#263242",
          flex: "0 0 6px",
        }}
      />

      <div
        className="flex-grow-1"
        style={{ background: "#0b0f15", minWidth: 0 }}
      >
        <div className="text-light h-100 d-flex flex-column">
          <style>{`
            .repo-tree-row {
              color: #c8d1df;
              border-radius: 6px;
              margin: 2px 6px 2px 0;
              font-size: 0.88rem;
            }
            .repo-tree-row:hover {
              background: #1a2230;
              color: #e6edf7;
            }
            .repo-tree-row-selected {
              background: #243047;
              color: #ffffff;
            }
            .repo-tree-icon {
              flex: 0 0 auto;
            }
            .repo-header-btn {
              border-radius: 6px;
              background: transparent;
              border: 1px solid transparent;
              width: 34px;
              height: 34px;
            }
            .repo-header-btn:hover {
              background: #1a2230;
              border: 1px solid #243047;
            }
            .repo-ellipsis-toggle::after {
              display: none !important;
            }
          `}</style>
          {error && (
            <div className="alert alert-danger m-0" role="alert">
              {error}
            </div>
          )}
          {busy && (
            <div className="alert alert-info m-0" role="alert">
              {busy}
            </div>
          )}
          <RepoFileViewer ref={editorRef} repoName={repoName} />
        </div>
      </div>

      <Modal
        show={createFileOpen}
        onHide={() => setCreateFileOpen(false)}
        centered
      >
        <Modal.Header closeButton>
          <Modal.Title>New File</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Form.Group>
            <Form.Label>File name</Form.Label>
            <Form.Control
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              autoFocus
            />
          </Form.Group>
          <div className="text-muted small mt-2">
            Creates in{" "}
            <span className="text-light">
              {getTargetDir(actionTargetId) || "/"}
            </span>
          </div>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setCreateFileOpen(false)}>
            Cancel
          </Button>
          <Button variant="primary" onClick={handleCreateFile}>
            Create
          </Button>
        </Modal.Footer>
      </Modal>

      <input
        ref={uploadInputRef}
        type="file"
        className="d-none"
        onChange={handleUploadFile}
      />

      <Modal
        show={createFolderOpen}
        onHide={() => setCreateFolderOpen(false)}
        centered
      >
        <Modal.Header closeButton>
          <Modal.Title>New Folder</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Form.Group>
            <Form.Label>Folder name</Form.Label>
            <Form.Control
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              autoFocus
            />
          </Form.Group>
          <div className="text-muted small mt-2">
            Creates in{" "}
            <span className="text-light">
              {getTargetDir(actionTargetId) || "/"}
            </span>
          </div>
        </Modal.Body>
        <Modal.Footer>
          <Button
            variant="secondary"
            onClick={() => setCreateFolderOpen(false)}
          >
            Cancel
          </Button>
          <Button variant="primary" onClick={handleCreateFolder}>
            Create
          </Button>
        </Modal.Footer>
      </Modal>

      <Modal show={renameOpen} onHide={() => setRenameOpen(false)} centered>
        <Modal.Header closeButton>
          <Modal.Title>Rename</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Form.Group>
            <Form.Label>New name</Form.Label>
            <Form.Control
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              autoFocus
            />
          </Form.Group>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setRenameOpen(false)}>
            Cancel
          </Button>
          <Button variant="primary" onClick={handleRename}>
            Rename
          </Button>
        </Modal.Footer>
      </Modal>

      <Modal show={deleteOpen} onHide={() => setDeleteOpen(false)} centered>
        <Modal.Header closeButton>
          <Modal.Title>Delete</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {selectedNode ? (
            <>
              Delete <strong>{selectedNode.name}</strong>?
            </>
          ) : (
            "No item selected."
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setDeleteOpen(false)}>
            No
          </Button>
          <Button
            variant="danger"
            onClick={handleDelete}
            disabled={!selectedNode}
          >
            Yes, delete
          </Button>
        </Modal.Footer>
      </Modal>


    </div>
  );
}

export default function Repo() {
  return (
    <KernelStatusProvider>
      <RepoLayout />
    </KernelStatusProvider>
  );
}
