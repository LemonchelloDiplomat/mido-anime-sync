import App from "./App";
import { I18nextProvider } from "react-i18next";
import { i18n, i18nReady } from "./i18n.js";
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
      <I18nextProvider i18n={i18n}><App streamingRuntime={streamingRuntime} /></I18nextProvider>
    </React.StrictMode>,
  );
};

// The local library mounts first. Optional native account/runtime discovery
// starts only after IndexedDB has loaded and React has committed the library.
void i18nReady.then(() => {
  renderApp(null);
  window.addEventListener("mido:library-ready", () => {
    void initializeStreamingRuntimeFromHost()
      .then((streamingRuntime) => {
        if (streamingRuntime) void i18nReady.then(() => renderApp(streamingRuntime));
      })
      .catch((error: unknown) => {
        // The app remains usable. The existing Connections screen can retry.
        console.error("Streaming runtime initialization failed:", error);
      });
  }, { once: true });
});
