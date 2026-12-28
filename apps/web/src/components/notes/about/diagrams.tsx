import type { ReactNode } from "react";
import { InkMark } from "../InkMark.js";

/** What moves along an arrow. The colours mean the same in every diagram. */
type Kind = "secret" | "money" | "plain";

/** Every drawing exists twice, once for wide windows and once for phones. CSS shows one of them. */
function Figure({ label, wide, tall }: { label: string; wide: Drawing; tall: Drawing }) {
  return (
    <figure className="diagram">
      {[wide, tall].map(({ size: [width, height], content }, index) => (
        <svg
          // biome-ignore lint/suspicious/noArrayIndexKey: there are always these two.
          key={index}
          className={index === 0 ? "wide" : "tall"}
          viewBox={`-2 -2 ${width + 4} ${height + 4}`}
          role="img"
          aria-label={label}
        >
          {content}
        </svg>
      ))}
      <figcaption>
        <span data-kind="secret">Locked text and keys</span>
        <span data-kind="money">Money</span>
        <span data-kind="plain">Everything else</span>
      </figcaption>
    </figure>
  );
}

interface Drawing {
  size: [number, number];
  content: ReactNode;
}

/** A line with an arrowhead at its end. `points` are corners, with rounded bends between them. */
function Arrow({ points, kind }: { points: Array<[number, number]>; kind: Kind }) {
  const [endX, endY] = points.at(-1) as [number, number];
  const [beforeX, beforeY] = points.at(-2) as [number, number];
  const angle = (Math.atan2(endY - beforeY, endX - beforeX) * 180) / Math.PI;
  return (
    <g className="arrow" data-kind={kind}>
      <path d={rounded(points)} />
      <path d="M-9 -5L0 0L-9 5" transform={`translate(${endX} ${endY}) rotate(${angle})`} />
    </g>
  );
}

const BEND = 16;

function rounded(points: Array<[number, number]>) {
  return points
    .map(([x, y], index) => {
      const before = points[index - 1];
      const after = points[index + 1];
      if (!before) return `M${x} ${y}`;
      if (!after) return `L${x} ${y}`;
      const [ax, ay] = towards([x, y], before);
      const [bx, by] = towards([x, y], after);
      return `L${ax} ${ay}Q${x} ${y} ${bx} ${by}`;
    })
    .join("");
}

function towards([x, y]: [number, number], [toX, toY]: [number, number]) {
  const part = BEND / Math.hypot(toX - x, toY - y);
  return [x + (toX - x) * part, y + (toY - y) * part];
}

/**
 * Text that lines can pass behind. The outline is a copy of its own underneath, because Safari
 * paints one letter after the other, so the outline of each would cover the letter before it.
 */
function Outlined({ children }: { children: ReactNode }) {
  return (
    <>
      <g className="outline">{children}</g>
      {children}
    </>
  );
}

function Lines({ x, y, lines }: { x: number; y: number; lines: string[] }) {
  return (
    <Outlined>
      <text x={x} y={y} textAnchor="middle">
        {lines.map((line, index) => (
          <tspan key={line} x={x} dy={index === 0 ? 0 : 17}>
            {line}
          </tspan>
        ))}
      </text>
    </Outlined>
  );
}

const PLACES = [
  {
    name: "Your browser",
    made: "React, three.js, Web Crypto",
    does: ["Locks and opens secrets", "Keeps the keys", "Signs every payment", "Passes keys on"],
  },
  {
    name: "My server",
    made: "Cloudflare, Hono, SQLite",
    does: ["Stores the locked text", "Sends transactions", "Pays the network", "Never has a key"],
  },
  {
    name: "Stellar",
    made: "Soroban contracts in Rust",
    does: ["Holds waiting money", "Checks every key", "Has everyone’s account", "Pays the author"],
  },
] as const;

const BOX = { width: 256, height: 204 };

function Place({ x, y, index }: { x: number; y: number; index: 0 | 1 | 2 }) {
  const { name, made, does } = PLACES[index];
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect className="box" width={BOX.width} height={BOX.height} rx="18" />
      <text x="22" y="38" className="name">
        {name}
      </text>
      <text x="22" y="61" className="made">
        {made}
      </text>
      {does.map((line, row) => (
        <text key={line} x="22" y={100 + row * 25} className="does">
          {line}
        </text>
      ))}
    </g>
  );
}

export function Architecture() {
  return (
    <Figure
      label="Your browser sends locked text and signed orders to my server. The server sends transactions to Stellar and pays the network. The browser reads Stellar directly to check on the server. The server wakes a closed browser through Apple, Google or Mozilla."
      wide={{
        size: [1080, 372],
        content: (
          <>
            <Place x={0} y={84} index={0} />
            <Place x={412} y={84} index={1} />
            <Place x={824} y={84} index={2} />
            <Arrow
              kind="secret"
              points={[
                [264, 160],
                [404, 160],
              ]}
            />
            <Lines x={334} y={128} lines={["Locked text,", "signed orders"]} />
            <Arrow
              kind="money"
              points={[
                [676, 160],
                [816, 160],
              ]}
            />
            <Lines x={746} y={128} lines={["Transactions,", "network fees"]} />
            <Arrow
              kind="plain"
              points={[
                [540, 76],
                [540, 30],
                [128, 30],
                [128, 76],
              ]}
            />
            <Lines
              x={334}
              y={18}
              lines={["Wakes a closed page, through Apple, Google or Mozilla"]}
            />
            <Arrow
              kind="plain"
              points={[
                [952, 296],
                [952, 342],
                [128, 342],
                [128, 296],
              ]}
            />
            <Lines
              x={540}
              y={364}
              lines={["Reads prices, payments and accounts directly, to check on the server"]}
            />
          </>
        ),
      }}
      tall={{
        size: [340, 800],
        content: (
          <>
            <Place x={0} y={0} index={0} />
            <Place x={0} y={298} index={1} />
            <Place x={0} y={596} index={2} />
            <Arrow
              kind="secret"
              points={[
                [60, 212],
                [60, 290],
              ]}
            />
            <Lines x={116} y={247} lines={["Locked text,", "signed orders"]} />
            <Arrow
              kind="plain"
              points={[
                [182, 290],
                [182, 212],
              ]}
            />
            <Lines x={226} y={247} lines={["Wakes a", "closed page"]} />
            <Arrow
              kind="money"
              points={[
                [60, 510],
                [60, 588],
              ]}
            />
            <Lines x={118} y={545} lines={["Transactions,", "network fees"]} />
            <Arrow
              kind="plain"
              points={[
                [264, 698],
                [312, 698],
                [312, 102],
                [264, 102],
              ]}
            />
            <g transform="translate(332 400) rotate(-90)">
              <Lines x={0} y={0} lines={["Reads Stellar directly, to check on the server"]} />
            </g>
          </>
        ),
      }}
    />
  );
}

const LANES = ["Author", "My server", "Stellar", "Buyer"];

/** Who sends what to whom, by their place in `LANES`. */
const SALE: Array<{ name: string; steps: Array<[number, number, string, Kind]> }> = [
  {
    name: "Seal",
    steps: [
      [0, 1, "Locked text, signed order", "secret"],
      [1, 2, "seal() with lock, price, fingerprint", "plain"],
    ],
  },
  {
    name: "Ask",
    steps: [
      [1, 3, "Locked text", "secret"],
      [2, 3, "Price and fingerprint to compare", "plain"],
      [3, 1, "Signed order to pay", "plain"],
      [1, 2, "ask() puts the price in the contract", "money"],
    ],
  },
  {
    name: "Tell",
    steps: [
      [1, 0, "Someone paid", "plain"],
      [2, 0, "Proof that they did", "plain"],
      [0, 1, "The key, wrapped for this buyer", "secret"],
      [1, 2, "tell() checks the wrapped key", "secret"],
      [2, 0, "The price, in the same step", "money"],
    ],
  },
  { name: "Read", steps: [[2, 3, "The wrapped key, which opens the text", "secret"]] },
];

const LANE_TOP = 44;
const STEP = 44;

function saleDrawing(width: number, lanes: number[], letter: number): Drawing {
  let y = LANE_TOP;
  const parts = SALE.map(({ name, steps }) => {
    y += 34;
    const top = y;
    const rows = steps.map(([from, to, text, kind]) => {
      y += STEP;
      const [start = 0, end = 0] = [lanes[from], lanes[to]];
      const gap = start < end ? 7 : -7;
      // Labels are wider than some arrows, so keep them inside the drawing.
      const half = (text.length * letter) / 2;
      const middle = Math.min(width - half, Math.max(half, (start + end) / 2));
      return (
        <g key={text}>
          <Arrow
            kind={kind}
            points={[
              [start + gap, y],
              [end - gap, y],
            ]}
          />
          <Lines x={middle} y={y - 10} lines={[text]} />
        </g>
      );
    });
    y += 12;
    return (
      <g key={name}>
        <path className="rule" d={`M0 ${top}H${width}`} />
        <Outlined>
          <text x="0" y={top - 9} className="phase">
            {name}
          </text>
        </Outlined>
        {rows}
      </g>
    );
  });
  const height = y + 6;
  return {
    size: [width, height],
    content: (
      <>
        {LANES.map((lane, index) => (
          <g key={lane}>
            <path className="lane" d={`M${lanes[index]} 26V${height}`} />
            <text x={lanes[index]} y="14" textAnchor="middle" className="lane-name">
              {lane}
            </text>
          </g>
        ))}
        {parts}
      </>
    ),
  };
}

export function Sale() {
  return (
    <Figure
      label={`One sale in four steps. ${SALE.map(
        ({ name, steps }) =>
          `${name}: ${steps.map(([from, to, text]) => `${LANES[from]} to ${LANES[to]}, ${text}`).join("; ")}.`,
      ).join(" ")}`}
      wide={saleDrawing(1080, [150, 420, 690, 960], 7.4)}
      tall={saleDrawing(340, [34, 124, 214, 304], 6.7)}
    />
  );
}

/** Left and top in percent. `from` is who told them. */
const PEOPLE = [
  { seed: 11, x: 9, y: 50, from: null, name: "Author" },
  { seed: 29, x: 36, y: 24, from: 0, name: "2nd" },
  { seed: 37, x: 36, y: 76, from: 0, name: "3rd" },
  { seed: 58, x: 64, y: 24, from: 1, name: "4th" },
  { seed: 71, x: 64, y: 76, from: 2, name: "5th" },
  { seed: 90, x: 91, y: 50, from: 3, name: "6th" },
];

export function Chain() {
  return (
    <figure className="chain">
      <div>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {PEOPLE.map(({ x, y, from, name }) => {
            const teller = from === null ? undefined : PEOPLE[from];
            if (!teller) return null;
            const middle = (teller.x + x) / 2;
            return (
              <path
                key={name}
                d={`M${teller.x} ${teller.y}C${middle} ${teller.y} ${middle} ${y} ${x} ${y}`}
              />
            );
          })}
        </svg>
        {PEOPLE.map(({ seed, x, y, name }) => (
          <span key={name} style={{ left: `${x}%`, top: `${y}%` }}>
            <InkMark seed={seed} />
            {name}
          </span>
        ))}
      </div>
      <figcaption>
        The 4th heard it from the 2nd. So the author got 90% of the price and the 2nd got 10%. When
        the author passes it on, the author gets everything.
      </figcaption>
    </figure>
  );
}

export function KeyTree() {
  return (
    <ul className="tree">
      <li>
        <Key name="12 words" what="Made in your browser" />
        <ul>
          <li>
            <Key name="Payment key" what="Ed25519. Can approve payments." />
          </li>
          <li>
            <Key name="Secrets key" what="Can’t move money." />
            <ul>
              <li>
                <Key name="s" what="A new number for each secret you write" />
              </li>
              <li>
                <Key name="b" what="A new number for each secret you buy" />
              </li>
              <li>
                <Key name="Notice key" what="Says which browsers to wake" />
              </li>
            </ul>
          </li>
        </ul>
      </li>
    </ul>
  );
}

function Key({ name, what }: { name: string; what: string }) {
  return (
    <p>
      <b>{name}</b> {what}
    </p>
  );
}
