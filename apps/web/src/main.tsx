import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Buffer } from "buffer";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import "./index.css";

globalThis.Buffer = Buffer;

const queryClient = new QueryClient();

// A test page for the whisper lock. Nothing links to it yet.
const WhisperPage = lazy(() => import("./components/WhisperPage.js"));
const isWhisperPage = window.location.pathname === "/whisper";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Missing #root element");
}

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {isWhisperPage ? (
        <Suspense fallback={null}>
          <WhisperPage />
        </Suspense>
      ) : (
        <App />
      )}
    </QueryClientProvider>
  </StrictMode>,
);
