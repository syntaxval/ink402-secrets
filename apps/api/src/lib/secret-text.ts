import { SECRET_LIMITS } from "@ink402/shared";

/** What's wrong with a secret's text, or null if it's fine. Only checks the fields it gets. */
export function checkSecretText(fields: {
  title?: string;
  summary?: string;
  secret?: string;
}): string | null {
  const checks = [
    { name: "The title", text: fields.title, max: SECRET_LIMITS.titleChars },
    { name: "The public teaser", text: fields.summary, max: SECRET_LIMITS.teaserChars },
    { name: "The secret", text: fields.secret, max: SECRET_LIMITS.secretChars },
  ];
  for (const { name, text, max } of checks) {
    if (text === undefined) continue;
    if (!text) return `${name} can't be empty`;
    // Counts an emoji as one character, like a person would.
    const length = Array.from(text).length;
    if (length > max) return `${name} is too long: ${length} of ${max} characters`;
  }
  return null;
}
