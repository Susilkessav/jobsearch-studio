// How many printed lines a bullet takes, read from its text without building the page. A character count is a poor
// stand-in: a full line of the compact template holds 132 to 150 characters depending on the letters.
// Widths are Times', which the built-in templates' font copies, in thousandths of the type size. The type size and line
// width come from the template (layout in kb/where.js). keyword_gap.js still measures the page itself.
const WIDTHS = { 180: "'", 250: " .,", 278: "ijlt/:;", 333: "()-fr’I", 389: "sJ", 408: '"', 444: "acez“”", 541: "~", 556: "PSF", 564: "+=",
  611: "ELTZ", 667: "BCR", 722: "wADGHKNOQUVXY", 778: "m&", 833: "%", 889: "M", 944: "W", 1000: "—" };
const WIDTH = Object.fromEntries(Object.entries(WIDTHS).flatMap(([w, chars]) => [...chars].map((c) => [c, Number(w)])));
// What bold words, and the compact template's wider spaces, add.
const lineFill = (text, page) => [...text].reduce((sum, c) => sum + (WIDTH[c] ?? 500), 0) * page.size / 1000 * (page.wideSpaces ? 1.035 : 1.005) / page.line;
module.exports = { lineFill };
