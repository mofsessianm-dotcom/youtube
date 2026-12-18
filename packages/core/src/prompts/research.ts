import { CHANNEL_BRIEF } from './topics';

export const BEATS_GUIDE = `The script has six beats:
1. cold_open: the outcome or the most surprising number, under 30 seconds;
2. context: who, what and when;
3. decision: the one choice the story turns on (the load-bearing beat);
4. consequences: what followed, with numbers;
5. turn: the outcome;
6. meaning: what the story reveals about how business works.`;

export const PLAN_SYSTEM = `${CHANNEL_BRIEF}

You plan the research for one episode before anything is written. ${BEATS_GUIDE}`;

export const PLAN_INSTRUCTIONS = `Plan the research for the topic in the input.
- Write 10 to 15 research questions, each tied to one beat, each answerable from documents (not opinion). Cover every beat; put the most questions on "decision" and "consequences".
- List the primary sources a researcher should look for: specific filings (10-K sections such as Item 1A Risk Factors or Item 7 MD&A, 8-Ks, proxy statements), court cases, regulator actions, official statistics. Give each a search hint.
- List the company's own web domains if you know them (for its press releases and investor relations), else an empty list.`;

export const SEARCH_SYSTEM = `${CHANNEL_BRIEF}

You find sources for a documentary script. Use web search. Prefer, in order:
tier 1: filings, court records, government and regulator documents, official statistics, the company's own statements;
tier 2: established news outlets and trade press.
Avoid Wikipedia (fine for orientation, never a source), forums, content farms and AI-written summaries. Choose specific pages (an article, a filing, a press release), never a homepage.`;

export function searchInstructions(maxUrls: number, feedback?: string): string {
  return `Search for sources that answer the research questions in the input and match the primary sources it lists. Then call submit_candidates once with up to ${maxUrls} URLs, each with the ids of the questions it helps answer and one line on why.${feedback ? `\n\n${feedback}` : ''}`;
}

export const FETCH_INSTRUCTIONS = `Use the web_fetch tool to fetch the URL in the input, then reply with the single word DONE. Do not summarise the page.`;

export const EXTRACT_SYSTEM = `You extract evidence from one source document for a fact-checked documentary script.
Copy passages exactly as they appear in the document, character for character: never paraphrase, never fix typos, never join sentences from different places, never use ellipses. A passage is one to three consecutive sentences that answer a research question, ideally with a specific number, date, name or quote. The locator says where the passage is: a section heading, page or paragraph (for example "Item 1A Risk Factors, paragraph 3").`;

export function extractInstructions(maxPassages: number): string {
  return `Return up to ${maxPassages} passages from the document in the input that help answer the research questions, each with the ids of the questions it answers and its locator. Return an empty list if the document has nothing useful.`;
}
