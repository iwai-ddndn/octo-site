// Only live, published works can enter a production artifact.
// The production source is the Notion DB. Credentials remain in the Actions process environment.
const env = process.env;
try {
  // Live Notion only: mocks and leftover microCMS settings never produce a production artifact.
  if (!env.NOTION_TOKEN || !env.NOTION_DATABASE_ID
    || env.MICROCMS_SERVICE_DOMAIN || env.MICROCMS_API_KEY || env.MICROCMS_MOCK || env.NOTION_MOCK) {
    throw new Error('CMS configuration missing or invalid.');
  }
  env.CMS_PUBLISH = 'true';
  await import('../../_site-source/build.mjs');
} catch (error) {
  console.error(safeMessage(error) ?? 'CMS build failed; no deployment artifact produced.');
  process.exitCode = 1;
}

// Only known validation/status errors are safe to log. Never log response bodies or network errors.
//   [cms] / [publish] … fixed messages, matched exactly.
//   [notion]          … raised by _site-source/src/notion*.mjs, which only put the HTTP status, the Notion
//                        error code and the names of offending rows/properties in a message (never a token,
//                        a URL or a response body). Kept to one line, and dropped entirely if a secret value
//                        or a URL shows up anyway.
function safeMessage(error) {
  const message = String(error?.message ?? '');
  const fixed = message.match(/^(?:\[(?:cms|publish)\] (?:works: HTTP \d{3}|No published works; keep the current live site unchanged\.|Sample works present; publication blocked\.|Required published works are missing\.|Invalid work URL\.|Duplicate work URLs\.|WORKS_PASSWORD is required for locked works\.|Notion file URL left in output\.|invalid works response|incomplete works pagination)|CMS configuration missing or invalid\.)$/);
  if (fixed) return fixed[0];
  if (!message.startsWith('[notion] ')) return null;
  const secrets = [env.NOTION_TOKEN, env.WORKS_PASSWORD].filter(Boolean);
  if (secrets.some((s) => message.includes(s)) || /https?:\/\//i.test(message)) return null;
  // One line only: row titles come from the DB and must not start a new log line.
  return message.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').slice(0, 1000);
}
