# Set up the apps

Each app needs a key for the services it uses. You type the keys on your phone. They stay on your phone.

## Keys you may need

| Key | Where to get it | Used by |
| --- | --- | --- |
| Claude API key | Claude Console, console.anthropic.com, then API keys | Answers, Code, HackOS |
| Speech-to-text key | Groq or OpenAI (your choice) | Answers, Code, HackOS |
| Flight-data key | Flightradar24 API, ADS-B Exchange on RapidAPI, or AirLabs | Sky, Around |
| TomTom key (optional) | developer.tomtom.com | Around |
| Obsidian pairing code (optional) | The Answers for G2 plugin in Obsidian | Answers (notes) |
| GitHub token (optional) | GitHub, Settings, Developer settings, Fine-grained tokens | Answers (notes), Code |

## Claude API key

1. Open console.anthropic.com and sign in.
2. Open API keys and create a key.
3. Copy the key. The console shows it once.

Anthropic bills the API to your own account. A claude.ai subscription login does not work in third-party apps.

## Speech-to-text key

1. Make an account at Groq or OpenAI.
2. Create an API key in the account.
3. Copy the key.

Check the provider's pricing before you start.

## Flight-data key

Pick one provider: Flightradar24 API, ADS-B Exchange on RapidAPI, or AirLabs. Make an account, subscribe to a plan and copy the key. Check the provider's pricing.

## TomTom key (optional)

Make a developer account at TomTom and create a key. Around shows traffic only when it has a key.

## Obsidian vault for Answers (optional, recommended)

Connect your Obsidian vault so Answers can use your notes and save each meeting as a note. This is the recommended way. You need no GitHub account and no key.

1. In Obsidian, open Settings, then Community plugins.
2. Choose Browse, find Answers for G2 and install it. Turn it on.
3. Open the settings of Answers for G2. Pick the folders to share with Answers.
4. Copy the pairing code that the plugin shows.
5. On your phone, open Answers, then Notes vault. Under Where, choose Obsidian.
6. Paste the pairing code. Change the meetings folder if you want.
7. Press Test. Answers says how many notes it found and how old they are.
8. Press Save.

If the test says "No notes yet. Open Obsidian so the plugin can send them, and check the code matches the plugin.", open Obsidian on a computer or phone and wait a minute. Then press Test again. If it still says so, copy the code from the plugin again: a mistyped code looks the same.

If the test says the code belongs to another vault, copy the code again from the plugin.

The plugin sends your shared notes to an encrypted mailbox. Answers reads them from there and sends finished meetings back the same way. The plugin writes the meetings into your vault the next time Obsidian is open. The mailbox cannot read your notes. See the privacy policy for details.

Recall uses the notes of the shared folders. It also needs your name under About you.

## GitHub token (optional)

Use a fine-grained token limited to one repository.

1. Open GitHub, Settings, Developer settings, Personal access tokens, Fine-grained tokens.
2. Choose Generate new token.
3. Under Repository access, choose Only select repositories. Pick one repository.
4. Under Permissions, set Contents to Read and write.
5. For Code, also set Pull requests to Read and write.
6. Generate the token and copy it.

Answers can use the repository as the notes vault, if you keep your vault in Git. Code uses it for its work.

## What each app needs

| App | Needs |
| --- | --- |
| Answers | Claude key, speech-to-text key. A notes vault is optional: Obsidian (pairing code) or GitHub (token). |
| Code | Claude key, speech-to-text key, GitHub token. |
| HackOS | A key for the model service you pick, and a speech-to-text key. |
| Sky | One flight-data key. |
| Around | One flight-data key. TomTom key is optional. |

## Enter the keys

1. Open the app on your phone.
2. If the app shows the set-up screen, paste each key in its field.
3. Press Test for each key. If a test fails, check the key and try again.
4. Press Save.
5. Put on the glasses. The app starts on the glasses.

## Remove a key

Open the app set-up screen and clear the key. To remove everything, uninstall the app.
