import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Buffer } from "buffer";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";

globalThis.Buffer = Buffer;

const queryClient = new QueryClient();

// Loaded after the line above, because Stellar's code needs Buffer.
const NotesApp = lazy(() => import("./components/notes/NotesApp.js"));

// Old addresses, such as /whisper and /old, lead to the only page there is.
if (window.location.pathname !== "/") window.history.replaceState(null, "", "/");

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Missing #root element");
}

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Suspense fallback={null}>
        <NotesApp />
      </Suspense>
    </QueryClientProvider>
  </StrictMode>,
);
