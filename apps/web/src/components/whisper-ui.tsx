export const field =
  "w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100";
export const button =
  "rounded-lg bg-amber-400 px-4 py-2 font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50";
export const quietButton =
  "rounded-lg border border-slate-700 px-4 py-2 font-semibold text-slate-100 hover:border-slate-500 disabled:opacity-50";

export function Problem({ error }: { error: Error | null }) {
  return error ? (
    <p role="alert" className="text-sm text-rose-400">
      {error.message}
    </p>
  ) : null;
}
