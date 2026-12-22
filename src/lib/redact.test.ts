import { describe, expect, it } from "vitest";

import { redactSecrets, redactSourceSecrets } from "./redact";

const SECRETS = [
  "sk-ant-api03-abcdefghijklmnop",
  "sk-proj-abcdefghijklmnopqrstuvwxyz",
  `AIza${"A".repeat(35)}`,
  `AQ.${"Ab1".repeat(12)}`,
  "vck_abcdefghijklmnop",
  // Split so secret scanners do not flag this file.
  ["sk", "live", "51AbCdEfGhIjKlMnOp"].join("_"),
  `AKIA${"A1".repeat(8)}`,
  `eyJ${"a".repeat(12)}.eyJ${"b".repeat(12)}.${"c".repeat(20)}`,
  `-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----`,
  ...["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_"].map(
    (prefix) => `${prefix}11ABCDEFG0_abc.def-GHIJKLMNOP`,
  ),
];

describe("redactSecrets", () => {
  it.each(SECRETS)("masks an AI provider key (%s)", (secret) => {
    const redacted = redactSecrets(`key=${secret} trailing`);
    expect(redacted).not.toContain(secret);
    expect(redacted).toContain("***");
  });

  it("masks every provider key embedded in a longer message", () => {
    const message = SECRETS.map((secret) => `token: ${secret}`).join(" ");
    const redacted = redactSecrets(message);
    for (const secret of SECRETS) expect(redacted).not.toContain(secret);
  });

  it("keeps ordinary error text intact", () => {
    expect(redactSecrets("provider returned 401 for model claude")).toBe(
      "provider returned 401 for model claude",
    );
  });

  it("still masks URL credentials and generic secret assignments", () => {
    expect(redactSecrets("postgres://user:pass@host/db")).toBe(
      "postgres://***@host/db",
    );
    expect(redactSecrets("api_key=plainvalue")).toBe("api_key=***");
    expect(redactSecrets('{"client_secret":"plainvalue"}')).toBe(
      '{"client_secret":"***"}',
    );
    expect(redactSecrets('password: "correct horse battery", id: 1')).toBe(
      'password: "***", id: 1',
    );
  });
});

describe("redactSourceSecrets", () => {
  it.each(SECRETS)("masks a known key shape (%s)", (secret) => {
    expect(redactSourceSecrets(`const k = "${secret}";`)).not.toContain(secret);
  });

  it.each([
    "<Login password={password} />",
    "type Form = { password: string; token?: string };",
    "<Api token={token} />",
    "fetch(`/x?token=${token}`)",
    "const label = `password: ${password}`;",
    'const t = { password: "Mot de passe" };',
    '<input type="password" name="password" autoComplete="current-password" />',
    "// token expiration is handled by the server",
  ])("leaves ordinary code alone: %s", (code) => {
    expect(redactSourceSecrets(code)).toBe(code);
  });

  it.each([
    'password="hunter2"',
    "<img src={`/x?api_key=hunter2`} />",
    "password={'hunter2'}",
    'const DB_PASSWORD = "hunter2";',
    '{ "client_secret": "hunter2" }',
    'headers: { Authorization: "Bearer hunter2hunter2" }',
  ])("masks a literal value: %s", (code) => {
    const redacted = redactSourceSecrets(code);
    expect(redacted).not.toContain("hunter2");
    expect(redacted).toContain("***");
  });
});
