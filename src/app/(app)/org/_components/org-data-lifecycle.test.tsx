import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OrgDataLifecycle } from "./org-data-lifecycle";

const toastSuccess = vi.fn();
const toastError = vi.fn();
const fetchExport = vi.fn();
const deleteOrgAction = vi.fn();

vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

vi.mock("@/server/actions/org", () => ({
  deleteOrgAction: (...args: unknown[]) => deleteOrgAction(...args),
}));

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  toastSuccess.mockClear();
  toastError.mockClear();
  fetchExport.mockReset();
  vi.stubGlobal("fetch", fetchExport);
  deleteOrgAction.mockReset();
  deleteOrgAction.mockImplementation(async () => ({
    error: null,
    message: "Organization deleted, including its evidence history.",
  }));
});

describe("OrgDataLifecycle", () => {
  it("confirms export, downloads JSON, and announces success", async () => {
    const user = userEvent.setup();
    fetchExport.mockResolvedValue(new Response('{"ok":true}'));
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    // jsdom implements neither object-URL API; stub them rather than rely on
    // whichever global `URL` the test environment happens to expose.
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = vi.fn(() => "blob:org-export");
        static revokeObjectURL = vi.fn();
      },
    );

    render(<OrgDataLifecycle orgId="org-1" orgName="Acme" />);

    await user.click(
      screen.getByRole("button", { name: /export organization json/i }),
    );
    expect(
      screen.getByRole("heading", { name: /export organization data/i }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /download json/i }));

    await waitFor(() => {
      expect(fetchExport).toHaveBeenCalledWith("/org/org-1/export");
      expect(toastSuccess).toHaveBeenCalledWith("Exported Acme data as JSON.");
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    clickSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  it.each([
    [
      "a refusal",
      () => Promise.resolve(new Response("Owners only.", { status: 403 })),
      "Owners only.",
    ],
    [
      "a network error",
      () => Promise.reject(new TypeError("fetch failed")),
      expect.stringMatching(/check your connection/i),
    ],
  ])("reports %s and can be used again", async (_name, respond, message) => {
    const user = userEvent.setup();
    fetchExport.mockImplementation(respond);
    render(<OrgDataLifecycle orgId="org-1" orgName="Acme" />);
    await user.click(
      screen.getByRole("button", { name: /export organization json/i }),
    );
    await user.click(screen.getByRole("button", { name: /download json/i }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(message));
    expect(
      screen.getByRole("button", { name: /export organization json/i }),
    ).toBeEnabled();
  });

  it("requires typing DELETE before permanent deletion submits", async () => {
    const user = userEvent.setup();
    render(<OrgDataLifecycle orgId="org-1" orgName="Acme" />);

    await user.click(
      screen.getByRole("button", { name: /^delete organization$/i }),
    );
    expect(
      screen.getByRole("heading", { name: /delete acme/i }),
    ).toBeInTheDocument();

    const confirm = screen.getByLabelText(/confirmation/i);
    const submit = screen.getByRole("button", { name: /delete permanently/i });
    expect(submit).toBeDisabled();

    await user.type(confirm, "DELETE");
    expect(submit).toBeEnabled();
  });
});
