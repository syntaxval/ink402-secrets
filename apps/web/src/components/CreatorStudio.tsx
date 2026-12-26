import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ExternalLink,
  Eye,
  Layers,
  Loader2,
  Pencil,
  PlusCircle,
  SearchCheck,
  Upload,
} from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { formatUsd, type StudioSection } from "../lib/format.js";
import {
  type AutographVerifyResult,
  fetchStudioItems,
  type HttpTraceEntry,
  publishCreatorItem,
  type StudioItemSummary,
  updateStudioItem,
  verifyImageAutograph,
} from "../lib/x402-client.js";
import { KindIcon } from "./KindIcon.js";

export interface CreatorStudioProps {
  section: StudioSection;
  onSectionChange: (section: StudioSection) => void;
  activeAddress: string | null;
  verifiedHandle?: string | null;
  verifiedDisplayName?: string | null;
  onPublished: (trace: HttpTraceEntry) => void;
  onError: (message: string | null) => void;
}

export function CreatorStudio({
  section,
  onSectionChange,
  activeAddress,
  verifiedHandle,
  verifiedDisplayName,
  onPublished,
  onError,
}: CreatorStudioProps) {
  const queryClient = useQueryClient();

  // Manage Drops inline edit state
  const [editingSlug, setEditingSlug] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editSummary, setEditSummary] = useState("");
  const [editPrice, setEditPrice] = useState("");

  // Publish New form state
  const [title, setTitle] = useState("");
  const [creatorName, setCreatorName] = useState(
    verifiedDisplayName ?? (verifiedHandle ? `@${verifiedHandle}` : "Independent Creator"),
  );

  useEffect(() => {
    if (verifiedDisplayName) {
      setCreatorName(verifiedDisplayName);
    } else if (verifiedHandle) {
      setCreatorName(`@${verifiedHandle}`);
    }
  }, [verifiedDisplayName, verifiedHandle]);
  const [summary, setSummary] = useState("");
  const [kind, setKind] = useState<"photo" | "video" | "audio" | "recipe" | "essay" | "dataset">(
    "photo",
  );
  const [accessMode, setAccessMode] = useState<"unlock_once" | "pay_per_call">("unlock_once");
  const [priceUsdc, setPriceUsdc] = useState("0.25");
  const [contentText, setContentText] = useState("");
  const [uploadFile, setUploadFile] = useState<File | null>(null);

  // Verify Leak state
  const [verifyResult, setVerifyResult] = useState<AutographVerifyResult | null>(null);

  const studioQuery = useQuery({
    queryKey: ["studio-items"],
    queryFn: fetchStudioItems,
  });

  const updateStudioItemMutation = useMutation({
    mutationFn: ({
      slug,
      patch,
    }: {
      slug: string;
      patch: { title?: string; summary?: string; priceUsdc?: string; archived?: boolean };
    }) => updateStudioItem(slug, patch),
    onSuccess: () => {
      onError(null);
      setEditingSlug(null);
      void queryClient.invalidateQueries({ queryKey: ["studio-items"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog"] });
    },
    onError: (err) => onError(err.message),
  });

  const publishMutation = useMutation({
    mutationFn: publishCreatorItem,
    onSuccess: (created) => {
      onError(null);
      setTitle("");
      setSummary("");
      setContentText("");
      setUploadFile(null);
      onPublished({
        id: crypto.randomUUID(),
        timestamp: new Date().toLocaleTimeString(),
        step: "POST /api/items",
        status: 201,
        summary: `Published "${created.title}" (${created.currentPriceUsdc} USDC) to PostgreSQL`,
      });
      void queryClient.invalidateQueries({ queryKey: ["catalog"] });
      void queryClient.invalidateQueries({ queryKey: ["studio-items"] });
    },
    onError: (err) => onError(err.message),
  });

  const verifyMutation = useMutation({
    mutationFn: verifyImageAutograph,
    onSuccess: (res) => {
      onError(null);
      setVerifyResult(res);
    },
    onError: (err) => onError(err.message),
  });

  function startEditingDrop(item: StudioItemSummary) {
    setEditingSlug(item.slug);
    setEditTitle(item.title);
    setEditSummary(item.summary);
    setEditPrice(item.pricing.priceUsdc);
  }

  function handlePublishSubmit(e: FormEvent) {
    e.preventDefault();
    const form = new FormData();
    form.append("title", title);
    form.append("creatorName", creatorName);
    if (activeAddress) {
      form.append("creatorAddress", activeAddress);
    }
    form.append("summary", summary);
    form.append("kind", kind);
    form.append("accessMode", accessMode);
    form.append("priceUsdc", priceUsdc);
    if ((kind === "photo" || kind === "video" || kind === "audio") && uploadFile) {
      form.append("file", uploadFile);
    } else {
      form.append("contentText", contentText);
    }
    publishMutation.mutate(form);
  }

  const drops = studioQuery.data ?? [];
  const totalEarnings = drops.reduce((sum, d) => sum + (Number(d.totalRevenueUsdc) || 0), 0);
  const totalSales = drops.reduce((sum, d) => sum + d.salesCount, 0);
  const liveCount = drops.filter((d) => !d.archived).length;

  return (
    <div className="grid gap-6 lg:grid-cols-[230px_1fr] items-start">
      <aside className="space-y-3">
        <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-3 space-y-1">
          <div className="px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Creator Studio
          </div>
          <button
            type="button"
            onClick={() => onSectionChange("manage")}
            className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold transition ${
              section === "manage"
                ? "bg-slate-800 text-slate-50 shadow-sm"
                : "text-slate-300 hover:bg-slate-800/60 hover:text-slate-100"
            }`}
          >
            <Layers className="h-4 w-4 text-emerald-400" />
            Manage Drops
          </button>
          <button
            type="button"
            onClick={() => onSectionChange("publish")}
            className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold transition ${
              section === "publish"
                ? "bg-amber-400/15 text-amber-200 ring-1 ring-amber-400/30"
                : "text-slate-300 hover:bg-slate-800/60 hover:text-slate-100"
            }`}
          >
            <PlusCircle className="h-4 w-4 text-amber-400" />
            Publish New
          </button>
          <button
            type="button"
            onClick={() => onSectionChange("verify")}
            className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold transition ${
              section === "verify"
                ? "bg-sky-500/15 text-sky-200 ring-1 ring-sky-400/30"
                : "text-slate-300 hover:bg-slate-800/60 hover:text-slate-100"
            }`}
          >
            <SearchCheck className="h-4 w-4 text-sky-400" />
            Verify Leak
          </button>
        </div>

        <div className="rounded-2xl border border-slate-800/80 bg-slate-900/40 p-3.5 text-[11px] text-slate-400 space-y-1">
          <div className="font-semibold text-slate-200">Creator Economics</div>
          <p className="leading-relaxed">
            You keep <strong className="text-emerald-300">98%</strong> of every sale and{" "}
            <strong className="text-rose-300">100%</strong> of fan tips — settled directly to your
            wallet.
          </p>
        </div>
      </aside>

      <div>
        {section === "manage" ? (
          <section className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-slate-50">
                  Your Drops &amp; Earnings
                </h2>
                <p className="text-xs text-slate-400">
                  Private analytics from your store — item titles stay hidden on-chain.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSectionChange("publish")}
                className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-amber-300"
              >
                <PlusCircle className="h-3.5 w-3.5" />
                Publish New Drop
              </button>
            </div>

            {/* Private Creator KPI Strip */}
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-2xl border border-slate-800/80 bg-slate-900/60 p-4">
                <div className="text-[11px] font-medium text-slate-400">Total Earnings</div>
                <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-300">
                  {studioQuery.isPending ? (
                    <span
                      aria-hidden="true"
                      className="skeleton-pill inline-block h-7 w-24 rounded-md align-middle"
                    />
                  ) : (
                    formatUsd(totalEarnings)
                  )}
                </div>
              </div>
              <div className="rounded-2xl border border-slate-800/80 bg-slate-900/60 p-4">
                <div className="text-[11px] font-medium text-slate-400">Total Unlocks</div>
                <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-100">
                  {studioQuery.isPending ? (
                    <span
                      aria-hidden="true"
                      className="skeleton-pill inline-block h-7 w-14 rounded-md align-middle"
                    />
                  ) : (
                    totalSales
                  )}
                </div>
              </div>
              <div className="rounded-2xl border border-slate-800/80 bg-slate-900/60 p-4">
                <div className="text-[11px] font-medium text-slate-400">Live Drops</div>
                <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-amber-300">
                  {studioQuery.isPending ? (
                    <span
                      aria-hidden="true"
                      className="skeleton-pill inline-block h-7 w-20 rounded-md align-middle"
                    />
                  ) : (
                    <>
                      {liveCount}{" "}
                      <span className="text-xs font-normal text-slate-500">
                        / {drops.length} total
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Drop Management List */}
            <div className="space-y-3">
              {studioQuery.isLoading ? (
                <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-800 bg-slate-900/40 py-12 text-xs text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading your drops…
                </div>
              ) : drops.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 py-12 text-center text-xs text-slate-400">
                  No drops published yet. Click <strong>Publish New Drop</strong> to get started.
                </div>
              ) : (
                drops.map((drop) => {
                  const isEditing = editingSlug === drop.slug;
                  return (
                    <div
                      key={drop.slug}
                      className={`rounded-2xl border p-4 transition ${
                        drop.archived
                          ? "border-slate-800/60 bg-slate-900/30 opacity-75"
                          : "border-slate-800/90 bg-slate-900/60"
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-950 ring-1 ring-slate-800">
                            <KindIcon kind={drop.kind} />
                          </div>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-sm font-semibold text-slate-100">{drop.title}</h3>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  drop.archived
                                    ? "bg-slate-800 text-slate-400"
                                    : "bg-emerald-500/15 text-emerald-300"
                                }`}
                              >
                                {drop.archived ? "Archived" : "Live"}
                              </span>
                              <span className="rounded-full bg-slate-800/80 px-2 py-0.5 font-mono text-[10px] text-amber-300">
                                {formatUsd(drop.currentPriceUsdc)}
                              </span>
                            </div>
                            <p className="line-clamp-1 text-xs text-slate-400">{drop.summary}</p>
                            <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[11px] text-slate-500">
                              <span>
                                <strong className="font-mono text-slate-300">
                                  {drop.salesCount}
                                </strong>{" "}
                                {drop.salesCount === 1 ? "unlock" : "unlocks"}
                              </span>
                              <span>·</span>
                              <span>
                                Earned{" "}
                                <strong className="font-mono text-emerald-300">
                                  {formatUsd(drop.totalRevenueUsdc)}
                                </strong>
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              isEditing ? setEditingSlug(null) : startEditingDrop(drop)
                            }
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            {isEditing ? "Close" : "Edit"}
                          </button>
                          <button
                            type="button"
                            disabled={updateStudioItemMutation.isPending}
                            title={
                              drop.archived
                                ? "Make visible again on Discover"
                                : "Hide from Discover for new buyers (existing buyers keep lifetime access)"
                            }
                            onClick={() =>
                              updateStudioItemMutation.mutate({
                                slug: drop.slug,
                                patch: { archived: !drop.archived },
                              })
                            }
                            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
                              drop.archived
                                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20"
                                : "border-slate-700 bg-slate-950/70 text-slate-300 hover:border-amber-400/40 hover:text-amber-200"
                            }`}
                          >
                            {drop.archived ? (
                              <>
                                <Eye className="h-3.5 w-3.5" />
                                Republish
                              </>
                            ) : (
                              <>
                                <Archive className="h-3.5 w-3.5" />
                                Unpublish
                              </>
                            )}
                          </button>
                        </div>
                      </div>

                      {isEditing && (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            updateStudioItemMutation.mutate({
                              slug: drop.slug,
                              patch: {
                                title: editTitle,
                                summary: editSummary,
                                priceUsdc: editPrice,
                              },
                            });
                          }}
                          className="mt-4 grid gap-3 border-t border-slate-800/80 pt-4 sm:grid-cols-2"
                        >
                          <div className="space-y-1">
                            <label
                              htmlFor={`edit-title-${drop.slug}`}
                              className="text-[11px] font-medium text-slate-400"
                            >
                              Title
                            </label>
                            <input
                              id={`edit-title-${drop.slug}`}
                              required
                              value={editTitle}
                              onChange={(e) => setEditTitle(e.target.value)}
                              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                            />
                          </div>
                          <div className="space-y-1">
                            <label
                              htmlFor={`edit-price-${drop.slug}`}
                              className="text-[11px] font-medium text-slate-400"
                            >
                              Price ($), applies to future buyers
                            </label>
                            <input
                              id={`edit-price-${drop.slug}`}
                              value={editPrice}
                              onChange={(e) => setEditPrice(e.target.value)}
                              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 disabled:opacity-50"
                            />
                          </div>
                          <div className="space-y-1 sm:col-span-2">
                            <label
                              htmlFor={`edit-summary-${drop.slug}`}
                              className="text-[11px] font-medium text-slate-400"
                            >
                              Public Summary
                            </label>
                            <input
                              id={`edit-summary-${drop.slug}`}
                              required
                              value={editSummary}
                              onChange={(e) => setEditSummary(e.target.value)}
                              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                            />
                          </div>
                          <div className="flex items-center justify-between sm:col-span-2">
                            <span className="text-[11px] text-slate-500">
                              Existing buyers always keep lifetime access to their autographed copy.
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingSlug(null)}
                                className="cursor-pointer rounded-xl border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                              >
                                Cancel
                              </button>
                              <button
                                type="submit"
                                disabled={updateStudioItemMutation.isPending}
                                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-slate-100 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-white disabled:opacity-60"
                              >
                                {updateStudioItemMutation.isPending && (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                )}
                                Save Changes
                              </button>
                            </div>
                          </div>
                        </form>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        ) : section === "publish" ? (
          <section className="rounded-3xl border border-slate-800/90 bg-slate-900/60 p-6 space-y-5">
            <div>
              <h3 className="text-lg font-semibold tracking-tight text-slate-50">
                Publish a New Drop
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Upload a photo, video, audio track, recipe, or API dataset. Every buyer receives a
                uniquely autographed copy automatically.
              </p>
            </div>

            <form onSubmit={handlePublishSubmit} className="grid gap-5 md:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="studio-title" className="text-xs font-medium text-slate-300">
                  Title
                </label>
                <input
                  id="studio-title"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Midnight Tokyo Street Photo (RAW)"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-xs text-slate-100 placeholder:text-slate-500"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="studio-creator" className="text-xs font-medium text-slate-300">
                  Creator Name
                </label>
                <input
                  id="studio-creator"
                  value={creatorName}
                  onChange={(e) => setCreatorName(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-xs text-slate-100"
                />
              </div>

              <div className="space-y-1.5 md:col-span-2">
                <label htmlFor="studio-summary" className="text-xs font-medium text-slate-300">
                  Public Teaser Summary
                </label>
                <input
                  id="studio-summary"
                  required
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder="A short hook buyers see before unlocking…"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-xs text-slate-100 placeholder:text-slate-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3 md:col-span-2">
                <div className="space-y-1.5">
                  <label htmlFor="studio-kind" className="text-xs font-medium text-slate-300">
                    Format
                  </label>
                  <select
                    id="studio-kind"
                    value={kind}
                    onChange={(e) =>
                      setKind(
                        e.target.value as
                          | "photo"
                          | "video"
                          | "audio"
                          | "recipe"
                          | "essay"
                          | "dataset",
                      )
                    }
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-slate-100"
                  >
                    <option value="photo">Photo (PNG / JPEG)</option>
                    <option value="video">Video (MP4 / MOV / WebM)</option>
                    <option value="audio">Audio (WAV / MP3 / M4A)</option>
                    <option value="recipe">Recipe (Markdown)</option>
                    <option value="essay">Essay / Story</option>
                    <option value="dataset">JSON Dataset / API</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="studio-access" className="text-xs font-medium text-slate-300">
                    Access License
                  </label>
                  <select
                    id="studio-access"
                    value={accessMode}
                    onChange={(e) =>
                      setAccessMode(e.target.value as "unlock_once" | "pay_per_call")
                    }
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-slate-100"
                  >
                    <option value="unlock_once">Buy Once · Keep Forever</option>
                    <option value="pay_per_call">Pay Per Call (API)</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1.5 md:col-span-2">
                <label htmlFor="studio-price" className="text-xs font-medium text-slate-300">
                  Price ($)
                </label>
                <input
                  id="studio-price"
                  required
                  inputMode="decimal"
                  value={priceUsdc}
                  onChange={(e) => setPriceUsdc(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
                />
              </div>

              {kind === "photo" || kind === "video" || kind === "audio" ? (
                <div className="space-y-1.5 md:col-span-2">
                  <label htmlFor="studio-file" className="text-xs font-medium text-slate-300">
                    {kind === "video"
                      ? "Master Video File (MP4 / MOV / WebM)"
                      : kind === "audio"
                        ? "Master Audio File (WAV / MP3 / M4A)"
                        : "Master Image File (PNG / JPEG)"}
                  </label>
                  <input
                    id="studio-file"
                    type="file"
                    required
                    accept={
                      kind === "video"
                        ? "video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
                        : kind === "audio"
                          ? "audio/wav,audio/mpeg,audio/mp4,audio/x-m4a,.wav,.mp3,.m4a"
                          : "image/png,image/jpeg"
                    }
                    onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-xs text-slate-300"
                  />
                </div>
              ) : (
                <div className="space-y-1.5 md:col-span-2">
                  <label htmlFor="studio-content" className="text-xs font-medium text-slate-300">
                    Content Body
                  </label>
                  <textarea
                    id="studio-content"
                    required
                    rows={4}
                    value={contentText}
                    onChange={(e) => setContentText(e.target.value)}
                    placeholder="Paste your full secret recipe, essay, or JSON payload…"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-xs text-slate-100"
                  />
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 md:col-span-2 pt-2">
                <button
                  type="button"
                  onClick={() => onSectionChange("manage")}
                  className="cursor-pointer rounded-full border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={publishMutation.isPending}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-amber-400 px-5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-60"
                >
                  {publishMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {publishMutation.isPending ? "Publishing…" : "Publish Drop"}
                </button>
              </div>
            </form>
          </section>
        ) : (
          <section className="rounded-2xl border border-slate-800 bg-slate-900/50 p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
                <SearchCheck className="h-4 w-4 text-sky-400" />
                Forensic Autograph Leak Verifier (“Who Dun It?”)
              </h3>
              <span className="text-xs text-slate-400">
                Survives EXIF stripping &amp; JPEG re-compression
              </span>
            </div>

            <p className="mb-4 text-xs text-slate-400">
              Drop any unlocked Photo (PNG/JPEG), Video (MP4/MOV/WebM), or Audio (WAV/MP3/M4A) —
              even after re-exporting or stripping metadata — to extract the hidden 64-bit watermark
              and trace it back to the buyer&apos;s Stellar transaction.
            </p>

            <label
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer.files[0];
                if (file) verifyMutation.mutate(file);
              }}
              className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-700 bg-slate-950/70 px-6 py-7 text-center transition hover:border-sky-400/60 hover:bg-slate-950"
            >
              {verifyMutation.isPending ? (
                <Loader2 className="h-6 w-6 animate-spin text-sky-400" />
              ) : (
                <Upload className="h-6 w-6 text-slate-400" />
              )}
              <span className="text-xs font-medium text-slate-200">
                {verifyMutation.isPending
                  ? "Running forensic watermark extraction (DCT / FFT / 64-bit A/B)…"
                  : "Drop a Photo (PNG/JPEG), Video (MP4/MOV), or Audio (WAV/MP3) to trace the buyer"}
              </span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm,audio/wav,audio/mpeg,audio/mp4,audio/x-m4a,.mp4,.mov,.webm,.wav,.mp3,.m4a"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) verifyMutation.mutate(file);
                }}
              />
            </label>

            {verifyResult && (
              <div
                className={`mt-4 rounded-xl border p-4 font-mono text-xs ${
                  verifyResult.detected
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-100"
                    : "border-slate-700 bg-slate-950 text-slate-300"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">
                    {verifyResult.detected
                      ? `AUTOGRAPH DETECTED (${(verifyResult.mediaType ?? "image").toUpperCase()}) • ID: ${verifyResult.autographId}`
                      : "No valid ink402 perceptual autograph detected"}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    Confidence: {(verifyResult.confidence * 100).toFixed(1)}% •{" "}
                    {verifyResult.mediaType === "video"
                      ? `${verifyResult.blocksSampled} A/B segments`
                      : `CRC-16: ${verifyResult.crcValid ? "VALID" : "FAIL"} • ${verifyResult.blocksSampled} blocks`}
                  </span>
                </div>
                {verifyResult.variantSequence && (
                  <div className="mt-2 truncate text-[10px] text-violet-300">
                    64-bit A/B Sequence: {verifyResult.variantSequence}
                  </div>
                )}

                {verifyResult.matchedPurchase && (
                  <div className="mt-3 space-y-1 border-t border-emerald-500/20 pt-3 text-[11px]">
                    <div>
                      <span className="text-slate-400">Item:</span>{" "}
                      {verifyResult.matchedPurchase.itemSlug}
                    </div>
                    <div className="truncate">
                      <span className="text-slate-400">Buyer (Leaker) Address:</span>{" "}
                      <span className="text-amber-300">
                        {verifyResult.matchedPurchase.buyerAddress}
                      </span>
                    </div>
                    <div className="truncate">
                      <span className="text-slate-400">Stellar Tx Hash:</span>{" "}
                      {verifyResult.matchedPurchase.txHash}
                    </div>
                    {verifyResult.explorerUrl && (
                      <a
                        href={verifyResult.explorerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-1 inline-flex items-center gap-1 text-sky-400 underline hover:text-sky-300"
                      >
                        Verify On-Chain Purchase on Stellar Expert
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
