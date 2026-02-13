import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import {
  Button,
  Container,
  Dropdown,
  Form,
  InputGroup,
  ListGroup,
  Modal,
  Row,
  Col,
  Spinner,
} from "react-bootstrap";
import {
  Folder,
  MoreVertical,
  Plus,
  Search,
  Trash2,
  Upload,
  Pencil,
} from "lucide-react";
import { useFileSystem } from "../contexts/FileSystemContext";
import JSZip from "jszip";

function sanitizeNameForUI(name: string) {
  return name.trim();
}

export default function App() {
  const fs = useFileSystem();
  const pyReady = true;

  const [repos, setRepos] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");

  // modals
  const [createOpen, setCreateOpen] = useState(false);
  const [createValue, setCreateValue] = useState("");

  const [renameOpen, setRenameOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);

  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  async function refresh() {
    setLoading(true);
    try {
      const names = await fs.listRepos();
      names.sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: "base" }),
      );
      setRepos(names);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh().catch((e) => setErrMsg(e?.message ?? String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter((r) => r.toLowerCase().includes(q));
  }, [repos, query]);

  function openCreate() {
    setCreateValue("");
    setCreateOpen(true);
  }

  async function confirmCreate() {
    setErrMsg(null);
    const name = sanitizeNameForUI(createValue);
    if (!name) return;

    try {
      setBusyMsg(`Creating "${name}"...`);
      await fs.createRepo(name);
      setCreateOpen(false);
      await refresh();
    } catch (e: any) {
      setErrMsg(e?.message ?? String(e));
    } finally {
      setBusyMsg(null);
    }
  }

  async function onUploadZipClick() {
    setErrMsg(null);
    if (!uploadInputRef.current) return;
    uploadInputRef.current.value = "";
    uploadInputRef.current.click();
  }

  async function onUploadFileSelected(
    e: React.ChangeEvent<HTMLInputElement>,
  ) {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      setBusyMsg(`Importing ${file.name}...`);
      const baseName = sanitizeNameForUI(file.name.replace(/\.zip$/i, ""));
      const existing = await fs.listRepos();
      const lower = new Set(existing.map((n) => n.toLowerCase()));
      let repoName = baseName;
      let i = 1;
      while (lower.has(repoName.toLowerCase())) {
        repoName = `${baseName} (${i})`;
        i += 1;
      }
      await fs.createRepo(repoName);
      const zip = await JSZip.loadAsync(file);
      let count = 0;
      const files: Array<Promise<void>> = [];
      zip.forEach((path, entry) => {
        if (entry.dir) return;
        files.push(
          entry.async("arraybuffer").then((buf) => {
            count += 1;
            return fs.writeFile(repoName, path, buf);
          }),
        );
      });
      await Promise.all(files);
      setBusyMsg(`Imported "${repoName}" (${count} files).`);
      await refresh();
      // clear message after a bit
      setTimeout(() => setBusyMsg(null), 1500);
    } catch (err: any) {
      setErrMsg(err?.message ?? String(err));
    } finally {
      // if busyMsg was the "Imported..." message we clear later
    }
  }

  function openRename(repo: string) {
    setRenameTarget(repo);
    setRenameValue(repo);
    setRenameOpen(true);
  }

  async function confirmRename() {
    if (!renameTarget) return;
    const newName = sanitizeNameForUI(renameValue);
    if (!newName) return;

    setErrMsg(null);
    try {
      const existing = await fs.listRepos();
      const lower = new Set(existing.map((n) => n.toLowerCase()));
      if (lower.has(newName.toLowerCase()) && newName !== renameTarget) {
        setErrMsg(`A repository named "${newName}" already exists.`);
        return;
      }
      setBusyMsg(`Renaming "${renameTarget}"...`);
      await fs.renameRepo(renameTarget, newName);
      // clear per-repo localStorage entries for the old name
      const prefixes = ["repo.openFiles.", "repo.activeTab.", "repo.openState."];
      for (const prefix of prefixes) {
        localStorage.removeItem(`${prefix}${renameTarget}`);
      }
      setRenameOpen(false);
      setRenameTarget(null);
      await refresh();
    } catch (e: any) {
      setErrMsg(e?.message ?? String(e));
    } finally {
      setBusyMsg(null);
    }
  }

  function openDelete(repo: string) {
    setDeleteTarget(repo);
    setDeleteOpen(true);
  }

  async function confirmDelete() {
    if (!deleteTarget) return;

    setErrMsg(null);
    try {
      setBusyMsg(`Deleting "${deleteTarget}"...`);
      await fs.deleteRepo(deleteTarget);
      setDeleteOpen(false);
      setDeleteTarget(null);
      await refresh();
    } catch (e: any) {
      setErrMsg(e?.message ?? String(e));
    } finally {
      setBusyMsg(null);
    }
  }

  return (
    <Container className="py-4">
      <Row className="align-items-center mb-3">
        <Col>
          <h1 className="h3 mb-0">Repositories</h1>
          <div className="text-muted small">
            Stored locally (OPFS). Pyodide: {pyReady ? "ready" : "loading..."}
          </div>
        </Col>
        <Col xs="auto" className="d-flex gap-2">
          <Button variant="primary" onClick={openCreate}>
            <Plus size={18} className="me-2" />
            New Repository
          </Button>
          <Button
            variant="outline-primary"
            onClick={onUploadZipClick}
          >
            <Upload size={18} className="me-2" />
            Upload Repository
          </Button>
          <Form.Control
            ref={uploadInputRef}
            type="file"
            accept=".zip,application/zip"
            onChange={onUploadFileSelected}
            className="d-none"
          />
        </Col>
      </Row>

      <Row className="mb-3">
        <Col>
          <InputGroup>
            <InputGroup.Text>
              <Search size={16} />
            </InputGroup.Text>
            <Form.Control
              placeholder="Search repositories..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </InputGroup>
        </Col>
      </Row>

      {errMsg && (
        <div className="alert alert-danger" role="alert">
          {errMsg}
        </div>
      )}

      {busyMsg && (
        <div
          className="alert alert-info d-flex align-items-center gap-2"
          role="alert"
        >
          <Spinner animation="border" size="sm" />
          <div>{busyMsg}</div>
        </div>
      )}

      {loading ? (
        <div className="d-flex align-items-center gap-2">
          <Spinner animation="border" />
          <div>Loading repositories...</div>
        </div>
      ) : (
        <>
          <style>{`
            .repo-ellipsis-toggle::after {
              display: none !important;
            }
          `}</style>
        <ListGroup>
          {filtered.length === 0 ? (
            <ListGroup.Item className="text-muted">
              No repositories found.
            </ListGroup.Item>
          ) : (
            filtered.map((repo) => (
              <ListGroup.Item
                key={repo}
                className="d-flex align-items-center justify-content-between"
              >
                <div className="d-flex align-items-center gap-2">
                  <Folder size={18} />
                  <Link
                    to={`/repo/${encodeURIComponent(repo)}`}
                    className="fw-semibold text-decoration-none"
                  >
                    {repo}
                  </Link>
                </div>

                <Dropdown align="end">
                  <Dropdown.Toggle
                    variant="dark"
                    className="border-0 repo-ellipsis-toggle"
                    bsPrefix="dropdown-toggle"
                  >
                    <MoreVertical size={18} />
                  </Dropdown.Toggle>
                  <Dropdown.Menu className="dropdown-menu-dark">
                    <Dropdown.Item onClick={() => openRename(repo)}>
                      <Pencil size={16} className="me-2" />
                      Rename
                    </Dropdown.Item>
                    <Dropdown.Divider />
                    <Dropdown.Item
                      className="text-danger"
                      onClick={() => openDelete(repo)}
                    >
                      <Trash2 size={16} className="me-2" />
                      Delete
                    </Dropdown.Item>
                  </Dropdown.Menu>
                </Dropdown>
              </ListGroup.Item>
            ))
          )}
        </ListGroup>
        </>
      )}

      {/* Rename modal */}
      <Modal show={renameOpen} onHide={() => setRenameOpen(false)} centered>
        <Modal.Header closeButton>
          <Modal.Title>Rename Repository</Modal.Title>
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
          <div className="text-muted small mt-2">
            Renaming copies files then deletes the old folder (OPFS).
          </div>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setRenameOpen(false)}>
            Cancel
          </Button>
          <Button variant="primary" onClick={confirmRename}>
            Rename
          </Button>
        </Modal.Footer>
      </Modal>

      {/* Create modal */}
      <Modal show={createOpen} onHide={() => setCreateOpen(false)} centered>
        <Modal.Header closeButton>
          <Modal.Title>New Repository</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Form.Group>
            <Form.Label>Repository name</Form.Label>
            <Form.Control
              value={createValue}
              onChange={(e) => setCreateValue(e.target.value)}
              autoFocus
            />
          </Form.Group>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setCreateOpen(false)}>
            Cancel
          </Button>
          <Button variant="primary" onClick={confirmCreate}>
            Create
          </Button>
        </Modal.Footer>
      </Modal>

      {/* Delete confirmation modal */}
      <Modal show={deleteOpen} onHide={() => setDeleteOpen(false)} centered>
        <Modal.Header closeButton>
          <Modal.Title>Delete Repository</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          Are you sure you want to delete <strong>{deleteTarget}</strong>? This
          cannot be undone.
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setDeleteOpen(false)}>
            No
          </Button>
          <Button variant="danger" onClick={confirmDelete}>
            Yes, delete
          </Button>
        </Modal.Footer>
      </Modal>
    </Container>
  );
}
