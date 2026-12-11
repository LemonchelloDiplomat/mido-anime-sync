import App from "./App";
import React from "react";
import ReactDOM from "react-dom/client";
import "./styles.css";
import { initializeStreamingRuntimeFromHost } from "./services/platform/runtime-bootstrap.js";
import { installGlobalDiagnosticHandlers, logDiagnostic, normalizeDiagnosticError } from "./services/diagnostics.js";

/** Initialize native adapters before React renders; web builds remain local-only. */
installGlobalDiagnosticHandlers();
void logDiagnostic({ level: "INFO", category: "Application", operation: "startup", message: "Запуск Mido Anime Sync.", details: { userAgent: navigator.userAgent } });
void initializeStreamingRuntimeFromHost()
  .catch((error: unknown) => {
    const normalized = normalizeDiagnosticError(error);
    void logDiagnostic({ level: "ERROR", category: "Streaming runtime", operation: "initialize", message: normalized.message, details: { errorName: normalized.name, ...(normalized.stack ? { stack: normalized.stack } : {}) } });
    // Keep the local library usable if native plugin installation is incomplete.
    console.error("Native streaming runtime initialization failed:", error);
    return null;
  })
  .then((streamingRuntime) => {
    ReactDOM.createRoot(document.getElementById("root")!).render(
      <React.StrictMode>
        <App streamingRuntime={streamingRuntime} />
      </React.StrictMode>,
    );
  });
