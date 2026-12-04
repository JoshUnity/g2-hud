import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { MeetingSummary, NoteLine } from "./notes";
import { SummarySchema, summarySystem, summaryUser } from "./summaryspec";

const MODEL = process.env.CLAUDE_MODEL ?? "claude-opus-5-5";
const USER_NAME = process.env.HUD_USER_NAME ?? "the wearer";

const client = new Anthropic();

export async function summarize(lines: NoteLine[]): Promise<MeetingSummary | null> {
  const message = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    // On a refusal, the API retries the request on a fallback model it picks.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: summarySystem(USER_NAME),
    messages: [{ role: "user", content: summaryUser(lines) }],
    output_config: { format: betaZodOutputFormat(SummarySchema) },
  });
  if (message.stop_reason === "refusal") return null;
  return message.parsed_output ?? null;
}
