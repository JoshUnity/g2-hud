import { z } from "zod";
import { renderLine, type NoteLine } from "./notes";

/**
 * What the meeting summary asks of Claude, with no SDK and no `process`: the Mac server sends it with the
 * Anthropic SDK (summarize.ts), the store build's page with `fetch` (src/store/meetings.ts).
 */

export const SummarySchema = z.object({
  title: z.string().describe("3 to 8 words naming what the conversation was about. No date."),
  summary: z.string().describe("3 to 6 sentences: who talked, what was discussed, what came out of it."),
  decisions: z.array(z.string()).describe("Decisions or agreements reached. Empty if none."),
  action_items: z
    .array(z.object({ owner: z.string(), task: z.string() }))
    .describe('Follow-ups. Owner is a name, or "Me" for the wearer. Empty if none.'),
  people: z.array(z.string()).describe("Names of people who took part or were discussed. Empty if none."),
  topics: z.array(z.string()).describe("2 to 5 short topic tags in lowercase."),
});

export const summarySystem = (userName: string): string =>
  `You write meeting notes for ${userName} from a conversation transcribed through their smart glasses. "Me" is ${userName}; "Them" is anyone else; "Speaker" is unknown. The transcript comes from speech-to-text and has errors: fix obvious mishearings silently, but never add facts that are not in it. Write plain English and do not use em dashes.`;

export const summaryUser = (lines: NoteLine[]): string => `<transcript>\n${lines.map(renderLine).join("\n")}\n</transcript>`;
