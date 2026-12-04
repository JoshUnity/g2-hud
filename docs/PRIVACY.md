# Privacy policy (template)

This is a template. Review it, fill in the placeholders and check it against local law. It is not legal advice.

**Publisher:** `<publisher name>`
**Contact:** `<contact email>`
**Last updated:** `<date>`

## Summary

Each app sends data straight from your phone to the services you set up. Your keys and settings stay on your phone. The publisher runs one server: the notes mailbox of Answers. It holds only encrypted data that the publisher cannot read. All other data goes to services the publisher does not run.

## Apps and permissions

| App | Permission | What it does |
| --- | --- | --- |
| Answers | `g2-microphone` | Listens through the glasses while listening is on. The audio goes to the speech-to-text service you chose (Groq or OpenAI). With a notes vault connected, each recording also sends a short list of names from your notes (up to about 60), so the service spells them right. |
| Answers | `network` | Sends text to Claude (Anthropic) with your key. Sends notes through the encrypted notes mailbox to your Obsidian, or to your GitHub repo, if you connect one. |
| Code | `g2-microphone` | Records only while you hold the touchpad. The audio goes to the speech-to-text service you chose. |
| Code | `network` | Sends your instructions to Claude (Anthropic) and talks to your GitHub repo, with your keys. |
| HackOS | `g2-microphone` | Records only while you hold the touchpad. The audio goes to the speech service you set up. |
| HackOS | `network` | Sends your messages to the model service you set up (Anthropic, OpenRouter, OpenAI or Groq). |
| Around | `location` | Uses your phone's position to ask the flight, map and traffic services what is near you. |
| Around | `network` | Calls the flight, map and traffic services with your keys. |
| Sky | `location` | Uses your phone's position to ask the flight-data services which aircraft are near you. |
| Sky | `network` | Calls the flight-data services with your keys. |

## Services that receive data

Each service receives data only when you set it up with your own key. Each service has its own privacy policy and terms. Read them.

| Service | Used by | Data it receives |
| --- | --- | --- |
| Anthropic (Claude) | Answers, Code, HackOS | Text of your conversation or instructions, and your key |
| Groq | Answers, Code, HackOS | Audio for speech-to-text, or text for a model, and your key |
| OpenAI | Answers, Code, HackOS | Audio for speech-to-text, or text for a model, and your key |
| OpenRouter | HackOS | Text of your messages, and your key |
| Notes mailbox (run by `<publisher name>`) | Answers, Answers for G2 plugin | Encrypted notes only. See "The notes mailbox" below. |
| GitHub | Answers, Code | Notes or code changes in the repo you choose, and your token |
| Flightradar24 | Sky, Around | Your position and your key |
| ADS-B Exchange (through RapidAPI) | Sky, Around | Your position and your key |
| AirLabs | Sky, Around | Your position and your key |
| OpenStreetMap Overpass | Around | Your position, to get map data |
| TomTom | Around | Your position, to get traffic data, and your key |

## The notes mailbox

Answers can use your Obsidian vault through the Answers for G2 plugin. The two talk through a mailbox server that `<publisher name>` runs. You use it only if you choose Obsidian as the notes vault.

- **What it stores:** an index of the notes in the folders you share in the plugin (the start of each note), and the meeting notes that Answers sends until the plugin collects them.
- **Encrypted:** the phone and the plugin encrypt everything with a key made from your pairing code. The pairing code never leaves your devices. The mailbox cannot read your notes, their names or their folders.
- **What the mailbox sees:** a room number made from the code, the size of each item, the time it arrived, and the network address of each request.
- **How long:** a meeting note waits at most 30 days. The plugin deletes it when it writes it into your vault. A mailbox that nobody uses for 180 days is deleted with everything in it.
- **Who runs it:** `<publisher name>`. Contact: `<contact email>`.

Anyone who has your pairing code can read the shared notes. Keep the code private. To make a new code, use the plugin settings.

## What stays on your phone

- Your keys, tokens and pairing code.
- Your settings.
- If you connect a notes vault: a copy of the shared notes, so recall works when the phone is offline.

The app saves them in its own storage on your phone. The publisher cannot read them.

## What the publisher collects

No analytics, no crash reports and no readable copy of your data. The notes mailbox holds only the encrypted data described above.

## How to remove your data

1. To stop using a service, open the app set-up screen and remove its key.
2. To remove all data from the app, uninstall the app.
3. To delete data a service already holds, use that service's own account tools.
4. To empty the notes mailbox, make a new pairing code in the plugin or stop using it. Unused mailboxes are deleted after 180 days.

## Changes and contact

If this policy changes, the publisher will update the date above. Send questions to `<contact email>`.
