// Tips for one spoken practice answer (the mock interview on the Interview prep step): plain counts, no model. About
// 1–2 minutes and 60–300 words is a common target for a behavioural answer; a number from your story makes it stick.
export type Tip = {ok: boolean; say: string};
const FILLERS = /\b(um+|uh+|erm|you know|kind of|sort of|basically|actually|i mean)\b/gi;

export function answerTips(text: string, seconds: number, story?: string): Tip[] {
  const words = (text.match(/[\w'’-]+/g) || []).length, fillers = (text.match(FILLERS) || []).length;
  // A number on its own ("40%", "3 weeks"), not digits inside a word ("Python3").
  const numbers = text.match(/(?<![\w.])\d[\d,.]*\s*(%|percent|x|k|m|million|ms|hours?|days?|weeks?)?/gi) || [];
  const storyNums = (story?.match(/\d[\d,.]*/g) || []).map(n => n.replace(/[,.]$/, ''));
  const tips: Tip[] = [];
  tips.push(words < 60 ? {ok: false, say: `Short: ${words} words. Say what you did, how, and what changed.`}
    : words > 300 || seconds > 150 ? {ok: false, say: `Long: ${words} words in ${Math.round(seconds)} s. Aim for about two minutes; cut the setup.`}
    : {ok: true, say: `${words} words in ${Math.round(seconds)} s: a good length.`});
  tips.push(numbers.length ? {ok: true, say: `You gave a number (${numbers[0]!.trim()}).`}
    : {ok: false, say: storyNums.length ? `No number. Your story has one: ${storyNums.slice(0, 2).join(', ')}.` : 'No number: say what changed, and by how much.'});
  if (fillers >= 3) tips.push({ok: false, say: `${fillers} filler words (um, you know, basically…): pause instead.`});
  return tips;
}
