// A bullet with nothing in bold reads flat next to its neighbours:
// bold its first standalone number, the same thing the approved wordings bold.
// Digits inside names (S3, GPT-4o, Nova-3) are left alone.
const NUMBER = /(?<![\w\\.-])\d[\d,.]*(?:\\%|[KMB]\+|\+|ms\b|[KMB]\b)?(?![\w])/;
const highlight = (tex) => /\\textbf\{/.test(tex) ? tex : tex.replace(NUMBER, (n) => `\\textbf{${n}}`);
module.exports = { highlight };
