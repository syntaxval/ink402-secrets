# The design of the app

Approved on 2026-12-27: the twelve notes and the screens around them. This folder is the sketch. The app has its own version of the code in `apps/web/src/notes` and `apps/web/src/components/notes`, so change things there.

Open these two files in a browser:

- `notes-preview.html` shows the twelve notes and deals random ones.
- `app-preview.html` is a clickable sketch of browsing, buying and writing. The secrets, people and money in it are made up.

## How the notes work

- The author never picks a design. The app deals one, and "Deal me another" deals the next.
- Three of the twelve are rare and come up about once in 20 deals.
- A design name and a seed number are enough to draw a note the same way for everyone.
- The ink mark is folded twice, so it mirrors both ways. Marks that mirror once kept looking like insects and people.
- On a phone, an opened book shows only the written page. Otherwise the writing is too small to read.
- About 650 characters fit on every design, so that is the limit in the app.
- In the sketch, each note has its own ink mark. In the app, the mark belongs to the author.

## Files

- `designs.js`: the twelve designs
- `art.js`: ink marks, marbling, ferns, map contours, engraving
- `stage.js`: folding, light and shadow, with three.js
- `app.js`, `app.html`: the sketch of the app
- `main.js`, `page.html`: the page with the twelve notes

To rebuild the two previews, run `npm install --no-package-lock && npm run build` in this folder. The fonts come from Google Fonts and are open licensed.
