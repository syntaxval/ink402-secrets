import type { NoteDesignId } from "@ink402/shared";
import { drawContours, drawFern, drawRosette, marbledPaper } from "./art.js";
import type { NoteDesign } from "./designs.js";
import { type Ctx, clamp, lerp, line, type Point, pick, pixels, trace } from "./drawing.js";
import { type Box, Sheet, type Side, UNIT } from "./sheet.js";

const inset = ({ x, y, w, h }: Box, by: number): Box => ({
  x: x + by,
  y: y + by,
  w: w - 2 * by,
  h: h - 2 * by,
});
const whole = ({ width, height }: Sheet): Box => ({ x: 0, y: 0, w: width, h: height });

/** Draw both sides of a note. */
export function paintNote(design: NoteDesign, seed: number, markSeed: number, text: string): Sheet {
  const sheet = new Sheet(design, seed, markSeed, text);
  PAINTERS[design.id](sheet);
  sheet.cut();
  return sheet;
}

const PAINTERS: Record<NoteDesignId, (sheet: Sheet) => void> = {
  school(sheet) {
    const { width, height, front, back } = sheet;
    const gap = UNIT * 0.0565;
    const top = UNIT * 0.17;
    const ink = "#1c2f86";
    const rule = ({ g }: Side, first: number, margin: number) => {
      g.strokeStyle = "rgb(92 137 205 / .62)";
      g.lineWidth = 2;
      for (let y = first; y < height; y += gap) line(g, 0, y, width, y);
      g.strokeStyle = "rgb(214 58 72 / .7)";
      g.lineWidth = 2.4;
      line(g, margin, 0, margin, height);
    };
    sheet.fill(back);
    sheet.fill(front);
    rule(front, top, UNIT * 0.15);
    rule(back, UNIT * 0.05, width - UNIT * 0.15);
    sheet.stampCover(ink, 0.96);
    const rows = Math.floor((height - UNIT * 0.47) / gap);
    sheet.write(
      { x: UNIT * 0.185, y: 0, w: width - UNIT * 0.25, h: rows * gap },
      {
        max: 96,
        // Large letters use every second line.
        spacing: (size) => (size > 62 ? 2 * gap : gap),
        firstLine: top + gap * 2 - 5,
      },
    );
    sheet.sign(ink);
  },

  graph(sheet) {
    const { width, height, front, back } = sheet;
    const gap = UNIT * 0.031;
    const pencil = "#3a3c42";
    for (const side of [back, front]) {
      const { g } = side;
      sheet.fill(side);
      g.strokeStyle = "rgb(70 140 150 / .27)";
      g.lineWidth = 1.6;
      for (let x = gap / 2; x < width; x += gap) line(g, x, 0, x, height);
      for (let y = gap / 2; y < height; y += gap) line(g, 0, y, width, y);
    }
    sheet.stampCover(pencil, 0.86, { alpha: 0.9 });
    const margin = UNIT * 0.11;
    sheet.write(
      { x: margin, y: margin, w: width - 2 * margin, h: height - UNIT * 0.43 },
      { max: 120 },
    );
    sheet.sign(pencil, { alpha: 0.9 });
  },

  song(sheet) {
    const { width, height, front, back, cover, rightPage, random, design } = sheet;
    const { g } = front;
    const gap = UNIT * 0.0125;
    const ink = "#7c2620";
    const staff = (target: Ctx, left: number, right: number, top: number, alpha: number) => {
      target.strokeStyle = `rgb(58 38 30 / ${alpha})`;
      target.lineWidth = 1.7;
      for (let i = 0; i < 5; i++) line(target, left, top + i * gap, right, top + i * gap);
    };
    let pitch = 4;
    const melody = (left: number, right: number, top: number, notes: number) => {
      g.fillStyle = design.ink;
      g.strokeStyle = design.ink;
      for (let i = 0; i < notes; i++) {
        pitch = clamp(pitch + Math.round((random() - 0.5) * 5), 0, 8);
        const x = lerp(left, right, (i + 0.5) / notes) + (random() - 0.5) * 8;
        const y = top + 4 * gap - (pitch * gap) / 2;
        g.beginPath();
        g.ellipse(x, y, gap * 0.66, gap * 0.46, -0.38, 0, 2 * Math.PI);
        g.lineWidth = 3;
        if (random() > 0.24) g.fill();
        else g.stroke();
        g.lineWidth = 2.6;
        const side = pitch < 4 ? 1 : -1;
        line(g, x + side * gap * 0.6, y, x + side * gap * 0.6, y - side * gap * 3.3);
      }
    };
    sheet.fill(back);
    sheet.fill(front);
    // A long secret leaves no room for music between its lines, so the melody moves to the left.
    const isLong = sheet.text.length > 180;
    for (let y = height * 0.12; y < height * 0.86; y += gap * 11) {
      staff(g, width * 0.07, width * 0.435, y, 0.4);
      staff(back.g, cover.x + cover.w * 0.12, cover.x + cover.w * 0.88, y, 0.55);
      if (isLong) melody(width * 0.08, width * 0.43, y, 9);
    }
    if (isLong) {
      sheet.write(rightPage, { max: 104 });
    } else {
      const { x: left, w } = rightPage;
      sheet.write(
        { x: left, y: height * 0.1, w, h: height * 0.7 },
        {
          max: 104,
          spacing: (size) => gap * 4 + size * 1.9,
          onLine: ({ text, x, y, size, width: used }) => {
            const top = y - size * 1.02 - gap * 4;
            staff(g, left, left + w, top, 0.62);
            line(g, left, top, left, top + 4 * gap);
            line(g, left + w, top, left + w, top + 4 * gap);
            const end = Math.min(left + w - 12, x + used + 20);
            if (text) melody(left + 20, end, top, text.split(" ").length);
          },
        },
      );
    }
    sheet.stampCover(ink, 0.86);
    sheet.sign(ink);
  },

  cotton(sheet) {
    const { width, height, front, back, cover } = sheet;
    const shade = "rgb(90 80 70 / .055)";
    const pressFrame = ({ reliefG: g }: Side, { x, y, w, h }: Box) => {
      g.save();
      g.strokeStyle = "rgb(0 0 0 / .75)";
      g.shadowColor = "#000";
      g.shadowBlur = 5;
      g.lineWidth = 5;
      g.strokeRect(x, y, w, h);
      g.restore();
    };
    sheet.fill(back);
    sheet.fill(front);
    pressFrame(back, inset(cover, UNIT * 0.05));
    pressFrame(front, inset(whole(sheet), UNIT * 0.07));
    sheet.stampCover(shade, 0.86, { isPressed: true });
    sheet.write(
      { x: UNIT * 0.15, y: UNIT * 0.14, w: width - UNIT * 0.3, h: height - UNIT * 0.42 },
      { max: 112, lineHeight: 1.3, pressed: 0.7 },
    );
    sheet.stamp(front, [width / 2, height - UNIT * 0.18], UNIT * 0.15, shade, { isPressed: true });
  },

  airmail(sheet) {
    const { width, height, front, back, cover, noise } = sheet;
    const ink = "#20386f";
    const stripes = (g: Ctx, { x, y, w, h }: Box) => {
      const thickness = UNIT * 0.02;
      const step = UNIT * 0.036;
      const inner = inset({ x, y, w, h }, thickness);
      g.save();
      g.beginPath();
      g.rect(x, y, w, h);
      g.rect(inner.x, inner.y, inner.w, inner.h);
      g.clip("evenodd");
      for (let i = 0, left = x - h; left < x + w + h; i++, left += step) {
        if (i % 2) continue;
        g.fillStyle = i % 4 ? "#274a8f" : "#c23b36";
        trace(g, [
          [left, y + h],
          [left + step, y + h],
          [left + step + h, y],
          [left + h, y],
        ]);
        g.fill();
      }
      g.restore();
    };
    // Thin paper keeps soft wrinkles.
    const wrinkles = pixels(260, 364, (x, y) => {
      const shade = 88 + 150 * Math.abs(noise(x / 26 + 9, y / 26));
      return [shade, shade, shade, 95];
    });
    for (const side of [back, front]) {
      sheet.fill(side);
      side.reliefG.drawImage(wrinkles, 0, 0, width, height);
    }
    stripes(back.g, cover);
    stripes(front.g, whole(sheet));
    sheet.stampCover(ink, 0.88);
    sheet.write(
      { x: UNIT * 0.12, y: UNIT * 0.12, w: width - UNIT * 0.24, h: height - UNIT * 0.38 },
      { max: 88, lineHeight: 1.5, pressed: 0.25 },
    );
    sheet.sign(ink);
  },

  washi(sheet) {
    const { width, height, front, back, random } = sheet;
    const ink = "#b8321f";
    const fibres = ({ g, reliefG }: Side) => {
      for (let i = 0; i < 230; i++) {
        const x = random() * width;
        const y = random() * height;
        const angle = random() * 2 * Math.PI;
        const length = 40 + random() * 190;
        const bend = (random() - 0.5) * 150;
        const reach = (part: number): Point => [
          x + Math.cos(angle) * length * part,
          y + Math.sin(angle) * length * part,
        ];
        const [x1, y1] = reach(0.4);
        const [x2, y2] = reach(0.7);
        g.lineWidth = 0.8 + random() * 1.8;
        g.strokeStyle = random() > 0.35 ? "rgb(255 253 246 / .75)" : "rgb(150 118 78 / .34)";
        reliefG.lineWidth = 3;
        reliefG.strokeStyle = "rgb(255 255 255 / .4)";
        for (const target of [g, reliefG]) {
          target.beginPath();
          target.moveTo(x, y);
          target.bezierCurveTo(x1 + bend, y1, x2, y2 + bend, ...reach(1));
          target.stroke();
        }
      }
    };
    const flecks = (side: Side) => {
      for (let i = 0; i < 46; i++) {
        const x = random() * width;
        const y = random() * height;
        const size = 3 + random() ** 3 * 15;
        const points = Array.from({ length: 5 }, (_, k): Point => {
          const angle = k * 1.257;
          return [
            x + Math.cos(angle + random()) * size * (0.5 + random()),
            y + Math.sin(angle + random()) * size * (0.5 + random()),
          ];
        });
        sheet.foil(side, "#c8953f", 80, (g, color) => {
          g.fillStyle = color;
          trace(g, points);
          g.fill();
        });
      }
    };
    for (const side of [back, front]) {
      sheet.fill(side);
      fibres(side);
      flecks(side);
    }
    sheet.stampCover(ink, 0.86);
    sheet.write(
      { x: UNIT * 0.121, y: UNIT * 0.132, w: width - UNIT * 0.242, h: height - UNIT * 0.46 },
      { max: 118, lineHeight: 1.5 },
    );
    sheet.sign(ink);
  },

  map(sheet) {
    const { width, height, front, back, seed, design } = sheet;
    const colors = { thin: "rgb(150 120 62 / .5)", bold: "rgb(140 104 48 / .8)" };
    sheet.fill(back);
    sheet.fill(front);
    drawContours(back.g, width, height, seed + 1, colors);
    drawContours(front.g, width, height, seed, colors);
    const { g } = front;
    const page = [width * 0.53, height * 0.07, width * 0.435, height * 0.86] as const;
    g.fillStyle = design.paper;
    g.fillRect(...page);
    g.strokeStyle = "rgb(51 64 47 / .75)";
    g.lineWidth = 2;
    g.strokeRect(...page);
    sheet.write(
      { x: width * 0.565, y: height * 0.12, w: width * 0.365, h: height * 0.62 },
      { max: 104 },
    );
    sheet.stamp(front, [width * 0.905, height * 0.84], UNIT * 0.13, design.ink);
    sheet.stampCover(design.ink, 0.86);
  },

  bank(sheet) {
    const { width, height, front, back, cover, seed, design, coverSize } = sheet;
    const edge = UNIT * 0.04;
    const waves = (g: Ctx, { x, y, w, h }: Box, alpha: number) => {
      g.save();
      g.beginPath();
      g.rect(x, y, w, h);
      g.clip();
      g.lineWidth = 1.2;
      for (let i = -8; i < 48; i++) {
        g.strokeStyle = i % 2 ? `rgb(38 110 86 / ${alpha})` : `rgb(176 120 70 / ${alpha * 0.8})`;
        trace(
          g,
          Array.from({ length: 161 }, (_, k): Point => {
            const along = k / 160;
            const wave =
              Math.sin(along * 25 + i * 0.24) * 0.05 + Math.sin(along * 9 - i * 0.12) * 0.09;
            return [x + along * w, y + h * (i / 40 + wave)];
          }),
        );
        g.stroke();
      }
      g.restore();
    };
    const frame = (g: Ctx, { x, y, w, h }: Box) => {
      g.strokeStyle = "#1d5a47";
      g.lineWidth = 2.5;
      g.strokeRect(x, y, w, h);
    };
    const clearing = (radius: number) => {
      back.g.fillStyle = design.paper;
      back.g.beginPath();
      back.g.arc(...sheet.coverCenter, radius, 0, 2 * Math.PI);
      back.g.fill();
    };
    sheet.fill(back);
    sheet.fill(front);

    waves(back.g, inset(cover, edge), 0.42);
    frame(back.g, inset(cover, edge));
    clearing(coverSize * 0.4);
    drawRosette(back.g, sheet.coverCenter, coverSize * 0.44, {
      seed,
      outer: "rgb(23 86 66 / .75)",
      middle: "rgb(170 108 58 / .7)",
      inside: 0.46,
    });
    clearing(coverSize * 0.26);
    sheet.stampCover(design.ink, 0.6);

    const page = inset(whole(sheet), edge);
    const band = UNIT * 0.075;
    frame(front.g, page);
    waves(front.g, { ...page, h: band }, 0.5);
    waves(front.g, { ...page, y: page.y + page.h - band, h: band }, 0.5);
    front.g.save();
    front.g.globalAlpha = 0.2;
    drawRosette(front.g, [width / 2, height * 0.52], UNIT * 0.4, {
      seed,
      outer: "rgb(23 86 66 / .9)",
      middle: "rgb(170 108 58 / .9)",
      inside: 0.2,
    });
    front.g.restore();
    sheet.write(
      { x: UNIT * 0.13, y: UNIT * 0.19, w: width - UNIT * 0.26, h: height - UNIT * 0.56 },
      { max: 112, lineHeight: 1.55 },
    );
    sheet.stamp(front, [width / 2, height - UNIT * 0.235], UNIT * 0.15, design.ink);
  },

  night(sheet) {
    const { width, height, front, back, random, seed } = sheet;
    const silver = "#b9c4d6";
    const chart = ({ g, isBack }: Side) => {
      const [x, y] = isBack ? sheet.coverCenter : [width * 0.5, height * 0.62];
      g.lineWidth = 1.3;
      g.strokeStyle = `rgb(200 214 240 / ${isBack ? 0.2 : 0.1})`;
      for (let i = 1; i < 9; i++) {
        g.beginPath();
        g.arc(x, y, UNIT * 0.098 * i, 0, 2 * Math.PI);
        g.stroke();
      }
      for (let i = 0; i < 12; i++) {
        const angle = (i * Math.PI) / 6 + (seed % 100);
        const cos = Math.cos(angle) * UNIT;
        const sin = Math.sin(angle) * UNIT;
        line(g, x + cos * 0.196, y + sin * 0.196, x + cos, y + sin);
      }
    };
    const stars = (side: Side) => {
      for (let i = 0; i < 330; i++) {
        const x = random() * width;
        const y = random() * height;
        const size = 0.8 + random() ** 7 * 6.5;
        const dot = (g: Ctx, color: string) => {
          g.fillStyle = color;
          g.beginPath();
          g.arc(x, y, size, 0, 2 * Math.PI);
          g.fill();
        };
        side.g.globalAlpha = side.isBack ? 0.9 : 0.45;
        if (size > 2 && side.isBack) sheet.foil(side, "#e6ecf6", 60, dot);
        else dot(side.g, "#e6ecf6");
        side.g.globalAlpha = 1;
      }
    };
    for (const side of [back, front]) {
      sheet.fill(side);
      chart(side);
      stars(side);
    }
    sheet.stampCover(silver, 0.86, { isMetal: true });
    const margin = UNIT * 0.11;
    sheet.write(
      { x: margin, y: margin, w: width - 2 * margin, h: height - UNIT * 0.43 },
      { max: 128 },
    );
    sheet.sign(silver, { isMetal: true });
  },

  fern(sheet) {
    const { width, height, front, back, cover, random, noise, seed, design } = sheet;
    const [x, y] = sheet.coverCenter;
    const lean = (random() > 0.5 ? 1 : -1) * (0.06 + random() * 0.12);
    const press = (
      g: Ctx,
      blur: number,
      start: Point,
      length: number,
      one: number,
      tilt: number,
    ) => {
      g.save();
      g.shadowColor = "rgb(190 222 240 / .55)";
      g.shadowBlur = blur;
      drawFern(g, start, length, { seed: one, color: "#e9f2f3", lean: tilt });
      g.restore();
    };
    sheet.fill(back, "#0f3d6d");
    const light = back.g.createRadialGradient(x, y, 10, x, y, height * 0.75);
    light.addColorStop(0, "rgb(40 110 170 / .3)");
    light.addColorStop(1, "rgb(4 22 52 / .42)");
    back.g.fillStyle = light;
    back.g.fillRect(0, 0, width, height);
    const foot: Point = [x + lean * UNIT * 0.4, cover.y + height * 0.9];
    press(back.g, 14, foot, height * 0.8, seed, lean);

    sheet.fill(front);
    // The blue was brushed on by hand.
    const print: Box = { x: width * 0.045, y: height * 0.07, w: width * 0.41, h: height * 0.86 };
    const edge = Array.from({ length: 400 }, (_, i): Point => {
      const along = (i % 100) / 100;
      const rough = noise(i * 0.23, 3) * 11 + noise(i * 0.9, 8) * 5;
      const { x: left, y: top, w, h } = print;
      const sides: Point[] = [
        [left + along * w, top + rough],
        [left + w + rough, top + along * h],
        [left + w - along * w, top + h + rough],
        [left + rough, top + h - along * h],
      ];
      return pick(sides, Math.floor(i / 100));
    });
    front.g.fillStyle = "#12457a";
    trace(front.g, edge);
    front.g.fill();
    const inside: Point = [width * 0.25 - lean * UNIT * 0.3, height * 0.88];
    press(front.g, 10, inside, height * 0.69, seed + 5, -lean);
    sheet.write(sheet.rightPage, { max: 116 });
    sheet.stamp(front, [width * 0.915, height * 0.875], UNIT * 0.14, design.ink);
  },

  marble(sheet) {
    const { width, height, front, back, random, seed, design } = sheet;
    const palette = pick(MARBLES, (random() * MARBLES.length) | 0);
    const accent = pick(palette, 1);
    const pattern = marbledPaper(width, height, seed, palette);
    sheet.fill(back);
    sheet.fill(front);
    back.g.save();
    back.g.globalAlpha = 0.96;
    back.g.drawImage(pattern, 0, 0, width, height);
    back.g.restore();
    const [x, y] = sheet.coverCenter;
    const size = UNIT * 0.44;
    const label: Box = { x: x - size / 2, y: y - size / 2, w: size, h: size };
    back.g.save();
    back.g.shadowColor = "rgb(20 10 5 / .45)";
    back.g.shadowBlur = 9;
    back.g.shadowOffsetY = 3;
    back.g.fillStyle = design.paper;
    back.g.fillRect(label.x, label.y, size, size);
    back.g.restore();
    back.g.strokeStyle = accent;
    back.g.lineWidth = 2.4;
    back.g.strokeRect(label.x + 18, label.y + 18, size - 36, size - 36);
    sheet.stamp(back, [x, y], size, accent);
    const half = pattern.width * 0.49;
    front.g.drawImage(pattern, 0, 0, half, pattern.height, 0, 0, width * 0.488, height);
    sheet.write(sheet.rightPage, { max: 116 });
    sheet.stamp(front, [width * 0.915, height * 0.875], UNIT * 0.14, accent);
  },

  gold(sheet) {
    const { width, height, front, back, cover, coverSize } = sheet;
    const gold = "#e6ba68";
    const edge = UNIT * 0.038;
    const frame = (side: Side, { x, y, w, h }: Box) =>
      sheet.foil(side, gold, 70, (g, color) => {
        g.strokeStyle = color;
        g.lineWidth = 4;
        g.strokeRect(x, y, w, h);
      });
    sheet.fill(back);
    sheet.fill(front);
    const inner = inset(cover, edge);
    const [cx, cy] = sheet.coverCenter;
    sheet.foil(back, gold, 70, (g, color) => {
      g.beginPath();
      g.rect(inner.x, inner.y, inner.w, inner.h);
      g.clip();
      g.strokeStyle = color;
      g.lineWidth = 2.2;
      for (let i = 0; i < 120; i++) {
        const angle = (i / 120) * 2 * Math.PI;
        const start = coverSize * (i % 2 ? 0.456 : 0.4);
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        line(g, cx + cos * start, cy + sin * start, cx + cos * UNIT * 1.5, cy + sin * UNIT * 1.5);
      }
    });
    frame(back, inner);
    sheet.stampCover(gold, 0.86, { isMetal: true });
    frame(front, inset(whole(sheet), edge * 1.4));
    sheet.write(
      { x: UNIT * 0.13, y: UNIT * 0.13, w: width - UNIT * 0.26, h: height - UNIT * 0.42 },
      { max: 118, isMetal: true },
    );
    const foot: Point = [width / 2, height - UNIT * 0.17];
    sheet.stamp(front, foot, UNIT * 0.17, gold, { isMetal: true });
  },
};

const MARBLES = [
  ["#efe3cb", "#6b1f24", "#1f3a4d", "#c98a35", "#26201f"],
  ["#eadfca", "#1d4b4a", "#b5472c", "#dba94e", "#1c2633"],
  ["#f0e2d2", "#30426f", "#a63a45", "#d8b26a", "#231f2a"],
] as const;
