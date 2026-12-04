import type { AppSetup, Guide, Values } from "./model";
import { testAnswersSpeech, testClaudeKey, testVault } from "./answerstests";

/**
 * The set-up sections of Answers: Claude (the answers), speech-to-text (the words), About you (optional) and the
 * notes vault (optional). Each is data; the screen (mount.ts) turns it into a form.
 */

const SPEECH_GUIDES: Record<string, Guide> = {
  groq: { text: "Groq. Make an account, then create an API key. The free plan is enough.", linkLabel: "console.groq.com/keys", href: "https://console.groq.com/keys" },
  openai: { text: "OpenAI. Add credit, then create an API key.", linkLabel: "platform.openai.com/api-keys", href: "https://platform.openai.com/api-keys" },
};

/** Where the plugin is described until it is listed in Obsidian's Community plugins. */
export const PLUGIN_PAGE = { label: "Answers for G2 plugin", href: "https://github.com/JoshUnity/g2-hud/blob/main/obsidian-plugin/README.md" };

const VAULT_GUIDES: Record<string, Guide> = {
  none: { text: "Without a vault, Answers still works. It saves no meetings and uses no notes." },
  obsidian: {
    text: "In Obsidian, install Answers for G2 from Community plugins. Open its settings and copy the code here.",
    linkLabel: PLUGIN_PAGE.label,
    href: PLUGIN_PAGE.href,
  },
  github: {
    text: "GitHub. Make a fine-grained token for this one repository only, with Contents: Read and write. Notes stay in your repository. Recall reads only the folders you name.",
    linkLabel: "github.com/settings/personal-access-tokens/new",
    href: "https://github.com/settings/personal-access-tokens/new",
  },
};

const github = { field: "kind", value: "github" } as const;
const obsidian = { field: "kind", value: "obsidian" } as const;

export const ANSWERS_SETUP: AppSetup = {
  app: "answers",
  tagline: "What to say, while you talk.",
  intro: "Answers listens through your glasses and shows what you can say. Your phone talks to the services directly, and your keys stay on this phone.",
  sections: [
    {
      id: "claude",
      title: "Claude",
      icon: "spark",
      summary: "Writes the answers",
      about: "Writes the answers. Each answer costs a little. The cost goes to your own Claude Console account.",
      guide: {
        text: "Claude Console. Make an account, add credit, then create an API key. A claude.ai subscription login does not work here.",
        linkLabel: "console.anthropic.com",
        href: "https://console.anthropic.com/",
      },
      fields: [{ id: "claudeKey", label: "API key", kind: "secret", path: ["claudeKey"], required: true, maxLength: 512, placeholder: "Paste your key" }],
      test: testClaudeKey,
    },
    {
      id: "speech",
      title: "Speech-to-text",
      icon: "mic",
      summary: "Turns speech into text",
      about: "Turns what people say into text. The audio goes to this service, and nowhere else.",
      guide: (v: Values) => SPEECH_GUIDES[v.provider ?? "groq"] ?? SPEECH_GUIDES.groq!,
      fields: [
        {
          id: "provider",
          label: "Service",
          kind: "choice",
          path: ["speech", "provider"],
          defaultValue: "groq",
          required: true,
          options: [
            { value: "groq", label: "Groq" },
            { value: "openai", label: "OpenAI" },
          ],
        },
        { id: "key", label: "API key", kind: "secret", path: ["speech", "key"], required: true, maxLength: 512, placeholder: "Paste your key" },
      ],
      test: testAnswersSpeech,
    },
    {
      id: "about",
      title: "About you",
      icon: "person",
      summary: "Your name and background",
      about: "Your name and a few lines about you. Answers use them to speak as you. Both go to Claude with each question.",
      guide: { text: "Both are optional. Do not put secrets here." },
      fields: [
        { id: "userName", label: "Your name", kind: "text", path: ["userName"], maxLength: 80, placeholder: "Alex" },
        {
          id: "context",
          label: "About you",
          kind: "textarea",
          path: ["context"],
          maxLength: 2000,
          placeholder: "Your job, your projects, what people often ask you.",
          help: "Up to 2000 characters.",
        },
      ],
      optional: true,
    },
    {
      id: "vault",
      title: "Notes vault",
      icon: "note",
      summary: "Saves meetings, recalls notes",
      about: "A place for your notes. It lets Answers save each meeting as a note, and use your notes when it knows who you talk about.",
      guide: (v: Values) => VAULT_GUIDES[v.kind ?? "none"] ?? VAULT_GUIDES.none!,
      fields: [
        {
          id: "kind",
          label: "Where",
          kind: "choice",
          path: ["vault", "kind"],
          defaultValue: "none",
          required: true,
          options: [
            { value: "none", label: "None" },
            { value: "obsidian", label: "Obsidian" },
            { value: "github", label: "GitHub" },
          ],
        },
        {
          id: "code",
          label: "Pairing code",
          kind: "text",
          path: ["vault", "code"],
          required: true,
          maxLength: 40,
          placeholder: "XXXXX-XXXXX-XXXXX-XXXXX",
          // What normalizeCode takes: 20 code characters (any case, no U), with dashes or spaces anywhere.
          pattern: { re: /^[\s-]*(?:[0-9A-TV-Za-tv-z][\s-]*){20}$/, message: "This is not a pairing code. Copy it again from the plugin." },
          masked: true,
          showWhen: obsidian,
        },
        {
          id: "obsidianMeetingsFolder",
          label: "Meetings folder",
          kind: "text",
          path: ["vault", "meetingsFolder"],
          defaultValue: "Meetings",
          maxLength: 200,
          help: "The plugin saves finished meetings here as notes.",
          showWhen: obsidian,
        },
        { id: "token", label: "Token", kind: "secret", path: ["vault", "token"], required: true, maxLength: 512, placeholder: "Paste your token", showWhen: github },
        {
          id: "repo",
          label: "Repository",
          kind: "text",
          path: ["vault", "repo"],
          required: true,
          maxLength: 140,
          placeholder: "owner/notes",
          pattern: { re: /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, message: "Write it as owner/name." },
          showWhen: github,
        },
        { id: "branch", label: "Branch", kind: "text", path: ["vault", "branch"], required: true, defaultValue: "main", maxLength: 100, showWhen: github },
        {
          id: "meetingsFolder",
          label: "Meetings folder",
          kind: "text",
          path: ["vault", "meetingsFolder"],
          defaultValue: "Meetings",
          maxLength: 200,
          help: "Finished meetings are saved here as notes.",
          showWhen: github,
        },
        {
          id: "recallFolders",
          label: "Recall folders",
          kind: "text",
          path: ["vault", "recallFolders"],
          maxLength: 400,
          placeholder: "People, Projects, Meetings",
          help: "Separate folders with commas. Leave empty to turn recall off. Recall also needs your name.",
          showWhen: github,
        },
      ],
      optional: true,
      test: testVault,
    },
  ],
};
