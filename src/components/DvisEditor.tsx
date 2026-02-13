import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { Alert, Card, Dropdown, Modal, Button } from "react-bootstrap";
import { Loader, MoreVertical, Play } from "lucide-react";
import MonacoCodeEditor from "./MonacoCodeEditor";
import type { MonacoCodeEditorHandle } from "./MonacoCodeEditor";
import { decodeDvis, encodeDvis, defaultDvisDoc } from "../utils/dvisCodec";
import type { DvisBlock, DvisDoc } from "../utils/dvisCodec";
import { usePythonRunner } from "../contexts/PythonRunnerContext";
import { useKernelStatus } from "../contexts/KernelStatusContext";
import { compileJsx, evaluateToComponent } from "../utils/jsxRuntime";

export type DvisEditorHandle = {
  getSaveData: () => string;
};

type Props = {
  rawText: string;
  onDirtyChange?: () => void;
  draftKey: string;
};

type OutputItem =
  | { kind: "text"; value: string }
  | {
      kind: "component";
        component: {
          cid?: string;
          jsx: string;
          values: any;
          messageId?: number;
        };
    };

function normalizeOutputs(result: any): OutputItem[] {
  const items = Array.isArray(result) ? result : [result];
  const out: OutputItem[] = [];
  for (const item of items) {
    if (item && typeof item === "object" && item.__dvtype__ === "dvreact") {
      out.push({
        kind: "component",
        component: {
          cid: item.cid,
          jsx: item.jsx,
          values: item.values ?? item.defaults ?? {},
          messageId: item.messageId,
        },
      });
    } else if (item && typeof item === "object" && item.__dvtype__ === "dvout") {
      const v = item.value;
      if (v && typeof v === "object" && v.__dvtype__ === "dvreact") {
        out.push({
          kind: "component",
          component: {
            cid: v.cid,
            jsx: v.jsx,
            values: v.values ?? v.defaults ?? {},
            messageId: v.messageId,
          },
        });
      } else if (typeof v === "string") {
        out.push({ kind: "text", value: v });
      } else {
        out.push({ kind: "text", value: JSON.stringify(v, null, 2) });
      }
    } else if (item === null || item === undefined) {
      continue;
    } else if (typeof item === "string") {
      out.push({ kind: "text", value: item });
    } else {
      out.push({ kind: "text", value: JSON.stringify(item, null, 2) });
    }
  }
  return out;
}

const DvReactRenderer = React.memo(function DvReactRenderer({
  component,
}: {
  component: OutputItem & { kind: "component" };
}) {
  const py = usePythonRunner();
  const Comp = useMemo(() => {
    const compiled = compileJsx(component.component.jsx);
    return evaluateToComponent(compiled);
  }, [component.component.jsx]);

  useEffect(() => {
    const cid = component.component.cid;
    if (!cid) return;
    return () => {
      py.callMessage(-1, { type: "dvreact.unmount", cid }).catch(() => {});
    };
  }, [py, component.component.cid]);

  const mapped = useMemo(() => {
    const rawProps = component.component.values ?? {};
    const next: Record<string, any> = {};
    for (const [key, value] of Object.entries(rawProps)) {
      if (
        value &&
        typeof value === "object" &&
        (value as any).__dvtype__ === "dvcb"
      ) {
        const msgId = (value as any).messageId;
        next[key] = async (payload: any) => {
          if (!msgId) return null;
          return await py.callMessage(msgId, payload);
        };
      } else {
        next[key] = value;
      }
    }
    return next;
  }, [component.component.values, py]);

  return <Comp {...mapped} />;
}, areEqualDvReact);

function areEqualDvReact(
  prev: { component: OutputItem & { kind: "component" } },
  next: { component: OutputItem & { kind: "component" } },
) {
  const a = prev.component.component;
  const b = next.component.component;
  return (
    a.cid === b.cid &&
    a.jsx === b.jsx &&
    a.messageId === b.messageId &&
    a.values === b.values
  );
}

const DvisEditor = forwardRef<DvisEditorHandle, Props>(
  ({ rawText, onDirtyChange, draftKey }, ref) => {
    const py = usePythonRunner();
    const doc: DvisDoc = useMemo(() => {
      try {
        return decodeDvis(rawText);
      } catch {
        return defaultDvisDoc();
      }
    }, [rawText]);

    const [blocks, setBlocks] = useState<DvisBlock[]>(() =>
      (doc.blocks ?? []).map((b) => ({ id: b.id, type: b.type, source: b.source })),
    );
    const codeEditors = useRef(new Map<string, MonacoCodeEditorHandle | null>());
    const markdownEditors = useRef(
      new Map<string, MonacoCodeEditorHandle | null>(),
    );
    const sourceRef = useRef(new Map<string, string>());
    const [markdownEdit, setMarkdownEdit] = useState<Record<string, boolean>>({});
    const [markdownPreview, setMarkdownPreview] = useState<Record<string, string>>({});
    const [outputs, setOutputs] = useState<Record<string, OutputItem[]>>({});
    const [errorMap, setErrorMap] = useState<Record<string, string>>({});
    const draftTimerRef = useRef<number | null>(null);
    const runChainRef = useRef(Promise.resolve());
    const kernel = useKernelStatus();
    const { setBlockInfo, clearBlockInfo } = kernel;
    const [deleteTarget, setDeleteTarget] = useState<DvisBlock | null>(null);

    function markDirty() {
      onDirtyChange?.();
    }

    function updateBlock(id: string, patch: Partial<DvisBlock>) {
      setBlocks((prev) =>
        prev.map((b) => (b.id === id ? { ...b, ...patch } : b)),
      );
    }

    function scheduleDraftSave() {
      if (draftTimerRef.current) {
        window.clearTimeout(draftTimerRef.current);
      }
      draftTimerRef.current = window.setTimeout(() => {
        try {
          const updated = blocks.map((b) => {
            const source = sourceRef.current.get(b.id) ?? b.source;
            return { id: b.id, type: b.type, source };
          });
          const out: DvisDoc = { version: 1, blocks: updated };
          localStorage.setItem(draftKey, encodeDvis(out));
        } catch {
          // ignore quota errors
        }
      }, 250);
    }

    useEffect(() => {
      setMarkdownPreview((prev) => {
        const next = { ...prev };
        for (const block of blocks) {
          if (block.type === "markdown" && next[block.id] === undefined) {
            next[block.id] = sourceRef.current.get(block.id) ?? block.source;
          }
        }
        return next;
      });
    }, [blocks]);

    useEffect(() => {
      for (const block of blocks) {
        const source = sourceRef.current.get(block.id) ?? block.source;
        const firstLine = source.split("\n")[0]?.slice(0, 48) ?? "";
        const label = `${block.type}: ${firstLine || "(empty)"}`;
        setBlockInfo({ id: block.id, type: block.type, label });
      }
    }, [blocks, setBlockInfo]);

    useEffect(() => {
      runChainRef.current = Promise.resolve();
    }, [kernel.version]);

    function moveBlock(id: string, dir: -1 | 1) {
      setBlocks((prev) => {
        const idx = prev.findIndex((b) => b.id === id);
        if (idx === -1) return prev;
        const next = [...prev];
        const swap = idx + dir;
        if (swap < 0 || swap >= next.length) return prev;
        const tmp = next[idx];
        next[idx] = next[swap];
        next[swap] = tmp;
        return next;
      });
      markDirty();
    }

    function addBlock(afterId: string, type: DvisBlock["type"]) {
      setBlocks((prev) => {
        const idx = prev.findIndex((b) => b.id === afterId);
        const insertAt = idx === -1 ? prev.length : idx + 1;
        const block: DvisBlock = {
          id: `block-${Date.now()}-${Math.random().toString(16).slice(2)}`,
          type,
          source: type === "markdown" ? "New markdown" : "# python",
        };
        const next = [...prev];
        next.splice(insertAt, 0, block);
        return next;
      });
      markDirty();
    }

    function deleteBlock(id: string) {
      setBlocks((prev) => prev.filter((b) => b.id !== id));
      setOutputs((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setErrorMap((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setMarkdownPreview((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      sourceRef.current.delete(id);
      clearBlockInfo(id);
      markDirty();
    }

    function runBlock(block: DvisBlock) {
      const queuedVersion = kernel.version;
      kernel.enqueue(block.id);
      runChainRef.current = runChainRef.current.then(async () => {
        if (!py.ready) {
          setErrorMap((prev) => ({
            ...prev,
            [block.id]: "Pyodide not ready yet.",
          }));
          kernel.finish(block.id);
          return;
        }
        if (kernel.version !== queuedVersion) {
          kernel.finish(block.id);
          return;
        }
        kernel.start(block.id);
        try {
          const source = sourceRef.current.get(block.id) ?? block.source;
          setOutputs((prev) => ({ ...prev, [block.id]: [] }));
          const runId = `${block.id}-${Date.now()}-${Math.random()
            .toString(16)
            .slice(2)}`;
          const res = await py.runPython(source, runId, block.id, (value) => {
            const items = normalizeOutputs(value);
            if (items.length === 0) return;
            setOutputs((prev) => ({
              ...prev,
              [block.id]: [...(prev[block.id] ?? []), ...items],
            }));
          });
          if (res.error) {
            setErrorMap((prev) => ({ ...prev, [block.id]: res.error ?? "" }));
          } else {
            setErrorMap((prev) => {
              const next = { ...prev };
              delete next[block.id];
              return next;
            });
          }
        } catch (e: any) {
          setOutputs((prev) => ({ ...prev, [block.id]: prev[block.id] ?? [] }));
          setErrorMap((prev) => ({
            ...prev,
            [block.id]: e?.message ?? String(e),
          }));
        } finally {
          kernel.finish(block.id);
        }
      });
    }

    useImperativeHandle(
      ref,
      () => ({
        getSaveData: () => {
          const updated = blocks.map((b) => {
            const source = sourceRef.current.get(b.id) ?? b.source;
            return { id: b.id, type: b.type, source };
          });
          const out: DvisDoc = { version: 1, blocks: updated };
          return encodeDvis(out);
        },
      }),
      [blocks],
    );

    useEffect(() => {
      scheduleDraftSave();
      return () => {
        if (draftTimerRef.current) {
          window.clearTimeout(draftTimerRef.current);
        }
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [blocks, draftKey]);

    useEffect(() => {
      return py.onDvreactUpdate((cid, values) => {
        setOutputs((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const [blockId, list] of Object.entries(prev)) {
            if (!Array.isArray(list)) continue;
            const updated = list.map((out) => {
              if (out.kind !== "component") return out;
              if (out.component.cid !== cid) return out;
              changed = true;
              return {
                ...out,
                component: {
                  ...out.component,
                  values: { ...(out.component.values ?? {}), ...(values ?? {}) },
                },
              };
            });
            next[blockId] = updated;
          }
          return changed ? next : prev;
        });
      });
    }, [py]);

    return (
      <div className="d-flex flex-column gap-3">
        <style>{`
          .dvis-block-row {
            display: flex;
            gap: 12px;
          }
          .dvis-block-gutter {
            width: 22px;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: flex-start;
            padding-top: 10px;
            gap: 6px;
          }
          .dvis-gutter-btn {
            background: transparent;
            border: 1px solid transparent;
            padding: 2px;
            color: #ffffff;
            opacity: 0;
            transition: opacity 120ms ease;
          }
          .dvis-block-row:hover .dvis-gutter-btn {
            opacity: 1;
          }
          .dvis-block-row:focus-within .dvis-gutter-btn {
            opacity: 1;
          }
          .dvis-block-card {
            flex: 1 1 auto;
            max-width: calc(100% - 28px);
            position: relative;
          }
          .dvis-block-card.running::before {
            content: "";
            position: absolute;
            left: 0;
            top: 0;
            bottom: 0;
            width: 3px;
            background: #3b82f6;
            border-radius: 2px;
          }
          .dvis-block-card.queued::before {
            content: "";
            position: absolute;
            left: 0;
            top: 0;
            bottom: 0;
            width: 3px;
            background: #f59e0b;
            border-radius: 2px;
          }
          .dvis-menu-toggle::after {
            display: none !important;
          }
          .dvis-menu-toggle {
            background: transparent !important;
            border: 1px solid transparent !important;
            opacity: 0;
            transition: opacity 120ms ease;
            color: #ffffff !important;
          }
          .dvis-block-row:hover .dvis-menu-toggle {
            opacity: 1;
          }
          .dvis-block-row:focus-within .dvis-menu-toggle {
            opacity: 1;
          }
          .spin {
            animation: spin 1s linear infinite;
          }
          @keyframes spin {
            from { transform: rotate(0deg); }
            to { transform: rotate(360deg); }
          }
        `}</style>
        {blocks.map((block) => (
          <div key={block.id} className="dvis-block-row">
            <div className="dvis-block-gutter">
              <Dropdown align="end">
                <Dropdown.Toggle
                  variant="link"
                  className="p-0 dvis-menu-toggle"
                  bsPrefix="dropdown-toggle"
                >
                  <MoreVertical size={16} />
                </Dropdown.Toggle>
                <Dropdown.Menu className="dropdown-menu-dark">
                  <Dropdown.Item onClick={() => moveBlock(block.id, -1)}>
                    Move Up
                  </Dropdown.Item>
                  <Dropdown.Item onClick={() => moveBlock(block.id, 1)}>
                    Move Down
                  </Dropdown.Item>
                  <Dropdown.Divider />
                  <Dropdown.Item onClick={() => addBlock(block.id, "markdown")}>
                    Add Markdown Below
                  </Dropdown.Item>
                  <Dropdown.Item onClick={() => addBlock(block.id, "python")}>
                    Add Python Below
                  </Dropdown.Item>
                  <Dropdown.Divider />
                  <Dropdown.Item
                    className="text-danger"
                    onClick={() => setDeleteTarget(block)}
                  >
                    Delete Block
                  </Dropdown.Item>
                  {block.type === "markdown" && (
                    <>
                      <Dropdown.Divider />
                      <Dropdown.Item
                        onClick={() =>
                          setMarkdownEdit((prev) => ({
                            ...prev,
                            [block.id]: !prev[block.id],
                          }))
                        }
                      >
                        {markdownEdit[block.id] ? "Hide Editor" : "Edit Markdown"}
                      </Dropdown.Item>
                    </>
                  )}
                </Dropdown.Menu>
              </Dropdown>
              {block.type === "python" && (
                <button
                  type="button"
                  className="dvis-gutter-btn"
                  onClick={() => runBlock(block)}
                  aria-label="Run block"
                >
                  {kernel.running.includes(block.id) ? (
                    <Loader size={16} className="spin" />
                  ) : (
                    <Play size={16} />
                  )}
                </button>
              )}
            </div>
            <Card
              bg="dark"
              text="light"
              className={`border-0 dvis-block-card ${
                kernel.running.includes(block.id)
                  ? "running"
                  : kernel.queued.includes(block.id)
                    ? "queued"
                    : ""
              }`}
            >
              <Card.Body>
                <div className="text-uppercase small text-secondary mb-2">
                  {block.type}
                </div>

                {block.type === "markdown" ? (
                  <div className="d-flex flex-column gap-2">
                    {markdownEdit[block.id] && (
                      <MonacoCodeEditor
                        language="markdown"
                        initialValue={block.source}
                        onDirtyChange={() => {
                          const editor = markdownEditors.current.get(block.id);
                          if (editor) {
                            const val = editor.getValue();
                            sourceRef.current.set(block.id, val);
                            setMarkdownPreview((prev) => ({
                              ...prev,
                              [block.id]: val,
                            }));
                          }
                          markDirty();
                        }}
                        onValueChange={(val) => {
                          sourceRef.current.set(block.id, val);
                          setMarkdownPreview((prev) => ({
                            ...prev,
                            [block.id]: val,
                          }));
                          scheduleDraftSave();
                        }}
                        minHeight={120}
                        autoHeight
                        passThroughWheel
                        ref={(inst) => {
                          markdownEditors.current.set(block.id, inst);
                        }}
                      />
                    )}
                    <div className="markdown-preview">
                      <ReactMarkdown
                        remarkPlugins={[remarkMath]}
                        rehypePlugins={[rehypeKatex]}
                      >
                        {markdownPreview[block.id] ??
                          sourceRef.current.get(block.id) ??
                          block.source}
                      </ReactMarkdown>
                    </div>
                  </div>
                ) : (
                  <div className="d-flex flex-column gap-2">
                    <MonacoCodeEditor
                      language="python"
                      initialValue={block.source}
                      onDirtyChange={() => {
                        const editor = codeEditors.current.get(block.id);
                        if (editor) {
                          sourceRef.current.set(block.id, editor.getValue());
                        }
                        markDirty();
                      }}
                      onValueChange={(val) => {
                        sourceRef.current.set(block.id, val);
                        scheduleDraftSave();
                      }}
                      minHeight={160}
                      autoHeight
                      passThroughWheel
                      ref={(inst) => {
                        codeEditors.current.set(block.id, inst);
                      }}
                    />
                    {Array.isArray(outputs[block.id]) &&
                      outputs[block.id].map((out: OutputItem, i: number) => {
                        if (out.kind === "text") {
                          return (
                            <pre key={i} className="text-light mb-0">
                              {out.value}
                            </pre>
                          );
                        }
                        return (
                          <div key={i} className="p-2 rounded bg-black">
                            <DvReactRenderer component={out} />
                          </div>
                        );
                      })}
                    {errorMap[block.id] && (
                      <Alert variant="danger" className="mb-0">
                        {errorMap[block.id]}
                      </Alert>
                    )}
                  </div>
                )}
              </Card.Body>
            </Card>
          </div>
        ))}
        <Modal
          show={!!deleteTarget}
          onHide={() => setDeleteTarget(null)}
          centered
        >
          <Modal.Header closeButton>
            <Modal.Title>Delete Block</Modal.Title>
          </Modal.Header>
          <Modal.Body>
            {deleteTarget ? (
              <>
                Delete this <strong>{deleteTarget.type}</strong> block?
              </>
            ) : null}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (!deleteTarget) return;
                deleteBlock(deleteTarget.id);
                setDeleteTarget(null);
              }}
            >
              Delete
            </Button>
          </Modal.Footer>
        </Modal>
      </div>
    );
  },
);

DvisEditor.displayName = "DvisEditor";

export default DvisEditor;
