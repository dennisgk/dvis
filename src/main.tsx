import "bootstrap/dist/css/bootstrap.min.css";
import "katex/dist/katex.min.css";
import ReactDOM from "react-dom/client";
import App from "./pages/App";
import { FileSystemProvider } from "./contexts/FileSystemContext";
import { PythonRunnerProvider } from "./contexts/PythonRunnerContext";
import { BrowserRouter, Route, Routes } from "react-router";
import Repo from "./pages/Repo";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <FileSystemProvider>
      <PythonRunnerProvider>
        <Routes>
          <Route path="/" element={<App />} />
          <Route path="/repo/:name" element={<Repo />} />
        </Routes>
      </PythonRunnerProvider>
    </FileSystemProvider>
  </BrowserRouter>,
);
