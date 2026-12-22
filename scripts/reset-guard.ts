const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Throws unless the database is on this machine and was named on the command line. */
export function assertResetAllowed(
  url: string,
  args: readonly string[],
): { host: string; database: string } {
  const target = new URL(url);
  const database = decodeURIComponent(target.pathname.slice(1));
  if (!LOCAL_HOSTS.has(target.hostname) || target.searchParams.has("host")) {
    throw new Error(
      `Refusing to wipe "${database}" on ${target.hostname}: db:reset only runs on a local database.`,
    );
  }
  const flag = args.indexOf("--confirm");
  if (!database || flag === -1 || args[flag + 1] !== database) {
    throw new Error(
      `This wipes the database "${database}" on ${target.host}. To go ahead: npm run db:reset -- --confirm ${database}`,
    );
  }
  return { host: target.host, database };
}
