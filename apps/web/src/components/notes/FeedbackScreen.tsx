import { MESSAGE_LIMITS } from "@ink402/shared";
import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { sendMessage } from "../../lib/wallet-api.js";
import { Ease } from "./Ease.js";

export function FeedbackScreen() {
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState("");
  const send = useMutation({ mutationFn: () => sendMessage({ text, replyTo }) });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send.mutate();
  };
  return (
    <main className="write">
      <Ease view={send.isSuccess ? "sent" : "form"} hasMovingHeight>
        {send.isSuccess ? (
          <div aria-live="polite">
            <h1>Thanks. My lips are sealed.</h1>
            <a href="#/" className="pill">
              Back to sealed
            </a>
          </div>
        ) : (
          <>
            <h1>Psst. What do you really think?</h1>
            <form onSubmit={submit}>
              <label>
                Your message
                <textarea
                  required
                  maxLength={MESSAGE_LIMITS.textChars}
                  placeholder="Be honest. I can take it."
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                />
              </label>
              <label>
                An email address, if you’d like an answer
                <input
                  maxLength={MESSAGE_LIMITS.replyToChars}
                  placeholder="Optional"
                  autoComplete="email"
                  value={replyTo}
                  onChange={(event) => setReplyTo(event.target.value)}
                />
              </label>
              <div className="end">
                <button type="submit" className="pill" disabled={!text.trim() || send.isPending}>
                  {send.isPending ? "Sending" : "Send"}
                </button>
                {send.error && <span role="alert">{send.error.message}</span>}
              </div>
            </form>
          </>
        )}
      </Ease>
    </main>
  );
}
