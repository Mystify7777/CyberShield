const REDACTED = "[REDACTED]";

const SECRET_PATTERNS = [
  /\\b(?:authorization|proxy-authorization)\\s*[:=]\\s*(?:bearer\\s+)?[^\\s,;]+/gi,
  /\\b(?:cookie|set-cookie)\\s*[:=]\\s*[^\\n]+/gi,
  /\\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token)\\s*[:=]\\s*[^\\s,;&]+/gi,
  /\\bBearer\\s+[A-Za-z0-9._~+/=-]+/gi,
  /\\beyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\b/g
];

const EMAIL_PATTERN = /\\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}\\b/gi;

export const redactDiagnosticText = (value) => {
  if (value === undefined || value === null) {
    return value;
  }

  let redacted = String(value);

  for (const pattern of SECRET_PATTERNS) {
    redacted = redacted.replace(pattern, REDACTED);
  }

  return redacted.replace(EMAIL_PATTERN, REDACTED);
};

export const normalizeDiagnosticText = (value, maxLength) => {
  if (value === undefined || value === null) {
    return undefined;
  }

  const normalized = redactDiagnosticText(value).trim();

  if (!normalized) {
    return undefined;
  }

  return normalized.slice(0, maxLength);
};
