import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  handleKey,
  indexNotes,
  matchHandles,
  nameKey,
  noteNames,
  parseBirthday,
  parseCsv,
  parseInstagram,
  parseLinkedIn,
  parseVCards,
  renderBody,
  renderNewNote,
  SKIP_COMPANY,
  SKIP_DUPLICATE,
  SKIP_LONG_NAME,
  SKIP_NO_DETAILS,
  SKIP_NO_NAME,
  updateNote,
  type Person,
} from "../server/importpeople";
import { readSection, sectionEnd, sectionStart } from "../server/notesection";
import { parseNote, type VaultConfig } from "../server/vault";
import { formatReport, parseArgs, runImport, SKIP_AMBIGUOUS, SKIP_NOT_PLAIN, type ImportOptions } from "../scripts/import-people";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "import");
const fixture = (name: string): string => join(FIXTURES, name);
const read = (name: string): Promise<string> => readFile(fixture(name), "utf8");

/** What must never reach a note: phone numbers, email addresses, streets, postal codes, card notes. */
const PRIVATE = [/@[a-z]+\.example/i, /5550/, /555 01/, /Keizersgracht/, /Fjordvej/, /1015 CJ/, /8000/, /Gate code/, /nuts/, /javascript:/];
function expectNoPrivate(text: string): void {
  for (const pattern of PRIVATE) expect(text).not.toMatch(pattern);
}

const byName = (people: Person[], name: string): Person => {
  const person = people.find((p) => p.name === name);
  if (!person) throw new Error(`No ${name}`);
  return person;
};

describe("vCard parser", () => {
  it("reads names, work, city, country, birthday and web addresses", async () => {
    const { people } = parseVCards(await read("contacts.vcf"));
    expect(people.map((p) => p.name)).toEqual(["Sarah Chen", "Daniel Okafor", "Mira Østergård", "Tom Visser"]);
    expect(byName(people, "Sarah Chen")).toEqual({
      name: "Sarah Chen",
      // A folded line, and an escaped comma.
      title: "Head of procurement, EMEA and the Americas",
      // The company without the department.
      company: "Northwind Traders, Inc.",
      city: "Amsterdam",
      country: "Netherlands",
      birthday: { year: 1988, month: 3, day: 14 },
      // "item2.URL" with an escaped colon; the javascript: address is dropped; the second card's address is merged.
      urls: ["https://northwind.example/team/sarah", "https://example.org/sarah"],
      connectedOn: "",
      linkedinUrl: "",
    });
  });

  it("reads a vCard 4.0 card with a quoted parameter that holds a colon and a semicolon", async () => {
    const mira = byName(parseVCards(await read("contacts.vcf")).people, "Mira Østergård");
    expect(mira.title).toBe("Research lead");
    expect(mira.company).toBe("Fjord Labs");
    expect([mira.city, mira.country]).toEqual(["Aarhus", "Denmark"]);
    expect(mira.birthday).toEqual({ year: null, month: 9, day: 21 });
    expect(mira.urls).toEqual(["http://fjordlabs.example/mira"]);
  });

  it("reads a birthday with and without a year", async () => {
    expect(parseBirthday("1988-03-14")).toEqual({ year: 1988, month: 3, day: 14 });
    expect(parseBirthday("19880314")).toEqual({ year: 1988, month: 3, day: 14 });
    expect(parseBirthday("--0314")).toEqual({ year: null, month: 3, day: 14 });
    expect(parseBirthday("--03-14")).toEqual({ year: null, month: 3, day: 14 });
    expect(parseBirthday("1988-03-14T00:00:00Z")).toEqual({ year: 1988, month: 3, day: 14 });
    // macOS Contacts: a birthday without a year.
    expect(parseBirthday("1604-07-02", "1604")).toEqual({ year: null, month: 7, day: 2 });
    expect(parseBirthday("1988-13-01")).toBeNull();
    expect(parseBirthday("1988-02-30")).toBeNull();
    expect(parseBirthday("circa 1800")).toBeNull();
    const daniel = byName(parseVCards(await read("contacts.vcf")).people, "Daniel Okafor");
    expect(daniel.birthday).toEqual({ year: null, month: 7, day: 2 });
  });

  it("skips a company card, a single name and a long name, and merges a duplicate", async () => {
    const { skipped } = parseVCards(await read("contacts.vcf"));
    expect(skipped).toEqual({ [SKIP_COMPANY]: 1, [SKIP_NO_NAME]: 1, [SKIP_LONG_NAME]: 1, [SKIP_DUPLICATE]: 1 });
  });

  it("reads CRLF line ends, a tab fold and a group prefix", () => {
    const card = ["BEGIN:VCARD", "VERSION:3.0", "N:de Vries;Anna;;;", "FN:Anna de Vries", "item1.TITLE:Product", "\tmanager", "item3.ORG:Polder\\; Works;Design", "END:VCARD", ""].join("\r\n");
    expect(parseVCards(card).people).toEqual([
      { name: "Anna de Vries", title: "Productmanager", company: "Polder; Works", city: "", country: "", birthday: null, urls: [], connectedOn: "", linkedinUrl: "" },
    ]);
  });

  it("uses FN when N has no parts, and drops a field that holds an email address or a phone number", () => {
    const card = "BEGIN:VCARD\nVERSION:3.0\nFN:Jonas Berg\nTITLE:jonas@berg.example\nORG:Call 020 555 0142\nEND:VCARD\n";
    const [jonas] = parseVCards(card).people;
    expect(jonas).toMatchObject({ name: "Jonas Berg", title: "", company: "" });
  });

  it("never keeps a phone number, an email address, a street or a card note", async () => {
    expectNoPrivate(JSON.stringify(parseVCards(await read("contacts.vcf"))));
  });
});

describe("CSV parser", () => {
  it("reads quoted fields with commas, quotes and line breaks", () => {
    expect(parseCsv('a,"b, c","say ""hi""",\r\n"two\nlines",,x\n\nlast')).toEqual([
      ["a", "b, c", 'say "hi"', ""],
      ["two\nlines", "", "x"],
      ["last"],
    ]);
    expect(parseCsv("")).toEqual([]);
    expect(parseCsv('"",b\n')).toEqual([["", "b"]]);
    expect(parseCsv("﻿a,b")).toEqual([["a", "b"]]);
  });
});

describe("LinkedIn parser", () => {
  it("skips the notes at the top and reads the connections", async () => {
    const { people, skipped } = parseLinkedIn(await read("Connections.csv"));
    expect(people).toEqual([
      {
        name: "Sarah Chen",
        title: "Head of procurement, EMEA",
        company: "Northwind Traders, Inc.",
        city: "",
        country: "",
        birthday: null,
        urls: [],
        connectedOn: "14 Mar 2024",
        linkedinUrl: "https://www.linkedin.com/in/sarah-chen-00000001",
      },
      {
        // "Raman, PhD": the credential is not part of the name.
        name: "Priya Raman",
        title: "Staff engineer",
        company: 'Acme "Rocket" Labs',
        city: "",
        country: "",
        birthday: null,
        urls: [],
        connectedOn: "02 Jan 2023",
        linkedinUrl: "https://www.linkedin.com/in/priya-raman-00000002",
      },
      // An address that is not http or https is dropped.
      { name: "Liam Novak", title: "Founder", company: "", city: "", country: "", birthday: null, urls: [], connectedOn: "31 Dec 2021", linkedinUrl: "" },
    ]);
    expect(skipped).toEqual({ [SKIP_NO_NAME]: 2, [SKIP_DUPLICATE]: 1 });
  });

  it("never keeps an email address", async () => {
    const parsed = parseLinkedIn(await read("Connections.csv"));
    expectNoPrivate(JSON.stringify(parsed));
    expectNoPrivate(parsed.people.map((p) => renderNewNote("linkedin", p)).join("\n"));
  });

  it("refuses a file without the header row", () => {
    expect(() => parseLinkedIn("name,company\nSarah Chen,Northwind\n")).toThrow("not a LinkedIn connections file");
  });
});

describe("Instagram parser", () => {
  it("reads the handles of following.json and followers_1.json", async () => {
    // The third item is the newer shape: the handle in "title", no "value".
    expect(parseInstagram(await read("following.json"))).toEqual(["sarah.chen_88", "harbour.coffee", "danielokafor", "x9_"]);
    expect(parseInstagram(await read("followers_1.json"))).toEqual(["sarahchen", "nobody_here_42"]);
  });

  it("refuses a file of another shape", () => {
    expect(() => parseInstagram("not json")).toThrow("not JSON");
    expect(() => parseInstagram('{"other": 1}')).toThrow("no list of accounts");
  });

  it("matches a handle to a full name", () => {
    expect(handleKey("sarah.chen_88")).toBe("sarahchen");
    expect(nameKey("Sarah Chen")).toBe("sarahchen");
    expect(nameKey("Sarah")).toBe("");
    const notes = [
      { file: "Sarah Chen.md", text: "# Sarah Chen\n" },
      { file: "Sara Hchen.md", text: "# Sara Hchen\n" },
      { file: "Daniel Okafor.md", text: "# Daniel Okafor\n" },
    ];
    // Two notes share the key "sarahchen": the handle goes to neither.
    const { byFile, unmatched } = matchHandles(["sarah.chen_88", "danielokafor", "x9_"], notes);
    expect([...byFile]).toEqual([["Daniel Okafor.md", ["danielokafor"]]]);
    expect(unmatched).toBe(2);
  });
});

describe("notes", () => {
  const sarah = async (): Promise<Person> => byName(parseVCards(await read("contacts.vcf")).people, "Sarah Chen");

  it("renders a new contacts note", async () => {
    expect(renderNewNote("contacts", await sarah())).toBe(
      [
        "---",
        "tags: [person]",
        'source: "contacts import"',
        'birthday: "1988-03-14"',
        "---",
        "# Sarah Chen",
        "",
        "Head of procurement, EMEA and the Americas, Northwind Traders, Inc.",
        "",
        "<!-- contact:start -->",
        "- Role: Head of procurement, EMEA and the Americas",
        "- Company: Northwind Traders, Inc.",
        "- Based in: Amsterdam, Netherlands",
        "- Born: 14 March 1988",
        "- Link: https://northwind.example/team/sarah",
        "- Link: https://example.org/sarah",
        "<!-- contact:end -->",
        "",
      ].join("\n"),
    );
  });

  it("writes a birthday without a year as MM-DD, and a note with a company only", async () => {
    const people = parseVCards(await read("contacts.vcf")).people;
    const daniel = renderNewNote("contacts", byName(people, "Daniel Okafor"));
    expect(daniel).toContain('birthday: "07-02"');
    expect(daniel).toContain("\n# Daniel Okafor\n\nArchitect.\n\n");
    expect(daniel).toContain("- Born: 2 July\n");
    const companyOnly: Person = { ...byName(people, "Daniel Okafor"), title: "", company: "Polder Works", birthday: null };
    expect(renderNewNote("contacts", companyOnly)).toBe(
      '---\ntags: [person]\nsource: "contacts import"\n---\n# Daniel Okafor\n\nPolder Works.\n\n<!-- contact:start -->\n- Company: Polder Works\n<!-- contact:end -->\n',
    );
  });

  it("renders a LinkedIn note without a lead when there is no role or company", () => {
    const person: Person = { name: "Liam Novak", title: "", company: "", city: "", country: "", birthday: null, urls: [], connectedOn: "31 Dec 2021", linkedinUrl: "ftp://x.example/a" };
    expect(renderBody("linkedin", person)).toBe("- Connected on LinkedIn: 31 Dec 2021");
    expect(renderNewNote("linkedin", person)).toBe(
      '---\ntags: [person]\nsource: "linkedin import"\n---\n# Liam Novak\n\n<!-- linkedin:start -->\n- Connected on LinkedIn: 31 Dec 2021\n<!-- linkedin:end -->\n',
    );
  });

  it("gives a lead that recall reads from the new note", async () => {
    const config: VaultConfig = { root: "/v", folders: ["People"], exclude: [], people: ["People"], meetings: "Meetings", self: ["josh"], cue: true };
    const note = parseNote("People/Sarah Chen.md", renderNewNote("contacts", await sarah()), 0, config);
    expect(note && !("blocked" in note) ? { kind: note.kind, title: note.title, lead: note.lead } : null).toEqual({
      kind: "person",
      title: "Sarah Chen",
      lead: "Head of procurement, EMEA and the Americas, Northwind Traders, Inc.",
    });
  });

  it("cannot forge a marker from a field", () => {
    const card = "BEGIN:VCARD\nVERSION:3.0\nFN:Eva Marker\nTITLE:Boss <!-- contact:end --> # extra\nEND:VCARD\n";
    const note = renderNewNote("contacts", byName(parseVCards(card).people, "Eva Marker"));
    expect(note.split(sectionEnd("contact")).length).toBe(2);
    expect(note.split(sectionStart("contact")).length).toBe(2);
  });

  it("replaces only its own section in a note that exists", () => {
    const mine = '---\ntags: [friend]\nrole: "Sailor"\n---\n# Sarah Chen\n\nMet at the summit.  \n\n<!-- contact:start -->\n- Role: Old\n<!-- contact:end -->\n\n## My notes\n- Likes sailing\n\n<!-- web-profile:start -->\n## Web profile\n<!-- web-profile:end -->\n';
    const next = updateNote(mine, "contact", "- Role: New");
    expect(next).toBe(mine.replace("- Role: Old", "- Role: New"));
    expect(updateNote(next, "contact", "- Role: New")).toBe(next);
    // Another importer adds its own section at the end and leaves the rest byte for byte.
    const both = updateNote(next, "linkedin", "- LinkedIn: https://www.linkedin.com/in/x");
    expect(both.startsWith(next.replace(/\s*$/, ""))).toBe(true);
    expect(readSection(both, "contact")).toBe("- Role: New");
    expect(readSection(both, "linkedin")).toBe("- LinkedIn: https://www.linkedin.com/in/x");
    // Nothing to say: the note stays as it is.
    expect(updateNote(mine, "linkedin", "")).toBe(mine);
  });

  it("finds a note by its file name, its heading and its aliases", () => {
    const note = { file: "S Chen.md", text: '---\naliases: [Sarah Chen, "Sarah C."]\n---\n# Sarah Chén\n\nText\n' };
    expect(noteNames(note)).toEqual(["S Chen", "Sarah Chén", "Sarah Chen", "Sarah C."]);
    const listed = { file: "D.md", text: "---\naliases:\n  - Daniel Okafor\n  - Dan\n---\nText\n" };
    expect(noteNames(listed)).toEqual(["D", "Daniel Okafor", "Dan"]);
    const index = indexNotes([note, listed, { file: "Dan.md", text: "" }]);
    expect(index.get("sarah chen")).toBe("S Chen.md");
    expect(index.get("daniel okafor")).toBe("D.md");
    expect(index.get("dan")).toBeNull();
  });
});

describe("import run", () => {
  const dirs: string[] = [];
  const tempVault = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "g2hud-import-"));
    dirs.push(dir);
    return dir;
  };
  afterAll(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });
  const options = (vault: string, source: ImportOptions["source"], file: string, dry = false): ImportOptions => ({ source, file: fixture(file), folder: join(vault, "People"), dry });
  const note = (vault: string, name: string): Promise<string> => readFile(join(vault, "People", name), "utf8");

  it("creates notes from contacts, and a second run changes nothing", async () => {
    const vault = await tempVault();
    const first = await runImport(options(vault, "contacts", "contacts.vcf"));
    expect(first).toEqual({
      created: ["Sarah Chen.md", "Daniel Okafor.md", "Mira Østergård.md"],
      updated: [],
      unchanged: 0,
      skipped: { [SKIP_COMPANY]: 1, [SKIP_NO_NAME]: 1, [SKIP_LONG_NAME]: 1, [SKIP_DUPLICATE]: 1, [SKIP_NO_DETAILS]: 1 },
      unmatched: null,
    });
    expect((await readdir(join(vault, "People"))).sort()).toEqual(["Daniel Okafor.md", "Mira Østergård.md", "Sarah Chen.md"]);
    const text = await note(vault, "Sarah Chen.md");
    expect(text).toBe(renderNewNote("contacts", byName(parseVCards(await read("contacts.vcf")).people, "Sarah Chen")));
    for (const file of first.created) expectNoPrivate(await note(vault, file));

    const second = await runImport(options(vault, "contacts", "contacts.vcf"));
    expect({ created: second.created, updated: second.updated, unchanged: second.unchanged }).toEqual({ created: [], updated: [], unchanged: 3 });
    expect(await note(vault, "Sarah Chen.md")).toBe(text);
  });

  it("updates a note that exists and keeps the owner's text and frontmatter", async () => {
    const vault = await tempVault();
    await mkdir(join(vault, "People"));
    const mine = '---\ntags: [friend]\nbirthday: "01-01"\n---\n# Sarah Chen\n\nMet at the summit.\n\n## My notes\n- Likes sailing\n';
    // The file name has another case and an accent: the folded name still matches.
    await writeFile(join(vault, "People", "sarah chén.md"), mine);
    const report = await runImport(options(vault, "contacts", "contacts.vcf"));
    expect(report.updated).toEqual(["sarah chén.md"]);
    expect(report.created).toEqual(["Daniel Okafor.md", "Mira Østergård.md"]);
    const text = await note(vault, "sarah chén.md");
    expect(text.startsWith(mine)).toBe(true);
    expect(text.slice(mine.length)).toBe(
      "\n<!-- contact:start -->\n- Role: Head of procurement, EMEA and the Americas\n- Company: Northwind Traders, Inc.\n- Based in: Amsterdam, Netherlands\n- Born: 14 March 1988\n- Link: https://northwind.example/team/sarah\n- Link: https://example.org/sarah\n<!-- contact:end -->\n",
    );

    // LinkedIn adds its own section to the same note, and makes the people it does not know.
    const linked = await runImport(options(vault, "linkedin", "Connections.csv"));
    expect(linked).toEqual({
      created: ["Priya Raman.md", "Liam Novak.md"],
      updated: ["sarah chén.md"],
      unchanged: 0,
      skipped: { [SKIP_NO_NAME]: 2, [SKIP_DUPLICATE]: 1 },
      unmatched: null,
    });
    const both = await note(vault, "sarah chén.md");
    expect(both.startsWith(text.trimEnd())).toBe(true);
    expect(readSection(both, "linkedin")).toBe(
      "- Role: Head of procurement, EMEA\n- Company: Northwind Traders, Inc.\n- Connected on LinkedIn: 14 Mar 2024\n- LinkedIn: https://www.linkedin.com/in/sarah-chen-00000001",
    );
    expect(await note(vault, "Priya Raman.md")).toBe(
      '---\ntags: [person]\nsource: "linkedin import"\n---\n# Priya Raman\n\nStaff engineer, Acme "Rocket" Labs.\n\n<!-- linkedin:start -->\n- Role: Staff engineer\n- Company: Acme "Rocket" Labs\n- Connected on LinkedIn: 02 Jan 2023\n- LinkedIn: https://www.linkedin.com/in/priya-raman-00000002\n<!-- linkedin:end -->\n',
    );
    for (const file of await readdir(join(vault, "People"))) expectNoPrivate(await note(vault, file));

    // The owner edits the note; the next run keeps the edit and has nothing to do.
    const edited = both.replace("- Likes sailing", "- Likes sailing\n- Owes me a coffee");
    await writeFile(join(vault, "People", "sarah chén.md"), edited);
    const again = await runImport(options(vault, "linkedin", "Connections.csv"));
    expect({ created: again.created, updated: again.updated, unchanged: again.unchanged }).toEqual({ created: [], updated: [], unchanged: 3 });
    expect(await note(vault, "sarah chén.md")).toBe(edited);
  });

  it("writes nothing in a dry run", async () => {
    const vault = await tempVault();
    const opts = options(vault, "contacts", "contacts.vcf", true);
    const report = await runImport(opts);
    expect(report.created).toEqual(["Sarah Chen.md", "Daniel Okafor.md", "Mira Østergård.md"]);
    expect(await readdir(vault)).toEqual([]);
    expect(formatReport(report, opts)).toBe(
      [
        `Dry run: nothing is written. People folder: ${join(vault, "People")}`,
        "  create  Sarah Chen.md",
        "  create  Daniel Okafor.md",
        "  create  Mira Østergård.md",
        "Would create: 3",
        "Would update: 0",
        "Unchanged: 0",
        "Skipped: 5",
        `  ${SKIP_COMPANY}: 1`,
        `  ${SKIP_NO_NAME}: 1`,
        `  ${SKIP_LONG_NAME}: 1`,
        `  ${SKIP_DUPLICATE}: 1`,
        `  ${SKIP_NO_DETAILS}: 1`,
        "",
      ].join("\n"),
    );
  });

  it("adds an Instagram handle to a note that exists and never makes a note", async () => {
    const vault = await tempVault();
    const empty = await runImport(options(vault, "instagram", "following.json"));
    expect(empty).toEqual({ created: [], updated: [], unchanged: 0, skipped: {}, unmatched: 4 });
    expect(await readdir(vault)).toEqual([]);

    await runImport(options(vault, "contacts", "contacts.vcf"));
    const before = await note(vault, "Sarah Chen.md");
    const report = await runImport(options(vault, "instagram", "following.json"));
    expect(report).toEqual({ created: [], updated: ["Sarah Chen.md", "Daniel Okafor.md"], unchanged: 0, skipped: {}, unmatched: 2 });
    expect((await readdir(join(vault, "People"))).length).toBe(3);
    expect(await note(vault, "Sarah Chen.md")).toBe(`${before}\n<!-- instagram:start -->\n- Instagram: @sarah.chen_88\n<!-- instagram:end -->\n`);
    expect(readSection(await note(vault, "Daniel Okafor.md"), "instagram")).toBe("- Instagram: @danielokafor");
    // The report gives unmatched handles as a count only.
    const text = formatReport(report, options(vault, "instagram", "following.json"));
    expect(text).toContain("Handles with no person note: 2");
    expect(text).not.toMatch(/harbour|x9_/);

    // The followers file adds a second handle and keeps the first; a second run changes nothing.
    const followers = await runImport(options(vault, "instagram", "followers_1.json"));
    expect(followers).toEqual({ created: [], updated: ["Sarah Chen.md"], unchanged: 0, skipped: {}, unmatched: 1 });
    expect(readSection(await note(vault, "Sarah Chen.md"), "instagram")).toBe("- Instagram: @sarah.chen_88\n- Instagram: @sarahchen");
    const again = await runImport(options(vault, "instagram", "following.json"));
    expect({ updated: again.updated, unchanged: again.unchanged }).toEqual({ updated: [], unchanged: 2 });
  });

  it("refuses to write through a link", async () => {
    const vault = await tempVault();
    const outside = join(vault, "outside.md");
    await writeFile(outside, "# Secret\n");
    await mkdir(join(vault, "People"));
    await symlink(outside, join(vault, "People", "Sarah Chen.md"));
    // A link whose target is not there yet: a write would make the file outside the folder.
    await symlink(join(vault, "made.md"), join(vault, "People", "Daniel Okafor.md"));
    const report = await runImport(options(vault, "contacts", "contacts.vcf"));
    expect(report.created).toEqual(["Mira Østergård.md"]);
    expect(report.updated).toEqual([]);
    expect(report.skipped[SKIP_NOT_PLAIN]).toBe(2);
    expect(await readFile(outside, "utf8")).toBe("# Secret\n");
    expect((await readdir(vault)).sort()).toEqual(["People", "outside.md"]);
    // Instagram does not follow the link either.
    const insta = await runImport(options(vault, "instagram", "following.json"));
    expect(insta.updated).toEqual([]);
    expect(await readFile(outside, "utf8")).toBe("# Secret\n");
  });

  it("skips a person that two notes claim", async () => {
    const vault = await tempVault();
    await mkdir(join(vault, "People"));
    await writeFile(join(vault, "People", "Sarah Chen.md"), "# Sarah Chen\n");
    await writeFile(join(vault, "People", "Sarah (work).md"), "---\naliases: [Sarah Chen]\n---\n# Sarah\n");
    const report = await runImport(options(vault, "contacts", "contacts.vcf"));
    expect(report.skipped[SKIP_AMBIGUOUS]).toBe(1);
    expect(await note(vault, "Sarah Chen.md")).toBe("# Sarah Chen\n");
  });

  it("reads the command line", () => {
    expect(parseArgs(["contacts", "/tmp/a.vcf", "--dry"], { OBSIDIAN_VAULT: "/v", RECALL_PEOPLE: "CRM/People, Team" })).toEqual({
      source: "contacts",
      file: "/tmp/a.vcf",
      folder: "/v/CRM/People",
      dry: true,
      vault: "/v",
    });
    expect(parseArgs(["linkedin", "/tmp/c.csv", "--vault", "/w", "--out", "Net/People"], { OBSIDIAN_VAULT: "/v" })).toMatchObject({ folder: "/w/Net/People", dry: false, vault: "/w" });
    expect(() => parseArgs(["contacts", "/tmp/a.vcf"], {})).toThrow("No vault");
    expect(() => parseArgs(["facebook", "/tmp/a"], { OBSIDIAN_VAULT: "/v" })).toThrow("Usage");
    expect(() => parseArgs(["contacts", "/tmp/a.vcf", "--out", "../x"], { OBSIDIAN_VAULT: "/v" })).toThrow("--out");
    expect(() => parseArgs(["contacts", "/tmp/a.vcf", "--out", "/abs"], { OBSIDIAN_VAULT: "/v" })).toThrow("--out");
    expect(() => parseArgs(["contacts", "/tmp/a.vcf", "--nope"], { OBSIDIAN_VAULT: "/v" })).toThrow("Unknown option");
  });
});
