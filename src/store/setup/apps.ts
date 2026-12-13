import type { AppName } from "../settings";
import { ANSWERS_SETUP } from "./answers";
import type { AppSetup, Field, Guide, Section, Values } from "./model";
import { defaultModel, isChatProvider, type ChatProvider } from "../chat";
import { testAircraft, testHackosChat, testHackosSpeech, testTraffic } from "./tests";
import { testClaude, testCodeSpeech, testGitHub } from "./codetests";
import { CLAUDE_MODELS } from "../codeclaude";

/**
 * The set-up screen of each app. To add an app: describe its sections here (see `flightData`), and give each
 * section the `test` that makes one cheap call. Nothing else in the screen changes.
 */

const PROVIDER_GUIDES: Record<string, Guide> = {
  fr24: { text: "Flightradar24 API. Make an account, then create a key in the API area.", linkLabel: "fr24api.flightradar24.com", href: "https://fr24api.flightradar24.com/" },
  "adsbx-rapidapi": { text: "ADS-B Exchange on RapidAPI. Subscribe to a plan, then copy your RapidAPI key.", linkLabel: "rapidapi.com/adsbx", href: "https://rapidapi.com/adsbx/api/adsbexchange-com1" },
  airlabs: { text: "AirLabs. Sign up, then copy the API key from your dashboard.", linkLabel: "airlabs.co", href: "https://airlabs.co/" },
  "airplanes-live": { text: "airplanes.live. Get an API key from airplanes.live, then paste it here.", linkLabel: "airplanes.live", href: "https://airplanes.live/" },
};

const aircraftFields = (): Field[] => [
  {
    id: "provider",
    label: "Service",
    kind: "choice",
    path: ["aircraft", "provider"],
    defaultValue: "fr24",
    required: true,
    options: [
      { value: "fr24", label: "Flightradar24" },
      { value: "adsbx-rapidapi", label: "ADS-B Exchange" },
      { value: "airlabs", label: "AirLabs" },
      { value: "airplanes-live", label: "airplanes.live" },
    ],
  },
  { id: "key", label: "API key", kind: "secret", path: ["aircraft", "key"], required: true, maxLength: 512, placeholder: "Paste your key" },
];

const flightData = (about: string, optional: boolean): Section => ({
  id: "aircraft",
  title: "Flight data",
  icon: "plane",
  summary: "Aircraft positions",
  about,
  guide: (v: Values) => PROVIDER_GUIDES[v.provider ?? "fr24"] ?? PROVIDER_GUIDES.fr24!,
  fields: aircraftFields(),
  optional,
  test: testAircraft,
});

const CHAT_GUIDES: Record<ChatProvider, Guide> = {
  anthropic: { text: "Anthropic. Make an account, add credit, then create a key. Your Anthropic account pays for each message.", linkLabel: "console.anthropic.com", href: "https://console.anthropic.com/settings/keys" },
  openrouter: { text: "OpenRouter. Make an account, add credit, then create a key. One key reaches many models. Your OpenRouter account pays.", linkLabel: "openrouter.ai/keys", href: "https://openrouter.ai/keys" },
  openai: { text: "OpenAI. Make an account, add credit, then create a key. Your OpenAI account pays for each message.", linkLabel: "platform.openai.com/api-keys", href: "https://platform.openai.com/api-keys" },
  groq: { text: "Groq. Make an account, then create a key. Your Groq account pays for each message, if your plan has a cost.", linkLabel: "console.groq.com/keys", href: "https://console.groq.com/keys" },
};

const SPEECH_GUIDES: Record<string, Guide> = {
  groq: { text: "Groq. Make an account, then create a key. Your Groq account pays for each recording.", linkLabel: "console.groq.com/keys", href: "https://console.groq.com/keys" },
  openai: { text: "OpenAI. Make an account, add credit, then create a key. Your OpenAI account pays for each recording.", linkLabel: "platform.openai.com/api-keys", href: "https://platform.openai.com/api-keys" },
};

const chatProvider = (v: Values): ChatProvider => (isChatProvider(v.provider) ? v.provider : "anthropic");

const hackosChat: Section = {
  id: "chat",
  title: "Chat model",
  icon: "spark",
  summary: "Answers your messages",
  about: "The model that answers you. Your phone sends your messages to it directly.",
  guide: (v) => CHAT_GUIDES[chatProvider(v)],
  fields: [
    {
      id: "provider",
      label: "Service",
      kind: "choice",
      path: ["chat", "provider"],
      defaultValue: "anthropic",
      required: true,
      options: [
        { value: "anthropic", label: "Anthropic" },
        { value: "openrouter", label: "OpenRouter" },
        { value: "openai", label: "OpenAI" },
        { value: "groq", label: "Groq" },
      ],
    },
    { id: "key", label: "API key", kind: "secret", path: ["chat", "key"], required: true, maxLength: 512, placeholder: "Paste your key" },
    {
      id: "model",
      label: "Model",
      kind: "text",
      path: ["chat", "model"],
      required: true,
      maxLength: 120,
      defaultFor: (v) => defaultModel(chatProvider(v)),
      help: "Any model name your service offers. The name shown is a good start.",
    },
  ],
  test: testHackosChat,
};

const hackosSpeech: Section = {
  id: "speech",
  title: "Speech-to-text",
  icon: "mic",
  summary: "Turns your voice into text",
  about: "Turns your voice into text before it goes to the model.",
  guide: (v) => SPEECH_GUIDES[v.provider ?? "groq"] ?? SPEECH_GUIDES.groq!,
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
    {
      id: "key",
      label: "API key",
      kind: "secret",
      path: ["speech", "key"],
      required: true,
      maxLength: 512,
      placeholder: "Paste your key",
      help: "A Groq key can serve both chat and speech. Paste the same key in both sections.",
    },
  ],
  test: testHackosSpeech,
};

const hackosAbout: Section = {
  id: "about",
  title: "About you",
  icon: "person",
  summary: "Your name",
  about: "Your name goes into the model's instructions, so it knows who you are. You can leave it empty.",
  fields: [{ id: "userName", label: "Your name", kind: "text", path: ["userName"], maxLength: 80, placeholder: "For example, Sam" }],
  optional: true,
};

const codeClaude: Section = {
  id: "claude",
  title: "Claude",
  icon: "spark",
  summary: "Reads and edits your code",
  about: "The model that reads and edits your repository. Each task costs money on your own Claude Console account.",
  guide: {
    text: "Anthropic Console. Make an account, add credit, then create an API key. A claude.ai subscription login cannot be used here.",
    linkLabel: "console.anthropic.com",
    href: "https://console.anthropic.com/",
  },
  fields: [
    { id: "claudeKey", label: "API key", kind: "secret", path: ["claudeKey"], required: true, maxLength: 512, placeholder: "Paste your key" },
    { id: "model", label: "Model", kind: "choice", path: ["model"], defaultValue: CLAUDE_MODELS[0].value, required: true, options: CLAUDE_MODELS },
  ],
  test: testClaude,
};

const codeSpeech: Section = {
  id: "speech",
  title: "Speech-to-text",
  icon: "mic",
  summary: "Turns your voice into text",
  about: "Turns your voice into text before it goes to Claude.",
  guide: (v) => SPEECH_GUIDES[v.provider ?? "groq"] ?? SPEECH_GUIDES.groq!,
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
  test: testCodeSpeech,
};

const codeGitHub: Section = {
  id: "github",
  title: "GitHub repository",
  icon: "branch",
  summary: "Where Claude works",
  about: "The repository Claude works on. Each task gets a new branch and a pull request. The test cannot check the Pull requests permission.",
  guide: {
    text: "Make a fine-grained token that reaches only this repository. Give it Contents: Read and write, and Pull requests: Read and write.",
    linkLabel: "github.com/settings/personal-access-tokens",
    href: "https://github.com/settings/personal-access-tokens",
  },
  fields: [
    { id: "token", label: "Token", kind: "secret", path: ["github", "token"], required: true, maxLength: 512, placeholder: "Paste your token" },
    {
      id: "repo",
      label: "Repository",
      kind: "text",
      path: ["github", "repo"],
      required: true,
      maxLength: 140,
      placeholder: "owner/name",
      pattern: { re: /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, message: "Write it as owner/name." },
    },
    { id: "branch", label: "Base branch", kind: "text", path: ["github", "branch"], defaultValue: "main", required: true, maxLength: 100, help: "Pull requests go into this branch. Claude never writes to it directly." },
  ],
  test: testGitHub,
};

export const SETUPS: Partial<Record<AppName, AppSetup>> = {
  answers: ANSWERS_SETUP,
  sky: {
    app: "sky",
    tagline: "The aircraft above you.",
    intro: "Sky shows the aircraft above you. It needs a flight data key. Your phone asks the service directly, and the key stays on this phone.",
    sections: [flightData("Where the aircraft come from. Each check costs one call on your plan.", false)],
  },
  code: {
    app: "code",
    tagline: "Claude works on your repository.",
    intro:
      "Claude reads and edits your GitHub repository and opens a pull request. Each change waits for your tap. It cannot run commands or tests. Your phone calls Claude, GitHub and the speech service directly, and the keys stay on this phone.",
    sections: [codeClaude, codeSpeech, codeGitHub],
  },
  hackos: {
    app: "hackos",
    tagline: "Talk to a chat model.",
    intro: "HackOS lets you talk to a chat model through your glasses. It needs a chat key and a speech key. Your phone calls the services directly, and the keys stay on this phone.",
    sections: [hackosChat, hackosSpeech, hackosAbout],
  },
  around: {
    app: "around",
    tagline: "A map of your surroundings.",
    intro: "Around draws a map of your surroundings. It works with no key. Add keys to see aircraft and traffic on it.",
    sections: [
      flightData("Adds aircraft to the map. Each check costs one call on your plan.", true),
      {
        id: "traffic",
        title: "Traffic incidents",
        icon: "alert",
        summary: "Crashes and closed roads",
        about: "Adds crashes, closed roads and roadworks to the map.",
        guide: { text: "TomTom. Sign up, make an app, then copy its API key. The free plan is enough.", linkLabel: "developer.tomtom.com", href: "https://developer.tomtom.com/" },
        fields: [{ id: "tomtomKey", label: "API key", kind: "secret", path: ["traffic", "tomtomKey"], required: true, maxLength: 512, placeholder: "Paste your key" }],
        optional: true,
        test: testTraffic,
      },
    ],
  },
};

/** Apps that have no set-up yet show a short note instead of a form. */
export const noSetup = (app: AppName): AppSetup => ({ app, intro: "This app is not ready in the store build yet.", sections: [] });
export const setupFor = (app: AppName): AppSetup => SETUPS[app] ?? noSetup(app);
