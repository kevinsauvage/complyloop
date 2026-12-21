import NextAuth from "next-auth";
import GitHub from "next-auth/providers/github";

import { resolveAuthSecret, sessionCookieIsSecure } from "@/auth-secret";
import {
  assertProductionGitHubAuth,
  isGitHubAuthConfigured,
} from "@/server/github/auth-config";
import {
  clearStoredGitHubToken,
  storeUserGitHubToken,
} from "@/server/github/github-tokens";
import { ensurePersonalOrgProvisioned } from "@/server/workspace/personal-org";

export { isGitHubAuthConfigured };

const githubConfigured = isGitHubAuthConfigured();
const authSecret = resolveAuthSecret();

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: githubConfigured
    ? [
        GitHub({
          // Identity-only scopes — repo access comes from installation tokens.
          authorization: {
            params: { scope: "read:user user:email" },
          },
        }),
      ]
    : [],
  secret: authSecret,
  trustHost: true,
  useSecureCookies: sessionCookieIsSecure(),
  session: { maxAge: 30 * 24 * 60 * 60, updateAge: 24 * 60 * 60 },
  events: {
    async signIn(message) {
      // Without a DB adapter, Auth.js mints a random UUID as `user.id`; identity is GitHub's account id.
      const account = message.account;
      if (account?.provider !== "github" || !account.providerAccountId) return;
      const userId = String(account.providerAccountId);
      const profile = message.profile;
      const githubLogin =
        profile &&
        typeof profile === "object" &&
        "login" in profile &&
        typeof profile.login === "string"
          ? profile.login
          : undefined;
      if (!githubLogin) return;
      await ensurePersonalOrgProvisioned(userId, githubLogin);
    },
    async signOut(message) {
      const token = "token" in message ? message.token : undefined;
      const sub =
        token && typeof token === "object" && typeof token.sub === "string"
          ? token.sub
          : undefined;
      if (sub) await clearStoredGitHubToken(sub);
    },
  },
  callbacks: {
    async jwt({ token, account, profile }) {
      // Enforce production config only on fresh sign-in: decoding an existing session must not throw.
      if (account) {
        assertProductionGitHubAuth();
      }

      if (account?.provider === "github" && account.providerAccountId) {
        token.sub = String(account.providerAccountId);
      }

      // Persist OAuth tokens server-side only — never embed in the JWT cookie.
      if (account?.access_token && typeof token.sub === "string") {
        await storeUserGitHubToken(
          token.sub,
          account.access_token,
          account.refresh_token,
          account.expires_at
            ? new Date(account.expires_at * 1000).toISOString()
            : undefined,
        );
      }

      if (profile && typeof profile === "object" && "login" in profile) {
        const login = profile.login;
        if (typeof login === "string") token.login = login;
      }
      return token;
    },
    session({ session, token }) {
      if (session.user) {
        session.user.id = token.sub ?? "";
        if (typeof token.login === "string") {
          session.user.login = token.login;
        }
      }
      return session;
    },
  },
});
