import "server-only";

import { cache } from "react";

import { auth } from "@/auth";

/** Cached per request: the JWT is decoded once, not 3–4 times. */
export const getSession = cache(() => auth());
