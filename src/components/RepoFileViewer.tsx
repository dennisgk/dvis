import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Modal, Button, Breadcrumb } from "react-bootstrap";
import { Circle, X } from "lucide-react";
import { useFileSystem } from "../contexts/FileSystemContext";
import MonacoCodeEditor from "./MonacoCodeEditor";
import type { MonacoCodeEditorHandle } from "./MonacoCodeEditor";
import DvisEditor from "./DvisEditor";
import type { DvisEditorHandle } from "./DvisEditor";
import { getHandlerByName } from "../utils/fileHandlers";

export type RepoFileViewerHandle = {
  openFile: (file: { id: string; name: string }) => void;
  closeFile: (id: string) => void;
  hasDirty: () => boolean;
};

type RepoFileViewerProps = {
  repoName: string;
};

type FileSession = {
  id: string;
  name: string;
  dirty: boolean;
  editable: boolean;
  kind: "jsx" | "py" | "dvis" | "media" | "unsupported";
};

type ViewHandle = {
  getSaveData?: () => Promise<{ kind: "text" | "binary"; data: any }>;
};

const OPEN_FILES_KEY_PREFIX = "repo.openFiles.";
const ACTIVE_TAB_KEY_PREFIX = "repo.activeTab.";

const RepoFileViewer = forwardRef(function RepoFileViewer(
  { repoName }: RepoFileViewerProps,
  ref: React.ForwardedRef<RepoFileViewerHandle>,
) {
  const fs = useFileSystem();
  const [openFiles, setOpenFiles] = useState<FileSession[]>([]);
  const [activeTab, setActiveTab] = useState<string | null>(null);
  const [closePending, setClosePending] = useState<FileSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeTabRef = useRef<string | null>(null);
  const openFilesRef = useRef<FileSession[]>([]);
  const viewRefs = useRef(new Map<string, ViewHandle>());

  const tabs = useMemo(() => openFiles, [openFiles]);

  useEffect(() => {
    const raw = localStorage.getItem(`${OPEN_FILES_KEY_PREFIX}${repoName}`);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as FileSession[];
      if (Array.isArray(parsed)) {
        const normalized = parsed.map((f: any) => {
          const name = String(f.name ?? f.id ?? "");
          const kind = f.kind ?? classifyFile(name);
          const editable = kind === "jsx" || kind === "dvis" || kind === "py";
          return {
            id: String(f.id ?? name),
            name,
            kind,
            editable,
            dirty: !!f.dirty,
          } as FileSession;
        });
        setOpenFiles(normalized);
      }
    } catch {
      // ignore corrupt data
    }
  }, [repoName]);

  useEffect(() => {
    localStorage.setItem(
      `${OPEN_FILES_KEY_PREFIX}${repoName}`,
      JSON.stringify(openFiles),
    );
  }, [openFiles, repoName]);

  useEffect(() => {
    const raw = localStorage.getItem(`${ACTIVE_TAB_KEY_PREFIX}${repoName}`);
    if (!raw) return;
    setActiveTab(raw);
  }, [repoName]);

  useEffect(() => {
    if (activeTab) {
      localStorage.setItem(`${ACTIVE_TAB_KEY_PREFIX}${repoName}`, activeTab);
    } else {
      localStorage.removeItem(`${ACTIVE_TAB_KEY_PREFIX}${repoName}`);
    }
  }, [activeTab, repoName]);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    openFilesRef.current = openFiles;
  }, [openFiles]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        const id = activeTabRef.current;
        if (!id) return;
        const file = openFilesRef.current.find((f) => f.id === id);
        if (!file || !file.editable) return;
        saveFile(file).catch(() => {});
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      openFile: (file) => {
        setOpenFiles((prev) => {
          const found = prev.find((f) => f.id === file.id);
          if (found) return prev;
          const kind = classifyFile(file.name);
          const editable = kind === "jsx" || kind === "dvis" || kind === "py";
          return [...prev, { ...file, dirty: false, kind, editable }];
        });
        setActiveTab(file.id);
      },
      closeFile: (id) => {
        setOpenFiles((prev) => prev.filter((f) => f.id !== id));
        setActiveTab((prev) => (prev === id ? null : prev));
      },
      hasDirty: () => openFilesRef.current.some((f) => f.dirty),
    }),
    [],
  );

  async function saveFile(file: FileSession) {
    try {
      const handle = viewRefs.current.get(file.id);
      const payload = handle?.getSaveData ? await handle.getSaveData() : null;
      if (!payload) return;
      if (payload.kind === "text") {
        const data = new TextEncoder().encode(String(payload.data ?? ""));
        await fs.writeFile(repoName, file.id, data.buffer);
      } else {
        const buf = payload.data as ArrayBuffer;
        await fs.writeFile(repoName, file.id, buf);
      }
      setOpenFiles((prev) =>
        prev.map((f) => (f.id === file.id ? { ...f, dirty: false } : f)),
      );
      try {
        const key =
          file.kind === "dvis"
            ? `draft.dvis.${repoName}.${file.id}`
            : file.kind === "py"
              ? `draft.py.${repoName}.${file.id}`
              : `draft.jsx.${repoName}.${file.id}`;
        localStorage.removeItem(key);
      } catch {
        // ignore
      }
    } catch (e: any) {
      setError(e?.message ?? String(e));
    }
  }

  function markDirty(id: string) {
    setOpenFiles((prev) =>
      prev.map((f) => (f.id === id ? { ...f, dirty: true } : f)),
    );
  }

  function requestClose(file: FileSession) {
    if (file.dirty) {
      setClosePending(file);
      return;
    }
    setOpenFiles((prev) => prev.filter((f) => f.id !== file.id));
    setActiveTab((prev) => (prev === file.id ? null : prev));
  }

  const activeFile = tabs.find((f) => f.id === activeTab) ?? null;
  const isCodeActive =
    activeFile?.kind === "jsx" || activeFile?.kind === "py";

  return (
    <div className="text-light repo-file-viewer">
      <style>{`
        .repo-file-viewer {
          height: 100%;
          display: flex;
          flex-direction: column;
        }
        .repo-tabs-bar {
          display: flex;
          gap: 6px;
          padding: 6px 8px;
          border-bottom: 1px solid #263242;
          flex: 0 0 auto;
        }
        .repo-tab-btn {
          border: 1px solid #1f2835;
          background: #0f1622;
          color: #c8d1df;
          border-radius: 6px;
          font-size: 0.8rem;
          padding: 4px 8px;
          display: inline-flex;
          align-items: center;
          gap: 8px;
          max-width: 200px;
        }
        .repo-tab-btn.active {
          background: #1a2230;
          color: #ffffff;
          border-color: #243047;
        }
        .repo-tab-close {
          color: #c8d1df;
          line-height: 1;
          font-size: 0.9rem;
          display: inline-flex;
          align-items: center;
        }
        .repo-tab-close:hover {
          color: #ffffff;
        }
        .repo-tab-unsaved {
          font-size: 0.9rem;
          color: #f6c343;
        }
        .repo-tabs-body {
          flex: 1 1 auto;
          min-height: 0;
          display: flex;
          flex-direction: column;
        }
        .repo-tabs-breadcrumbs {
          padding: 6px 16px 6px 16px;
        }
        .repo-tabs-breadcrumbs .breadcrumb {
          margin-bottom: 0 !important;
        }
        .repo-tabs-scroll {
          flex: 1 1 auto;
          min-height: 0;
          overflow-y: auto;
          padding: 0 16px 16px 16px;
        }
        .repo-tabs-scroll.no-scroll {
          overflow: hidden;
          padding: 0;
        }
        .repo-tabs-scroll.no-scroll .repo-tab-panel {
          height: 100%;
        }
      `}</style>
      {error && (
        <div className="alert alert-danger m-0" role="alert">
          {error}
        </div>
      )}
      <div className="repo-tabs-bar">
        {tabs.length === 0 ? (
          <div className="text-secondary small">No file selected</div>
        ) : (
          tabs.map((file) => (
            <button
              key={file.id}
              type="button"
              className={`repo-tab-btn ${activeTab === file.id ? "active" : ""}`}
              onClick={() => setActiveTab(file.id)}
            >
              <span className="text-truncate" style={{ minWidth: 0 }}>
                {file.name}
              </span>
              {file.dirty ? (
                <span
                  className="repo-tab-close repo-tab-unsaved"
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    e.stopPropagation();
                    setClosePending(file);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setClosePending(file);
                    }
                  }}
                  aria-label="Unsaved changes"
                >
                  <Circle size={12} />
                </span>
              ) : (
                <span
                  className="repo-tab-close"
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    e.stopPropagation();
                    requestClose(file);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      requestClose(file);
                    }
                  }}
                  aria-label="Close tab"
                >
                  <X size={12} />
                </span>
              )}
            </button>
          ))
        )}
      </div>

      <div className="repo-tabs-body">
        {activeFile ? (
          <div className="repo-tabs-breadcrumbs">
            <Breadcrumb className="mb-0 text-secondary">
              <Breadcrumb.Item linkAs="span" active>
                {repoName}
              </Breadcrumb.Item>
              {activeFile.id
                .split("/")
                .filter(Boolean)
                .map((part, i, arr) => (
                  <Breadcrumb.Item
                    key={`${activeFile.id}-${i}`}
                    active={i === arr.length - 1}
                    linkAs="span"
                  >
                    {part}
                  </Breadcrumb.Item>
                ))}
            </Breadcrumb>
          </div>
        ) : null}

        <div className={`repo-tabs-scroll ${isCodeActive ? "no-scroll" : ""}`}>
          {tabs.length === 0
            ? null
            : tabs.map((file) => (
                <div
                  key={file.id}
                  className="repo-tab-panel"
                  style={{
                    display: file.id === activeTab ? "block" : "none",
                    height:
                      file.kind === "jsx" || file.kind === "py"
                        ? "100%"
                        : "auto",
                  }}
                >
                  {file.kind === "jsx" ? (
                    <JsxEditorView
                      repoName={repoName}
                      path={file.id}
                      onDirty={() => markDirty(file.id)}
                      registerView={(handle) => {
                        viewRefs.current.set(file.id, handle);
                      }}
                    />
                  ) : file.kind === "py" ? (
                    <PyEditorView
                      repoName={repoName}
                      path={file.id}
                      onDirty={() => markDirty(file.id)}
                      registerView={(handle) => {
                        viewRefs.current.set(file.id, handle);
                      }}
                    />
                  ) : file.kind === "dvis" ? (
                    <DvisFileView
                      repoName={repoName}
                      path={file.id}
                      onDirty={() => markDirty(file.id)}
                      registerView={(handle) => {
                        viewRefs.current.set(file.id, handle);
                      }}
                    />
                  ) : file.kind === "media" ? (
                    <MediaView repoName={repoName} path={file.id} />
                  ) : (
                    <div className="text-secondary">File type unsupported.</div>
                  )}
                </div>
              ))}
        </div>
      </div>

      <Modal
        show={!!closePending}
        onHide={() => setClosePending(null)}
        centered
      >
        <Modal.Header closeButton>
          <Modal.Title>Unsaved Changes</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {closePending ? (
            <>
              <div>
                <strong>{closePending.name}</strong> has unsaved changes.
              </div>
              <div>Do you want to discard them?</div>
            </>
          ) : null}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setClosePending(null)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              if (!closePending) return;
              setOpenFiles((prev) =>
                prev.filter((f) => f.id !== closePending.id),
              );
              setActiveTab((prev) => (prev === closePending.id ? null : prev));
              setClosePending(null);
            }}
          >
            Discard
          </Button>
        </Modal.Footer>
      </Modal>
    </div>
  );
});

function classifyFile(name: string): FileSession["kind"] {
  const lower = name.toLowerCase();
  if (lower.endsWith(".jsx")) return "jsx";
  if (lower.endsWith(".py")) return "py";
  if (lower.endsWith(".dvis")) return "dvis";
  if (getHandlerByName(lower)) return "media";
  return "unsupported";
}

function JsxEditorView({
  repoName,
  path,
  onDirty,
  registerView,
}: {
  repoName: string;
  path: string;
  onDirty: () => void;
  registerView: (handle: {
    getSaveData: () => Promise<{ kind: "text"; data: string }>;
  }) => void;
}) {
  const fs = useFileSystem();
  const editorRef = useRef<MonacoCodeEditorHandle | null>(null);
  const [content, setContent] = useState("");
  const saveTimer = useRef<number | null>(null);
  const draftKey = `draft.jsx.${repoName}.${path}`;

  useEffect(() => {
    let live = true;
    fs.readFile(repoName, path)
      .then((buf) => new TextDecoder().decode(buf))
      .then((text) => {
        if (!live) return;
        const draft = localStorage.getItem(draftKey);
        setContent(draft ?? text);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [repoName, path, fs]);

  useEffect(() => {
    registerView({
      getSaveData: async () => ({
        kind: "text",
        data: editorRef.current?.getValue?.() ?? "",
      }),
    });
  }, [registerView]);

  return (
    <div style={{ height: "100%" }}>
      <MonacoCodeEditor
        language="javascript"
        initialValue={content}
        ref={editorRef}
        onDirtyChange={onDirty}
        onValueChange={(val) => {
          if (saveTimer.current) {
            window.clearTimeout(saveTimer.current);
          }
          saveTimer.current = window.setTimeout(() => {
            try {
              localStorage.setItem(draftKey, val);
            } catch {
              // ignore quota errors
            }
          }, 250);
        }}
        height="100%"
      />
    </div>
  );
}

function PyEditorView({
  repoName,
  path,
  onDirty,
  registerView,
}: {
  repoName: string;
  path: string;
  onDirty: () => void;
  registerView: (handle: {
    getSaveData: () => Promise<{ kind: "text"; data: string }>;
  }) => void;
}) {
  const fs = useFileSystem();
  const editorRef = useRef<MonacoCodeEditorHandle | null>(null);
  const [content, setContent] = useState("");
  const saveTimer = useRef<number | null>(null);
  const draftKey = `draft.py.${repoName}.${path}`;

  useEffect(() => {
    let live = true;
    fs.readFile(repoName, path)
      .then((buf) => new TextDecoder().decode(buf))
      .then((text) => {
        if (!live) return;
        const draft = localStorage.getItem(draftKey);
        setContent(draft ?? text);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [repoName, path, fs]);

  useEffect(() => {
    registerView({
      getSaveData: async () => ({
        kind: "text",
        data: editorRef.current?.getValue?.() ?? "",
      }),
    });
  }, [registerView]);

  return (
    <div style={{ height: "100%" }}>
      <MonacoCodeEditor
        language="python"
        initialValue={content}
        ref={editorRef}
        onDirtyChange={onDirty}
        onValueChange={(val) => {
          if (saveTimer.current) {
            window.clearTimeout(saveTimer.current);
          }
          saveTimer.current = window.setTimeout(() => {
            try {
              localStorage.setItem(draftKey, val);
            } catch {
              // ignore quota errors
            }
          }, 250);
        }}
        height="100%"
      />
    </div>
  );
}

function DvisFileView({
  repoName,
  path,
  onDirty,
  registerView,
}: {
  repoName: string;
  path: string;
  onDirty: () => void;
  registerView: (handle: {
    getSaveData: () => Promise<{ kind: "text"; data: string }>;
  }) => void;
}) {
  const fs = useFileSystem();
  const [raw, setRaw] = useState<string | null>(null);
  const editorRef = useRef<DvisEditorHandle | null>(null);
  const draftKey = `draft.dvis.${repoName}.${path}`;

  useEffect(() => {
    let live = true;
    fs.readFile(repoName, path)
      .then((buf) => {
        if (!live) return;
        const text = new TextDecoder().decode(buf);
        const draft = localStorage.getItem(draftKey);
        setRaw(draft ?? text);
      })
      .catch(() => {
        if (!live) return;
        setRaw("");
      });
    return () => {
      live = false;
    };
  }, [repoName, path, fs]);

  useEffect(() => {
    registerView({
      getSaveData: async () => ({
        kind: "text",
        data: editorRef.current?.getSaveData() ?? "",
      }),
    });
  }, [registerView]);

  if (raw === null) return <div className="text-secondary">Loading...</div>;

  return (
    <DvisEditor
      ref={editorRef}
      rawText={raw}
      onDirtyChange={onDirty}
      draftKey={draftKey}
    />
  );
}

function MediaView({ repoName, path }: { repoName: string; path: string }) {
  const fs = useFileSystem();
  const [url, setUrl] = useState<string | null>(null);
  const handler = getHandlerByName(path);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    let live = true;
    fs.readFile(repoName, path)
      .then((buf) => {
        if (!live) return;
        const blob = new Blob([buf]);
        const u = URL.createObjectURL(blob);
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        urlRef.current = u;
        setUrl(u);
      })
      .catch(() => setUrl(null));
    return () => {
      live = false;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, [repoName, path]);

  if (!handler || !url) return <div className="text-secondary">Loading...</div>;

  if (handler.mediaType === "image") {
    return <img src={url} alt={path} style={{ maxWidth: "100%" }} />;
  }
  if (handler.mediaType === "video") {
    return <video src={url} controls style={{ maxWidth: "100%" }} />;
  }
  if (handler.mediaType === "audio") {
    return <audio src={url} controls />;
  }
  return <div className="text-secondary">File type unsupported.</div>;
}

RepoFileViewer.displayName = "RepoFileViewer";

export default React.memo(RepoFileViewer);
