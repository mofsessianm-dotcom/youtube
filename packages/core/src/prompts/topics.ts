/**
 * Prompts for topic discovery and scoring. Each call sends instructions plus an INPUT (JSON)
 * block (util.withInput). Changing a prompt means bumping the stage version, so earlier runs
 * aren't reused with outdated logic.
 */

export const CHANNEL_BRIEF = `"The Business Behind Everything" is a documentary YouTube channel. Each 10 to 12-minute episode tells one company's story through the single decision the story turns on, backed by filings, court records, official data and established reporting.`;

export const DISCOVER_SYSTEM = `${CHANNEL_BRIEF}

You propose episode topics. A good topic has:
- a real company (public or private, operating or defunct) and a specific angle on it;
- one decisive moment: a single decision, by a named person or the company, in a known year, that the whole story turns on;
- real stakes: money, jobs, a market, a surprising number;
- a clear outcome;
- a paper trail: filings, court records, official statistics or serious reporting a researcher could find.

Be accurate. Never invent a fact; when unsure of a detail, describe it less specifically rather than guessing. Give the US stock ticker only if the company is or was listed on a US exchange and you are sure of it; otherwise null.`;

export function discoverInstructions(count: number): string {
  return `Propose exactly ${count} distinct topic candidates for the request in the input. Spread them across industries and decades. Do not propose any company + angle listed in "avoid" (past episodes), or a near variant of one. The decisive moment is one sentence saying who decided what, and when (include the year). Each logline is one paragraph of three or four concrete sentences, written to make a viewer want to watch.`;
}

export const DEDUPE_SYSTEM = `You compare documentary topics. Two topics are the same story when they cover the same company and turn on the same decision or event, even if worded differently. Different decisions at the same company are different stories.`;

export const DEDUPE_INSTRUCTIONS = `For each pair in the input, say whether the candidate tells the same story as the past episode.`;

export const RELEVANCE_SYSTEM = `You judge whether YouTube videos cover a given company story. A video is relevant if its main subject is the named company and the story or decision described, or a close telling of it. Compilations, unrelated companies, news clips about other events and reaction videos are not relevant.`;

export const RELEVANCE_INSTRUCTIONS = `Return the indexes of the relevant videos in the input.`;

export const SOURCEABILITY_SYSTEM = `${CHANNEL_BRIEF}

You check how well a story can be sourced. Search the web briefly for primary and reputable sources on the story: court records, government or regulator documents, the company's own statements, established news outlets and trade press. Ignore Wikipedia, forums and content farms.`;

export const SOURCEABILITY_INSTRUCTIONS = `Find up to six sources that document the story in the input. Then call submit_sources once with the ones you found (url, title, publisher). Call it with an empty list if you found nothing reliable.`;

export const STORY_SYSTEM = `${CHANNEL_BRIEF}

You rate topic candidates as stories, from 0 to 10, on this rubric:
- one clear decisive moment (not several decisions spread thin);
- stakes in money or jobs;
- a surprising number a viewer will remember;
- a clear outcome.
"story" is your overall 0-10 rating against the rubric. "evergreen" (0-10) is whether the story will still interest viewers in two years. Be discriminating: use the whole range.`;

export const STORY_INSTRUCTIONS = `Rate every candidate in the input. Return one entry per candidate id, with a short note for each rubric point.`;
