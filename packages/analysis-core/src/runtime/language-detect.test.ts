import { describe, expect, it } from "vitest";

import { languageMismatch } from "./language-detect.ts";

const french =
  "Bonjour, nous sommes heureux de vous accueillir sur notre site pour découvrir nos services.";
const english =
  "Hello, we are happy to welcome you to our website to discover everything we offer today.";

describe("languageMismatch", () => {
  it("flags text that reads as another language", () => {
    expect(languageMismatch(french, "en")).toEqual({
      declared: "en",
      detected: "fr",
    });
    expect(languageMismatch(english, "fr-FR")).toEqual({
      declared: "fr",
      detected: "en",
    });
  });

  it("accepts matching, short and unknown-language text", () => {
    expect(languageMismatch(french, "fr-CA")).toBeNull();
    expect(languageMismatch("Bonjour", "en")).toBeNull();
    expect(languageMismatch(french, "")).toBeNull();
  });
});
