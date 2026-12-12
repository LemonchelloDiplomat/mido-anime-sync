import App from "./App";
import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/tokens.css";
import "./styles.css";
import { initializeStreamingRuntimeFromHost } from "./services/platform/runtime-bootstrap.js";

/**
 * Mount the application immediately. Native plugin loading and local API
 * discovery are optional capabilities and must never block the local library.
 */
const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error('The application root element "#root" was not found.');
}

const root = ReactDOM.createRoot(rootElement);
const renderApp = (streamingRuntime: Awaited<ReturnType<typeof initializeStreamingRuntimeFromHost>>) => {
  root.render(
    <React.StrictMode>
      <App streamingRuntime={streamingRuntime} />
    </React.StrictMode>,
  );
};

// The local library becomes interactive before any network or native work.
renderApp(null);

void initializeStreamingRuntimeFromHost()
  .then((streamingRuntime) => {
    if (streamingRuntime) renderApp(streamingRuntime);
  })
  .catch((error: unknown) => {
    // The app remains usable. The existing Connections screen can retry.
    console.error("Streaming runtime initialization failed:", error);
  });
