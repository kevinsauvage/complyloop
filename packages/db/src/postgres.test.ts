import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const connect = vi.hoisted(() => vi.fn());
const lookup = vi.hoisted(() => vi.fn());
const resolve4 = vi.hoisted(() => vi.fn());

vi.mock("postgres", () => ({
  default: (options: unknown) => {
    connect(options);
    return Object.assign(async () => [], { end: async () => {} });
  },
}));
vi.mock("node:dns/promises", () => ({
  default: {
    lookup,
    Resolver: class {
      setServers() {}
      resolve4 = resolve4;
    },
  },
}));

import type { DrizzleDb } from "./postgres.ts";
import {
  acquireNamedPostgresAdvisoryLock,
  createPostgresClient,
  isDatabaseSslInsecureEnabled,
  projectWriteLockKey,
  resolvePostgresSslOptions,
  withNamedPostgresAdvisoryLock,
} from "./postgres.ts";

describe("resolvePostgresSslOptions", () => {
  it("verifies certificates for sslmode=require by default", () => {
    expect(
      resolvePostgresSslOptions({
        sslmode: "require",
        hostname: "db.example.com",
        allowInsecureSsl: false,
      }),
    ).toEqual({
      rejectUnauthorized: true,
      servername: "db.example.com",
    });
  });

  it("allows an explicit insecure opt-in for require", () => {
    expect(
      resolvePostgresSslOptions({
        sslmode: "require",
        hostname: "db.example.com",
        allowInsecureSsl: true,
      }),
    ).toEqual({
      rejectUnauthorized: false,
      servername: "db.example.com",
    });
  });

  it("always verifies for verify-full even if insecure is requested", () => {
    expect(
      resolvePostgresSslOptions({
        sslmode: "verify-full",
        hostname: "db.example.com",
        allowInsecureSsl: true,
      }),
    ).toEqual({
      rejectUnauthorized: true,
      servername: "db.example.com",
    });
  });

  it("disables TLS for sslmode=disable", () => {
    expect(
      resolvePostgresSslOptions({
        sslmode: "disable",
        hostname: "localhost",
        allowInsecureSsl: false,
      }),
    ).toBeUndefined();
  });
});

describe("isDatabaseSslInsecureEnabled", () => {
  it("reads the documented env opt-in", () => {
    expect(
      isDatabaseSslInsecureEnabled({ DATABASE_SSL_INSECURE: "true" }),
    ).toBe(true);
    expect(isDatabaseSslInsecureEnabled({ DATABASE_SSL_INSECURE: "0" })).toBe(
      false,
    );
  });
});

describe("projectWriteLockKey", () => {
  it("namespaces locks per project", () => {
    expect(projectWriteLockKey("p1")).toBe("project-write:p1");
  });
});

describe("acquireNamedPostgresAdvisoryLock", () => {
  it("requests a transaction-scoped advisory lock", async () => {
    const execute = vi.fn().mockResolvedValue(undefined);
    const tx = { execute } as unknown as DrizzleDb;

    await acquireNamedPostgresAdvisoryLock(tx, "project-write:p1");

    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0]?.[0]).toBeTruthy();
  });
});

describe("withNamedPostgresAdvisoryLock", () => {
  it("runs the callback inside a locked transaction", async () => {
    const tx = {
      execute: vi.fn().mockResolvedValue(undefined),
    } as unknown as DrizzleDb;
    const fn = vi.fn().mockResolvedValue("ok");
    const drizzle = {
      transaction: async (callback: (innerTx: DrizzleDb) => Promise<unknown>) =>
        callback(tx),
    } as unknown as DrizzleDb;

    await expect(
      withNamedPostgresAdvisoryLock(drizzle, "rate-limit:key", fn),
    ).resolves.toBe("ok");

    expect(tx.execute).toHaveBeenCalledOnce();
    expect(fn).toHaveBeenCalledWith(tx);
  });
});

describe("createPostgresClient", () => {
  const REMOTE = "postgres://u:p@db.example.com:5432/app";

  beforeEach(() => {
    connect.mockClear();
    lookup.mockResolvedValue({ address: "10.0.0.1", family: 4 });
    vi.stubEnv("DATABASE_SSL_INSECURE", "");
    vi.stubEnv("E2E_PROD_HARNESS", "");
    vi.stubEnv("DB_DEBUG", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses plaintext to a remote host whatever NODE_ENV says", async () => {
    vi.stubEnv("NODE_ENV", undefined);
    await expect(createPostgresClient(REMOTE)).rejects.toThrow(/sslmode/);
    vi.stubEnv("DATABASE_SSL_INSECURE", "true");
    for (const query of ["", "?sslmode=allow", "?sslmode=no-verify"]) {
      await expect(createPostgresClient(REMOTE + query)).rejects.toThrow(
        /sslmode/,
      );
    }
    expect(connect).not.toHaveBeenCalled();
    await createPostgresClient("postgres://u:p@localhost:5432/app");
    expect(connect).toHaveBeenCalledOnce();
  });

  it("connects by name so a failover to another address is followed", async () => {
    await createPostgresClient(`${REMOTE}?sslmode=require`);
    expect(connect).toHaveBeenCalledWith(
      expect.objectContaining({ host: "db.example.com" }),
    );
  });

  it("falls back to public DNS only when the OS cannot resolve the host", async () => {
    lookup.mockRejectedValue(new Error("ENOTFOUND"));
    resolve4.mockResolvedValue(["203.0.113.9"]);
    await createPostgresClient(`${REMOTE}?sslmode=require`);
    expect(connect).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "203.0.113.9",
        ssl: { rejectUnauthorized: true, servername: "db.example.com" },
      }),
    );
  });

  it("logs SQL only with DB_DEBUG=1", async () => {
    await createPostgresClient(`${REMOTE}?sslmode=require`);
    expect(connect.mock.calls[0]?.[0]).not.toHaveProperty("debug");
    vi.stubEnv("DB_DEBUG", "1");
    await createPostgresClient(`${REMOTE}?sslmode=require`);
    expect(connect.mock.calls[1]?.[0]).toHaveProperty("debug");
  });
});
