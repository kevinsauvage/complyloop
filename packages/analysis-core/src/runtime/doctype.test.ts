import { describe, expect, it } from "vitest";

import { doctypeProblem } from "./doctype.ts";

const html5 = {
  present: true,
  name: "html",
  publicId: "",
  systemId: "",
  compatMode: "CSS1Compat",
};

describe("doctypeProblem", () => {
  it("accepts the HTML5, legacy-compat and known legacy doctypes", () => {
    expect(doctypeProblem(html5)).toBeNull();
    expect(
      doctypeProblem({ ...html5, systemId: "about:legacy-compat" }),
    ).toBeNull();
    expect(
      doctypeProblem({
        ...html5,
        publicId: "-//W3C//DTD XHTML 1.0 Strict//EN",
        systemId: "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd",
      }),
    ).toBeNull();
  });

  it("flags a wrong name, an unknown public id and quirks mode", () => {
    expect(doctypeProblem({ ...html5, name: "foo" })).toMatch(/"foo"/);
    expect(doctypeProblem({ ...html5, publicId: "-//Acme//DTD//EN" })).toMatch(
      /unknown/,
    );
    expect(doctypeProblem({ ...html5, compatMode: "BackCompat" })).toMatch(
      /quirks/,
    );
  });

  it("leaves a missing doctype to the missing-doctype finding", () => {
    expect(doctypeProblem({ ...html5, present: false })).toBeNull();
  });
});
