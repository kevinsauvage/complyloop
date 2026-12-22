import { describe, expect, it } from "vitest";

import { assertResetAllowed } from "./reset-guard";

const LOCAL = "postgres://u:secret@localhost:5433/shop";

describe("assertResetAllowed", () => {
  it("accepts a local database named on the command line", () => {
    expect(assertResetAllowed(LOCAL, ["--confirm", "shop"])).toEqual({
      host: "localhost:5433",
      database: "shop",
    });
  });

  it.each([
    ["no flag", LOCAL, []],
    ["no name", LOCAL, ["--confirm"]],
    ["another name", LOCAL, ["--confirm", "other"]],
    [
      "a remote host",
      "postgres://u:secret@db.example.test/shop",
      ["--confirm", "shop"],
    ],
    [
      "a host set by parameter",
      `${LOCAL}?host=db.example.test`,
      ["--confirm", "shop"],
    ],
    [
      "an address set by parameter",
      `${LOCAL}?hostaddr=203.0.113.9`,
      ["--confirm", "shop"],
    ],
  ])("refuses %s, without printing the password", (_name, url, args) => {
    let message = "";
    try {
      assertResetAllowed(url, args);
    } catch (error) {
      message = String(error);
    }
    expect(message).not.toBe("");
    expect(message).not.toContain("secret");
  });
});
