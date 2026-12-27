import { MESSAGE_LIMITS } from "@ink402/shared";
import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { sendMessage } from "../../lib/messages.js";
import { Ease } from "./Ease.js";

/** Write to the people who run this site. */
export function ContactScreen() {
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
            <h1>Thank you. We got it.</h1>
            <a href="#/" className="pill">
              Back to sealed
            </a>
          </div>
        ) : (
          <>
            <h1>Write to us.</h1>
            <form onSubmit={submit}>
              <label>
                Your message
                <textarea
                  required
                  maxLength={MESSAGE_LIMITS.textChars}
                  placeholder="What’s on your mind?"
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                />
              </label>
              <label>
                Where we can answer you, if you want us to
                <input
                  maxLength={MESSAGE_LIMITS.replyToChars}
                  placeholder="An email address, for example"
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
            <p>
              Is something wrong with a note? Open it and choose “Report”. We delete messages after{" "}
              {MESSAGE_LIMITS.keptDays} days. Never send us your 12 words, and nobody from here will
              ask for them.
            </p>
          </>
        )}
      </Ease>
    </main>
  );
}
