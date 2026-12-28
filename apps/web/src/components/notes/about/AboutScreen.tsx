import { useEffect, useRef } from "react";
import { lookOf } from "../../../notes/designs.js";
import { photographCutOut } from "../../../notes/photos.js";
import { usePhoto } from "../NoteGrid.js";
import "./about.css";
import { Advanced } from "./Advanced.js";

const EXAMPLE = {
  ...lookOf({ id: "about", design: "school", seed: 402 }),
  markSeed: 402,
  text: "I practise my surprised face in the mirror before every birthday.",
};

/** What this project is. `#/about/advanced` starts at the technical half. */
export function AboutScreen({ part }: { part: string }) {
  const advanced = useRef<HTMLElement>(null);
  const note = usePhoto<HTMLDivElement>("about", () => photographCutOut(EXAMPLE));
  const goToAdvanced = () => {
    const isCalm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    advanced.current?.scrollIntoView({ behavior: isCalm ? "auto" : "smooth" });
  };
  const skip = () => {
    // The address can be shared. If it's there already, nothing else would move the page.
    if (part === "advanced") goToAdvanced();
    else window.location.hash = "#/about/advanced";
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the address should move the page.
  useEffect(() => {
    if (part === "advanced") goToAdvanced();
  }, [part]);

  return (
    <main className="about">
      <header className="about-top">
        <div>
          <h1>What is this?</h1>
          <p>
            A place to sell your secrets. You write one on a paper note, fold it and name your
            price. Strangers pay to open it. Nobody knows who you are.
          </p>
          <p>
            It’s an experiment, and all the money here is play money. Every new account gets $500 of
            it, so go wild.
          </p>
          <button type="button" className="pill" onClick={skip}>
            Skip to the advanced part
          </button>
        </div>
        <div ref={note.ref} className="about-note">
          {note.photo && (
            <img src={note.photo} alt={`An unfolded note. It says: ${EXAMPLE.text}`} />
          )}
        </div>
      </header>

      <section className="about-questions">
        <h2>What I’m trying to find out</h2>
        <ul>
          <li>
            Can strangers trade something this private without having to trust each other, or me?
          </li>
          <li>Can a site sell secrets it can’t read?</li>
          <li>Can a payment of a few cents make sense, without a middleman taking most of it?</li>
          <li>Can all of this feel as simple as passing a note in class?</li>
        </ul>
      </section>

      <section className="about-part">
        <h2>How it works</h2>
        <div>
          <ol className="about-steps">
            <li>
              Your browser locks the secret before it leaves your device. I only store scrambled
              text.
            </li>
            <li>
              When someone pays, their money waits in a small program that nobody controls,
              including me.
            </li>
            <li>
              Someone who already knows the secret passes on the key. That’s you, or anyone who
              bought it before. Your browser does it for you while the page is open, or with
              notifications on.
            </li>
            <li>You get paid. If a buyer passed it on, they keep 10% for spreading the gossip.</li>
            <li>If nobody answers in time, the buyer gets the price back.</li>
          </ol>
          <p>
            Each step costs about 2 cents, to cover what it costs to run. I don’t take a cut of the
            price.
          </p>
        </div>
      </section>

      <section className="about-part">
        <h2>The small print, but honest</h2>
        <ul className="about-print">
          <li>Nobody checks whether a secret is true. That’s half the fun.</li>
          <li>
            Nobody reads the notes before they go up either. Don’t post anything that could hurt
            someone, including you.
          </li>
          <li>A buyer can always retell what they read. It’s a secret, after all.</li>
          <li>I can’t reset your 12 words. Lose them and you may lose your account.</li>
          <li>
            Everything gets wiped a few times a year, so don’t keep anything here that you’d miss.
          </li>
        </ul>
      </section>

      <section className="about-part">
        <h2>Who made it</h2>
        <p>
          I’m syntaxval. This is one of several projects I build to try out ideas and show what I
          can do. More on{" "}
          <a className="link" href="https://github.com/syntaxval" target="_blank" rel="noreferrer">
            GitHub
          </a>
          .
        </p>
      </section>

      <Advanced ref={advanced} />
    </main>
  );
}
