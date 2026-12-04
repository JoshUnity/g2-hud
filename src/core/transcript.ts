/** Removes Whisper's non-speech markers such as "[BLANK_AUDIO]" or "(music)". */
export function cleanTranscript(text: string): string {
  return text
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
