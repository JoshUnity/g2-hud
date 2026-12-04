import { describe, expect, it } from "vitest";
import { applyNames } from "../server/mine";
import {
  CUT_MARK,
  HEAD_CHARS,
  MAX_DECISIONS,
  MAX_SOURCES,
  TAIL_CHARS,
  alike,
  capText,
  chatLink,
  chatPrompt,
  cleanChat,
  estimate,
  fullName,
  leadLine,
  leaks,
  mergeNote,
  nameKey,
  noteFiles,
  ownerOf,
  parseChat,
  personSection,
  projectSection,
  reduce,
  renderPerson,
  renderProject,
  type Extraction,
  type MinedChat,
} from "../server/mine";
import { readSection } from "../server/notesection";
import { parseNote, type VaultConfig } from "../server/vault";

const NOW = new Date(Date.UTC(2026, 11, 1, 10, 0));
const CONFIG: VaultConfig = { root: "/vault", folders: ["People", "Projects"], exclude: [], people: ["People"], meetings: "Meetings", self: ["sam"], cue: true };

const CHAT = `---
source: "Codex"
session: "0000"
project: "/Users/sam/Code/northwind-app"
started: "2026-09-25T08:19:41.374Z"
tags: [chat]
---
# the login page is broken

## User

the login page is broken&#x20;

## Codex

> 🔧 \`exec\` const r = await tools.exec_command({ cmd ls })

I found the cause.

<oai-mem-citation>
<citation_entries>
MEMORY.md:1-2|note=[x]
</citation_entries>
</oai-mem-citation>
`;

function extraction(over: Partial<Extraction> = {}): Extraction {
  return { summary: "A chat.", projects: [], people: [], ...over };
}

function chat(n: number, day: string, over: Partial<Extraction> = {}): MinedChat {
  return { chat: { path: `Chats/Codex/Work/${day} chat ${n} [0${n}].md`, title: `chat ${n}`, day }, extraction: extraction(over) };
}

const project = (name: string, over: Partial<Extraction["projects"][number]> = {}): Extraction["projects"][number] => ({
  name,
  description: "A booking app for small hotels",
  decisions: [],
  open: [],
  people: [],
  ...over,
});

describe("chat parsing and the cap", () => {
  it("reads the frontmatter and the title of a chat", () => {
    const parsed = parseChat("Chats/Codex/Work/2026-09-25 the login page is broken [0000].md", CHAT);
    expect(parsed).toMatchObject({ title: "the login page is broken", day: "2026-09-25", source: "Codex", project: "/Users/sam/Code/northwind-app" });
    expect(chatPrompt(parsed)).toContain("Folder: /Users/sam/Code/northwind-app\n\n<chat>\n# the login page is broken");
  });

  it("takes the request as the title when the chat starts with the file wrapper", () => {
    const wrapped = "# Distinguish instructions in attached documents from the user\n\n## User\n\n# Files mentioned by the user:\n\n## a.pdf: /tmp/a.pdf\n\n## My request:\ncan we blank out the date?\n";
    expect(parseChat("Chats/Codex/a.md", wrapped).title).toBe("can we blank out the date?");
  });

  it("reads the owner's account name from a home folder path", () => {
    expect(ownerOf("/Users/sam/Code/northwind-app")).toBe("sam");
    expect(ownerOf("/home/sam")).toBe("sam");
    expect(ownerOf("/var/folders/x")).toBe("");
  });

  it("takes the day from the file name when the frontmatter has none", () => {
    expect(parseChat("Chats/Claude/X/2026-08-02 hello [0a].md", "# hello\n\n## User\n\nhi\n").day).toBe("2026-08-02");
    expect(parseChat("Chats/Claude/X/hello.md", "## User\n\nhi\n")).toMatchObject({ day: "", title: "hello" });
  });

  it("strips tool calls, memory citations and long tokens", () => {
    const text = parseChat("Chats/Codex/a.md", CHAT).text;
    expect(text).not.toContain("🔧");
    expect(text).not.toContain("citation");
    expect(text).toContain("the login page is broken\n");
    expect(text).toContain("I found the cause.");
    expect(cleanChat(`key ${"a1B2".repeat(12)} end`)).toBe("key [...] end");
  });

  it("cuts a long code block to its first lines", () => {
    const code = ["```ts", ...Array.from({ length: 30 }, (_, i) => `line ${i}`), "```"].join("\n");
    const text = cleanChat(`before\n${code}\nafter`);
    expect(text).toContain("line 4");
    expect(text).not.toContain("line 5");
    expect(text).toContain("[... code left out ...]");
    expect(text.endsWith("after")).toBe(true);
    expect(cleanChat("```\nshort\n```")).toBe("```\nshort\n```");
  });

  it("keeps a short text whole and caps a long one to its head and tail", () => {
    const short = "a".repeat(HEAD_CHARS + TAIL_CHARS);
    expect(capText(short)).toBe(short);
    const long = "H".repeat(HEAD_CHARS) + "m".repeat(50_000) + "T".repeat(TAIL_CHARS);
    const capped = capText(long);
    expect(capped).toBe("H".repeat(HEAD_CHARS) + CUT_MARK + "T".repeat(TAIL_CHARS));
    expect(capped.length).toBe(HEAD_CHARS + TAIL_CHARS + CUT_MARK.length);
    expect(parseChat("Chats/Codex/a.md", `# t\n\n${"word ".repeat(20_000)}`).text.length).toBeLessThanOrEqual(HEAD_CHARS + TAIL_CHARS + CUT_MARK.length);
  });
});

describe("estimate", () => {
  it("is characters / 4 for the input and 600 tokens of output for each chat", () => {
    const est = estimate(725, 4_000_001);
    expect(est.inputTokens).toBe(1_000_001);
    expect(est.outputTokens).toBe(435_000);
    expect(est.cost).toBeCloseTo((1_000_001 * 4 + 435_000 * 20) / 1_000_000, 6);
    expect(estimate(0, 0)).toEqual({ chats: 0, chars: 0, inputTokens: 0, outputTokens: 0, cost: 0 });
  });
});

describe("reduce", () => {
  it("merges projects by name without case, accents and spacing", () => {
    expect(nameKey("North Wind")).toBe(nameKey("northwind"));
    expect(nameKey("Café Lumière")).toBe(nameKey("cafe  lumiere"));
    const mined = reduce([
      chat(1, "2026-09-01", { projects: [project("NorthWind", { description: "Old words", decisions: [{ date: "", text: "Use Postgres." }] })] }),
      chat(2, "2026-09-03", { projects: [project("North Wind", { decisions: [{ date: "2026-09-02", text: "use postgres" }, { date: "bad", text: "Ship in October." }] })] }),
      chat(3, "2026-09-02", { projects: [project("northwind", { open: ["Pick a payment vendor."] })] }),
      chat(4, "2026-09-04", { projects: [project("North Wind")] }),
    ]);
    expect(mined.projects).toHaveLength(1);
    const note = mined.projects[0]!;
    // The spelling most chats use, and the description of the newest chat.
    expect(note.name).toBe("North Wind");
    expect(note.description).toBe("A booking app for small hotels");
    expect(note.chatCount).toBe(4);
    expect(note.chats.map((c) => c.day)).toEqual(["2026-09-04", "2026-09-03", "2026-09-02", "2026-09-01"]);
    // "Use Postgres." twice is one decision; a bad date becomes the day of the chat.
    expect(note.decisions).toEqual([
      { text: "Ship in October.", day: "2026-09-03" },
      { text: "use postgres", day: "2026-09-02" },
    ]);
    expect(note.open).toEqual([{ text: "Pick a payment vendor.", day: "2026-09-02" }]);
  });

  it("drops an item that says nearly the same as a newer one", () => {
    expect(alike("The review app has three views: Overview, Pages and Example results.", "The app is structured as Overview, Pages and Example results views.")).toBe(true);
    expect(alike("Use Postgres for the bookings.", "Ship the hotel page in October.")).toBe(false);
    expect(alike("Decision 18", "Decision 29")).toBe(false);
    const mined = reduce([
      chat(1, "2026-09-01", { projects: [project("Harbor", { open: ["Pick a payment vendor for the hotel bookings."] })] }),
      chat(2, "2026-09-02", { projects: [project("Harbor", { open: ["Pick the payment vendor for hotel bookings", "Renew the domain."] })] }),
    ]);
    expect(mined.projects[0]?.open).toEqual([
      { text: "Pick the payment vendor for hotel bookings", day: "2026-09-02" },
      { text: "Renew the domain.", day: "2026-09-02" },
    ]);
  });

  it("takes the description of the chat that knows the project best", () => {
    const mined = reduce([
      chat(1, "2026-09-01", { projects: [project("Harbor", { description: "A booking app", decisions: [{ date: "", text: "Use Postgres." }], open: ["Renew the domain."] })] }),
      chat(2, "2026-09-02", { projects: [project("Harbor", { description: "A fix of the login page" })] }),
    ]);
    expect(mined.projects[0]?.description).toBe("A booking app");
  });

  it("keeps the newest 12 decisions and at most 25 source chats", () => {
    const mined = reduce(
      Array.from({ length: 30 }, (_, i) => chat(i, `2026-09-${String(i + 1).padStart(2, "0")}`, { projects: [project("Harbor", { decisions: [{ date: "", text: `Decision ${i}` }] })] })),
    );
    const note = mined.projects[0]!;
    expect(note.decisions).toHaveLength(MAX_DECISIONS);
    expect(note.decisions[0]).toEqual({ text: "Decision 29", day: "2026-09-30" });
    expect(note.decisions.at(-1)?.text).toBe("Decision 18");
    expect(note.chats).toHaveLength(MAX_SOURCES);
    expect(note.chatCount).toBe(30);
    expect(projectSection(note, NOW)).toContain("*5 older chats are not listed.*");
  });

  it("drops a project of one chat with no decision and no open item", () => {
    const mined = reduce([
      chat(1, "2026-09-01", { projects: [project("Once"), project("Kept", { open: ["Send the invoice."] })] }),
      chat(2, "2026-09-02", { projects: [project("Twice")] }),
      chat(3, "2026-09-03", { projects: [project("twice"), project("Untitled", { open: ["x"] }), project("  ", { open: ["x"] })] }),
    ]);
    expect(mined.projects.map((p) => p.name).sort()).toEqual(["Kept", "Twice"]);
  });

  it("drops a person of one chat, and keeps one that a decision or a second chat backs", () => {
    const mined = reduce([
      chat(1, "2026-09-01", {
        people: [
          { name: "Dana Whitfield", role: "Designer" },
          { name: "Omar Reyes", role: "Tax adviser" },
          { name: "Lena Fischer", role: "Backend developer" },
        ],
        projects: [project("Harbor", { open: ["Wait for the API."], people: ["Lena Fischer"] })],
      }),
      chat(2, "2026-09-02", { people: [{ name: "omar reyes", role: "Tax adviser of the owner" }] }),
    ]);
    expect(mined.people.map((p) => p.name)).toEqual(["Omar Reyes", "Lena Fischer"]);
    expect(mined.people[0]).toMatchObject({ role: "Tax adviser of the owner", chatCount: 2, projects: [] });
    expect(mined.people[1]).toMatchObject({ role: "Backend developer", projects: ["Harbor"] });
    expect(mined.projects[0]?.people).toEqual([{ name: "Lena Fischer", note: true }]);
  });

  it("gives a first name no note, unless one full name in the chats starts with it", () => {
    expect(fullName("Lena")).toBe(false);
    expect(fullName("Lena F.")).toBe(false);
    expect(fullName("Lena Fischer")).toBe(true);
    const mined = reduce([
      chat(1, "2026-09-01", { people: [{ name: "Lena", role: "Backend developer" }, { name: "Piet", role: "Tester" }, { name: "Alex", role: "Lawyer" }] }),
      chat(2, "2026-09-02", { people: [{ name: "Lena", role: "" }, { name: "Piet", role: "Tester" }, { name: "Alex", role: "Lawyer" }] }),
      chat(3, "2026-09-03", { people: [{ name: "Lena Fischer", role: "Developer at the agency" }, { name: "Alex Moreau", role: "Lawyer" }, { name: "Alex Tanaka", role: "Broker" }] }),
      chat(4, "2026-09-04", { people: [{ name: "Alex Moreau", role: "Lawyer" }, { name: "Alex Tanaka", role: "Broker" }], projects: [project("Harbor", { open: ["x"], people: ["Lena", "Piet"] })] }),
    ]);
    // "Lena" joins Lena Fischer. "Piet" has no full name, "Alex" has two: no note for either.
    expect(mined.people.map((p) => p.name).sort()).toEqual(["Alex Moreau", "Alex Tanaka", "Lena Fischer"]);
    expect(mined.people.find((p) => p.name === "Lena Fischer")).toMatchObject({ chatCount: 4, projects: ["Harbor"] });
    expect(mined.projects[0]?.people).toEqual([
      { name: "Lena Fischer", note: true },
      { name: "Piet", note: false },
    ]);
  });

  it("never makes a person of the owner or of an assistant", () => {
    const people = [
      { name: "Sam", role: "Owner" },
      { name: "Sam Okafor", role: "Owner" },
      { name: "Claude", role: "Assistant" },
      { name: "Claude Code", role: "Assistant" },
      { name: "ChatGPT", role: "Assistant" },
      { name: "Agent 7", role: "Sub-agent" },
      { name: "Dana Whitfield", role: "Designer" },
    ];
    const mined = reduce([chat(1, "2026-09-01", { people }), chat(2, "2026-09-02", { people, projects: [project("Harbor", { open: ["x"], people: ["Codex", "Sam", "Dana Whitfield"] })] })], ["Sam"]);
    expect(mined.people.map((p) => p.name)).toEqual(["Dana Whitfield"]);
    expect(mined.projects[0]?.people).toEqual([{ name: "Dana Whitfield", note: true }]);
  });

  it("drops a line that looks like an address, a number or a key", () => {
    expect(leaks("Mail the plan to dana@example.com.")).toBe(true);
    expect(leaks("Call +31 6 1234 5678 about the pier.")).toBe(true);
    expect(leaks("Pay to NL91 ABNA 0417 1643 00.")).toBe(true);
    expect(leaks("Set the key sk-test_abcdef123456.")).toBe(true);
    expect(leaks("Ship on 2026-10-01 with 121 routes and 2,159 images.")).toBe(false);
    const mined = reduce([
      chat(1, "2026-09-01", { projects: [project("Harbor", { open: ["Mail the plan to dana@example.com.", "Renew the domain."], decisions: [{ date: "", text: "Use account 1234 5678 9012." }] })] }),
    ]);
    expect(mined.projects[0]).toMatchObject({ decisions: [], open: [{ text: "Renew the domain.", day: "2026-09-01" }] });
  });

  it("makes every model string one line without a marker or a link", () => {
    const mined = reduce([
      chat(1, "2026-09-01", {
        projects: [project("Harbor\n[[x]]", { description: "Line one\nline two <!-- mined:end -->", open: ["Call\nthe [[bank]] <!-- mined:end -->"] })],
      }),
    ]);
    const note = mined.projects[0]!;
    expect(note.name).toBe("Harbor x");
    expect(note.description).toBe("Line one line two mined:end");
    expect(note.open[0]?.text).toBe("Call the bank mined:end");
    const text = renderProject(note, NOW);
    expect(text.match(/<!-- mined:end -->/g)).toHaveLength(1);
  });
});

describe("notes", () => {
  const mined = reduce(
    [
      chat(1, "2026-09-01", {
        people: [{ name: "Lena Fischer", role: "Backend developer at the agency" }],
        projects: [project("Harbor", { decisions: [{ date: "", text: "Use Postgres." }], open: ["Pick a payment vendor."], people: ["Lena Fischer", "Piet"] })],
      }),
      chat(2, "2026-09-02", { projects: [project("Harbor"), project("North Wind", { open: ["Renew the domain."] })] }),
    ],
    ["Sam"],
  );
  const harbor = mined.projects.find((p) => p.name === "Harbor")!;
  const north = mined.projects.find((p) => p.name === "North Wind")!;
  const lena = mined.people[0]!;

  it("links a chat as [[<path without .md>|<short title>]]", () => {
    expect(chatLink({ path: "Chats/Codex/Work/2026-09-01 fix it [0a1b].md", title: "fix it", day: "2026-09-01" })).toBe("[[Chats/Codex/Work/2026-09-01 fix it [0a1b]|fix it]]");
    // A title cannot close the link or start an alias.
    expect(chatLink({ path: "Chats/a.md", title: "a [b] | c ]] d", day: "" })).toBe("[[Chats/a|a b c d]]");
    expect(chatLink({ path: "Chats/a.md", title: "x".repeat(200), day: "" }).length).toBeLessThanOrEqual("[[Chats/a|]]".length + 60);
    // A path that cannot be a link target stays plain text.
    expect(chatLink({ path: "Chats/a #1.md", title: "t", day: "" })).toBe("t");
  });

  it("writes a new project note with frontmatter, a lead and one mined section", () => {
    const text = renderProject(harbor, NOW);
    expect(text.startsWith('---\ntags: [project]\nsource: "mined from chats"\naliases: ["Harbor project"]\n---\n# Harbor\n\nA booking app for small hotels.\n\n<!-- mined:start -->\n## From chats\n')).toBe(true);
    expect(text.endsWith("<!-- mined:end -->\n")).toBe(true);
    const section = readSection(text, "mined") ?? "";
    expect(section).toContain("*Mined from 2 chats on 2026-12-01.");
    expect(section).toContain("### Decisions\n- Use Postgres. (2026-09-01)");
    expect(section).toContain("### Open items\n- Pick a payment vendor. (2026-09-01)");
    expect(section).toContain("### People\n- [[Lena Fischer]]\n- Piet");
    expect(section).toContain("### Source chats\n- 2026-09-02 [[Chats/Codex/Work/2026-09-02 chat 2 [02]|chat 2]]\n- 2026-09-01 [[Chats/Codex/Work/2026-09-01 chat 1 [01]|chat 1]]");
  });

  it("adds the alias only to a project with a one-word name", () => {
    expect(renderProject(harbor, NOW)).toContain('aliases: ["Harbor project"]');
    expect(renderProject(north, NOW)).not.toContain("aliases");
    expect(renderPerson(lena, NOW)).not.toContain("aliases");
  });

  it("ends the lead with one full stop", () => {
    expect(leadLine("A booking app")).toBe("A booking app.");
    expect(leadLine("A booking app. ")).toBe("A booking app.");
    expect(leadLine("  ")).toBe("");
  });

  it("writes notes that recall reads: the kind, the lead and the alias", () => {
    const files = noteFiles(mined, NOW);
    expect(files.map((f) => `${f.folder}/${f.file}`).sort()).toEqual(["People/Lena Fischer.md", "Projects/Harbor.md", "Projects/North Wind.md"]);
    const projectNote = parseNote("Projects/Harbor.md", renderProject(harbor, NOW), NOW.getTime(), CONFIG);
    expect(projectNote && !("blocked" in projectNote) ? { kind: projectNote.kind, title: projectNote.title, lead: projectNote.lead, aliases: projectNote.aliases } : null).toEqual({
      kind: "note",
      title: "Harbor",
      lead: "A booking app for small hotels.",
      aliases: ["Harbor project"],
    });
    const personText = renderPerson(lena, NOW);
    expect(personText).toContain("# Lena Fischer\n\nBackend developer at the agency.\n\n<!-- mined:start -->");
    expect(personSection(lena, NOW)).toContain("### Projects\n- [[Harbor]]");
    // The tag alone makes it a person: the out folder need not be a people folder.
    const personNote = parseNote("Mined/Lena Fischer.md", personText, NOW.getTime(), CONFIG);
    expect(personNote && !("blocked" in personNote) ? { kind: personNote.kind, title: personNote.title, lead: personNote.lead } : null).toEqual({
      kind: "person",
      title: "Lena Fischer",
      lead: "Backend developer at the agency.",
    });
  });

  it("replaces only the mined section of a note that exists", () => {
    const first = renderProject(harbor, NOW);
    expect(mergeNote(null, first, projectSection(harbor, NOW))).toBe(first);
    const owned = first.replace("A booking app for small hotels.", "My own words about Harbor.").replace('aliases: ["Harbor project"]', "aliases: [HB]") + "\n## My notes\n- Ask about the pier\n";
    const later = { ...harbor, decisions: [{ text: "Move to SQLite.", day: "2026-10-01" }] };
    const merged = mergeNote(owned, renderProject(later, NOW), projectSection(later, NOW));
    expect(merged).toContain("My own words about Harbor.");
    expect(merged).toContain("aliases: [HB]");
    expect(merged).toContain("## My notes\n- Ask about the pier\n");
    expect(merged).toContain("- Move to SQLite. (2026-10-01)");
    expect(merged).not.toContain("Use Postgres.");
    expect(merged).not.toContain("A booking app for small hotels.");
    expect(merged.split("<!-- mined:start -->")).toHaveLength(2);
    // A note the owner wrote, with no section yet: the section goes at the end.
    const plain = mergeNote("# Harbor\n\nMine.\n", first, projectSection(harbor, NOW));
    expect(plain.startsWith("# Harbor\n\nMine.\n\n<!-- mined:start -->")).toBe(true);
  });
});

describe("applyNames", () => {
  const chat = { path: "Chats/a.md", title: "a", day: "2026-09-01" };
  const project = (name: string, people: string[] = []) => ({ name, description: "", decisions: [{ date: "2026-09-01", text: `Decision in ${name}.` }], open: [], people });
  it("renames and drops names before the merge, whatever their case or spacing", () => {
    const mined = [
      { chat, extraction: { summary: "", projects: [project("atlas-app", ["Mira Okafor"]), project("Atlas", ["Mira  Okafor-Lind"]), project("scratch")], people: [{ name: "Mira Okafor", role: "Lead" }] } },
    ];
    const out = applyNames(mined, { rename: { "Atlas App": "Atlas", "mira okafor": "Mira Okafor-Lind" }, drop: ["Scratch"] });
    expect(out[0]?.extraction.projects.map((p) => p.name)).toEqual(["Atlas", "Atlas"]);
    expect(out[0]?.extraction.projects[0]?.people).toEqual(["Mira Okafor-Lind"]);
    expect(out[0]?.extraction.people).toEqual([{ name: "Mira Okafor-Lind", role: "Lead" }]);
    expect(reduce(out).projects.map((p) => p.name)).toEqual(["Atlas"]);
  });

  it("leaves out lines that have a skipped word, as a whole word in any case", () => {
    const mined = [
      { chat, extraction: { summary: "", projects: [{ name: "Atlas", description: "Work for Zebra-Corp on billing.", decisions: [{ date: "2026-09-01", text: "Invoice ZEBRA monthly." }, { date: "2026-09-02", text: "Use Postgres for zebras." }], open: ["Ask Zebra's team."], people: [] }], people: [{ name: "Mira Okafor", role: "Lead at Zebra" }] } },
    ];
    const out = applyNames(mined, { rename: {}, drop: [], skip: ["zebra"] })[0]?.extraction;
    expect(out?.projects[0]?.description).toBe("");
    expect(out?.projects[0]?.decisions.map((d) => d.text)).toEqual(["Use Postgres for zebras."]);
    expect(out?.projects[0]?.open).toEqual([]);
    expect(out?.people).toEqual([]);
  });
});
