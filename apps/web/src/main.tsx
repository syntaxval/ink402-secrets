import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Buffer } from "buffer";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";

globalThis.Buffer = Buffer;

const queryClient = new QueryClient();

const { pathname, search } = window.location;
// The way of selling from before the notes. Its links for adding a device start at `/`.
const isOldApp = pathname === "/old" || new URLSearchParams(search).has("pair");
if (pathname === "/whisper") window.history.replaceState(null, "", "/");

const Page = isOldApp
  ? lazy(() => import("./App.js").then(({ App }) => ({ default: App })))
  : lazy(() => import("./components/notes/NotesApp.js"));

if (isOldApp) {
  document.documentElement.classList.add("dark");
  document.body.className =
    "bg-slate-950 text-slate-100 antialiased selection:bg-amber-400/30 selection:text-amber-200";
}

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Missing #root element");
}

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Suspense fallback={null}>
        <Page />
      </Suspense>
    </QueryClientProvider>
  </StrictMode>,
);
