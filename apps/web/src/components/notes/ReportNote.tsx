import { MESSAGE_LIMITS, REPORT_REASONS, type ReportReason } from "@ink402/shared";
import type { ListedSecret, Person } from "@ink402/whisper";
import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { sendMessage } from "../../lib/messages.js";
import { Ease } from "./Ease.js";
import { useDialog } from "./use-dialog.js";

const REASONS = Object.entries(REPORT_REASONS) as [ReportReason, string][];

interface ReportNoteProps {
  secret: ListedSecret;
  /** Someone who can read the note. They can show it to us. */
  reader: Person | null;
}

export function ReportNote(props: ReportNoteProps) {
  const [isAsking, setIsAsking] = useState(false);
  return (
    <>
      <button type="button" className="corner" onClick={() => setIsAsking(true)}>
        Report
      </button>
      {isAsking && <ReportDialog {...props} onClose={() => setIsAsking(false)} />}
    </>
  );
}

function ReportDialog({ secret, reader, onClose }: ReportNoteProps & { onClose: () => void }) {
  const { close, ...dialog } = useDialog();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [text, setText] = useState("");
  const [isShowing, setIsShowing] = useState(false);
  const report = useMutation({
    mutationFn: async (chosen: ReportReason) => {
      const key = isShowing && reader ? await reader.keyOf(secret.id) : null;
      await sendMessage({ text, replyTo: "", secretId: secret.id, reason: chosen, key });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (reason) report.mutate(reason);
  };
  const leave = () => close(onClose);
  return (
    <dialog
      {...dialog}
      aria-labelledby="report-title"
      onCancel={(event) => {
        event.preventDefault();
        leave();
      }}
      onClose={onClose}
    >
      <Ease view={report.isSuccess ? "sent" : "form"} hasMovingHeight className="step">
        {report.isSuccess ? (
          <>
            <h2 id="report-title">Thank you</h2>
            <p>We’ll look at it. If it has to go, nobody new can buy it.</p>
            <button type="button" className="pill" onClick={leave}>
              Done
            </button>
          </>
        ) : (
          <form onSubmit={submit}>
            <h2 id="report-title">What’s wrong with this note?</h2>
            <fieldset>
              <legend className="only-read-aloud">What’s wrong with it</legend>
              {REASONS.map(([id, label]) => (
                <label key={id}>
                  <input
                    type="radio"
                    name="reason"
                    checked={reason === id}
                    onChange={() => setReason(id)}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
            <textarea
              aria-label="Anything we should know"
              placeholder="Anything we should know"
              rows={2}
              maxLength={MESSAGE_LIMITS.textChars}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
            {reader ? (
              <label>
                <input
                  type="checkbox"
                  checked={isShowing}
                  onChange={(event) => setIsShowing(event.target.checked)}
                />
                Show us what it says. We can’t read it unless you do.
              </label>
            ) : (
              <p>We can’t read sealed notes. We only see the line that you see.</p>
            )}
            <button type="submit" className="pill" disabled={!reason || report.isPending}>
              {report.isPending ? "Sending" : "Report it"}
            </button>
            {report.error && <p role="alert">{report.error.message}</p>}
            <button type="button" className="link" onClick={leave}>
              Never mind
            </button>
          </form>
        )}
      </Ease>
    </dialog>
  );
}
