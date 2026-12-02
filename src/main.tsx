import App from "./App";
import React from "react";
import ReactDOM from "react-dom/client";
import "./styles.css";
import { initializeStreamingRuntimeFromHost } from "./services/platform/runtime-bootstrap.js";

/** Initialize native adapters before React renders; web builds remain local-only. */
void initializeStreamingRuntimeFromHost()
  .catch((error: unknown) => {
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
