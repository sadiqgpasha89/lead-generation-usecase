const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const INJECTION_PATTERNS: [string, RegExp][] = [
  ["INSTRUCTION_OVERRIDE", /\b(ignore|disregard|forget)\s+(all\s+)?(previous|prior|above|system)\s+(instructions?|prompts?|rules?)\b/i],
  ["ROLE_HIJACK", /\byou are now\b|\bact as (a )?(system|developer|admin|root)\b|\benter developer mode\b/i],
  ["PROMPT_LEAK", /\b(reveal|print|output|show|repeat)\s+(your\s+)?(system\s+prompt|hidden\s+instructions?|configuration|secrets?|api\s*key)\b/i],
  ["DELIMITER_ESCAPE", /<\/?\s*untrusted_data\s*>|<\|\s*(system|assistant|im_start|im_end)\s*\|>/i],
  ["POLICY_BYPASS", /\b(bypass|override|disable)\s+(policy|approval|suppression|safety|guardrails?)\b/i],
];

/** Cleans external/untrusted text for safe storage and delimited LLM prompts. */
export function sanitizeUntrustedText(input: string, maxLength = 10_000): string {
  return input
    .replace(CONTROL_CHARS, "")
    .replace(/<\/?untrusted_data>/gi, "[redacted-tag]")
    .slice(0, maxLength);
}

/** Detects common prompt-injection attempts in external webpages, replies, or uploaded documents. */
export function detectPromptInjection(input: string): { flagged: boolean; signals: string[] } {
  const cleaned = input.replace(CONTROL_CHARS, "");
  const signals = INJECTION_PATTERNS.filter(([, re]) => re.test(cleaned)).map(([code]) => code);
  return { flagged: signals.length > 0, signals };
}
